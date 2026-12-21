import { Vector3 } from 'three'
import type { BodyTemplate, BoneDef, MarkerPositions, PointRef, RigBone, RigData, TailSpec } from './types'
import type { Vec3 } from '../types'
import type { CollisionMesh } from '../util/CollisionMesh'

export interface BuildRigOptions {
  /** Creature size (largest bbox dimension); used for root bone length and tail fallbacks. */
  size: number
  /** When given, segmented chains (tails, necks) get their middle joints re-centered inside the mesh. */
  collision?: CollisionMesh
}

export class RigBuildError extends Error {}

function isTailSpec (t: PointRef | TailSpec): t is TailSpec {
  return typeof t === 'object' && 'dir' in t
}

export function resolvePoint (ref: PointRef, markers: MarkerPositions, size: number): Vector3 {
  if (typeof ref === 'string') {
    if (ref === '@origin') return new Vector3(0, 0, 0)
    if (ref === '@up') return new Vector3(0, size * 0.12, 0)
    const m = markers[ref]
    if (m === undefined) throw new RigBuildError(`Marker "${ref}" has not been placed.`)
    return new Vector3(...m)
  }
  const [a, b, t] = ref.lerp
  return resolvePoint(a, markers, size).lerp(resolvePoint(b, markers, size), t)
}

/**
 * Builds the rest-pose skeleton (in creature space) from marker positions.
 * Every bone's head is a joint position; children inherit the parent's tail implicitly
 * through their own head marker, so non-connected bones (e.g. legs off the chest) work.
 */
export function buildRig (template: BodyTemplate, markers: MarkerPositions, opts: BuildRigOptions): RigData {
  const bones: RigBone[] = []
  const nameToIndex = new Map<string, number>()
  // Segmented bones are referenced by children through their last segment.
  const alias = new Map<string, string>()
  const minLen = Math.max(opts.size * 0.004, 1e-4)

  for (const def of template.bones) {
    const parentName = def.parent !== null ? (alias.get(def.parent) ?? def.parent) : null
    const parentIndex = parentName !== null ? nameToIndex.get(parentName) : -1
    if (parentIndex === undefined) throw new RigBuildError(`Template error: parent "${def.parent}" of "${def.name}" not defined before it.`)

    const head = resolvePoint(def.head, markers, opts.size)
    let tail: Vector3
    if (isTailSpec(def.tail)) {
      const from = def.tail.from !== undefined ? resolvePoint(def.tail.from, markers, opts.size) : head
      const parentLen = parentIndex >= 0 ? boneLength(bones[parentIndex]) : opts.size
      const len = Math.max(def.tail.scale * parentLen, minLen * 4)
      let dir: Vector3
      if (def.tail.dir === 'continue') {
        const pb = parentIndex >= 0 ? bones[parentIndex] : null
        dir = pb !== null ? new Vector3(...pb.tail).sub(new Vector3(...pb.head)).normalize() : new Vector3(0, 1, 0)
      } else dir = new Vector3(...def.tail.dir).normalize()
      tail = from.clone().addScaledVector(dir, len)
    } else {
      tail = resolvePoint(def.tail, markers, opts.size)
    }
    if (head.distanceTo(tail) < minLen) {
      // Two markers on top of each other: give the bone a tiny length so its orientation is defined.
      tail = head.clone().add(new Vector3(0, minLen * 2, 0))
    }

    const segments = Math.max(1, def.segments ?? 1)
    const points: Vector3[] = []
    for (let i = 0; i <= segments; i++) points.push(head.clone().lerp(tail, i / segments))
    if (segments > 1 && def.centerSegments === true && opts.collision !== undefined) {
      centerChain(points, opts.collision)
    }

    let parent = parentIndex
    for (let s = 0; s < segments; s++) {
      const name = segments > 1 ? `${def.name}_${s + 1}` : def.name
      const bone: RigBone = {
        name,
        parent,
        head: toVec3(points[s]),
        tail: toVec3(points[s + 1]),
        role: def.role,
        side: def.side,
        deform: def.deform ?? true
      }
      if (def.limb !== undefined) bone.limb = { ...def.limb }
      if (segments > 1) { bone.chain = def.name; bone.chainIndex = s }
      nameToIndex.set(name, bones.length)
      bones.push(bone)
      parent = bones.length - 1
    }
    if (segments > 1) alias.set(def.name, `${def.name}_${segments}`)
  }

  // Limb segment numbering (0 = closest to the body).
  const limbCounters = new Map<string, number>()
  for (const b of bones) {
    if (b.limb === undefined) continue
    const n = limbCounters.get(b.limb.id) ?? 0
    b.limbSegment = n
    limbCounters.set(b.limb.id, n + 1)
  }
  return { templateId: template.id, bones }
}

function centerChain (points: Vector3[], collision: CollisionMesh): void {
  const dir = points[points.length - 1].clone().sub(points[0]).normalize()
  // Two axes perpendicular to the chain direction.
  const ref = Math.abs(dir.y) < 0.9 ? new Vector3(0, 1, 0) : new Vector3(1, 0, 0)
  const a1 = new Vector3().crossVectors(dir, ref).normalize()
  const a2 = new Vector3().crossVectors(dir, a1).normalize()
  const segLen = points[0].distanceTo(points[points.length - 1]) / (points.length - 1)
  for (let i = 1; i < points.length - 1; i++) {
    const original = points[i].clone()
    let p = collision.centerAlongAxis(points[i], [a2.x, a2.y, a2.z])
    p = collision.centerAlongAxis(p, [a1.x, a1.y, a1.z])
    // Do not let centering drag a joint far away (e.g. into another body part).
    if (p.distanceTo(original) < segLen * 0.9) points[i].copy(p)
  }
}

export function boneLength (b: RigBone): number {
  return Math.hypot(b.tail[0] - b.head[0], b.tail[1] - b.head[1], b.tail[2] - b.head[2])
}

function toVec3 (v: Vector3): Vec3 {
  return [v.x, v.y, v.z]
}

/** Lists marker ids a template needs (used to validate before building). */
export function requiredMarkers (template: BodyTemplate): string[] {
  const ids = new Set<string>()
  const visit = (r: PointRef | TailSpec): void => {
    if (typeof r === 'string') { if (!r.startsWith('@')) ids.add(r) } else if ('lerp' in r) { visit(r.lerp[0]); visit(r.lerp[1]) } else if (r.from !== undefined) visit(r.from)
  }
  template.bones.forEach((b: BoneDef) => { visit(b.head); visit(b.tail) })
  return [...ids]
}
