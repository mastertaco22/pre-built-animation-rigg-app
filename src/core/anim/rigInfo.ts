import { Quaternion, Vector3 } from 'three'
import type { LimbGroup, LimbKind, RigData } from '../rig/types'
import type { Side } from '../types'
import { boneWorldRotation } from '../rig/skeleton'
import { getTemplate } from '../rig/templates'
import type { BodyTemplate } from '../rig/types'

export const FORWARD = new Vector3(0, 0, 1)
export const UP = new Vector3(0, 1, 0)
export const LEFT = new Vector3(1, 0, 0)

export interface LimbChain {
  id: string
  kind: LimbKind
  group: LimbGroup
  side: Side
  /** +1 for the creature's left, -1 for right, 0 center. */
  sign: number
  order: number
  bones: number[]
  length: number
  /** Unit direction of the first segment (rest). */
  dir: Vector3
  /** Rotating the limb root about this axis by +angle swings it forward. */
  swingAxis: Vector3
  /** Rotating the limb root about this axis by +angle raises it (toward up / outward). */
  raiseAxis: Vector3
  /** Rotating the limb root about this axis by +angle moves it toward the creature's back (folds wings). */
  foldAxis: Vector3
  /** For joint i (bone i, i >= 1): rotating by +angle increases that joint's natural bend. */
  flexAxes: Vector3[]
  /**
   * Arms modelled sideways (T-pose / wide A-pose) are lowered to hang beside the body in every
   * animation. This rotation (creature space, applied first) does that; swing/raise/fold axes
   * are computed for the lowered arm.
   */
  relax?: Quaternion
}

export interface RigMetrics {
  /** Height of the pelvis above the ground at rest. */
  hipHeight: number
  /** Overall creature size (largest bbox dimension). */
  size: number
  /** Distance pelvis -> head. */
  bodyLength: number
  /** Half thickness of the torso sideways (for lying down without sinking into the floor). */
  bodyHalfWidth: number
  /** Average leg chain length (or a fraction of hip height when legless). */
  legLength: number
}

export interface RigInfo {
  rig: RigData
  /** Locomotion family of the body template the rig was built from. */
  locomotion: BodyTemplate['locomotion']
  byName: Map<string, number>
  root: number
  pelvis: number | null
  spine: number[]
  neck: number[]
  head: number | null
  jaw: number | null
  tail: number[]
  body: number[]
  antennae: number[][]
  ears: number[]
  limbs: LimbChain[]
  restWorld: Quaternion[]
  metrics: RigMetrics
}

export function vecOf (a: [number, number, number]): Vector3 { return new Vector3(a[0], a[1], a[2]) }

function boneDir (rig: RigData, i: number): Vector3 {
  const b = rig.bones[i]
  return vecOf(b.tail).sub(vecOf(b.head)).normalize()
}

/** Axis n such that rotating `d` about n by a positive angle moves it toward `toward`. */
export function axisToward (d: Vector3, toward: Vector3, fallback: Vector3): Vector3 {
  const n = new Vector3().crossVectors(d, toward)
  if (n.lengthSq() < 1e-6) return fallback.clone()
  return n.normalize()
}

/** Follows a chain of single children with a given role starting at `start`. */
function followChain (rig: RigData, start: number, accept: (i: number) => boolean): number[] {
  const out: number[] = []
  let cur = start
  while (cur >= 0 && accept(cur)) {
    out.push(cur)
    const next = rig.bones.findIndex((b, i) => b.parent === cur && accept(i))
    cur = next
  }
  return out
}

export function analyzeRig (rig: RigData, extra?: Partial<RigMetrics>): RigInfo {
  const byName = new Map<string, number>()
  rig.bones.forEach((b, i) => byName.set(b.name, i))
  const restWorld = rig.bones.map(b => boneWorldRotation(b.head, b.tail, b.parent < 0 || b.role === 'root'))
  const root = rig.bones.findIndex(b => b.parent < 0)
  const pelvisIdx = rig.bones.findIndex(b => b.role === 'pelvis')
  const pelvis = pelvisIdx >= 0 ? pelvisIdx : null

  const spineStart = rig.bones.findIndex(b => b.role === 'spine' || b.role === 'chest')
  const spine = spineStart >= 0 ? followChain(rig, spineStart, i => rig.bones[i].role === 'spine' || rig.bones[i].role === 'chest') : []
  const neckStart = rig.bones.findIndex(b => b.role === 'neck')
  const neck = neckStart >= 0 ? followChain(rig, neckStart, i => rig.bones[i].role === 'neck') : []
  const headIdx = rig.bones.findIndex(b => b.role === 'head')
  const jawIdx = rig.bones.findIndex(b => b.role === 'jaw')
  const tailStart = rig.bones.findIndex(b => b.role === 'tail')
  const tail = tailStart >= 0 ? followChain(rig, tailStart, i => rig.bones[i].role === 'tail') : []
  const body = rig.bones.map((b, i) => (b.role === 'body' ? i : -1)).filter(i => i >= 0)
  const ears = rig.bones.map((b, i) => (b.role === 'ear' ? i : -1)).filter(i => i >= 0)
  const antennaRoots = rig.bones.map((b, i) => (b.role === 'antenna' && rig.bones[b.parent]?.role !== 'antenna' ? i : -1)).filter(i => i >= 0)
  const antennae = antennaRoots.map(r => followChain(rig, r, i => rig.bones[i].role === 'antenna'))

  const limbMap = new Map<string, number[]>()
  rig.bones.forEach((b, i) => {
    if (b.limb === undefined) return
    const list = limbMap.get(b.limb.id) ?? []
    list.push(i)
    limbMap.set(b.limb.id, list)
  })
  const limbs: LimbChain[] = []
  for (const [id, list] of limbMap) {
    const bones = [...list].sort((a, c) => (rig.bones[a].limbSegment ?? 0) - (rig.bones[c].limbSegment ?? 0))
    const first = rig.bones[bones[0]]
    const info = first.limb!
    const restDir = boneDir(rig, bones[0])
    const sign = first.side === 'L' ? 1 : first.side === 'R' ? -1 : 0
    const outward = new Vector3(sign === 0 ? 1 : sign, 0, 0)
    let dir = restDir
    let relax: Quaternion | undefined
    if (info.kind === 'arm' && sign !== 0 && restDir.dot(UP.clone().negate()) < Math.cos(50 * Math.PI / 180) && Math.abs(restDir.x) > 0.5) {
      // Sideways arm: hang it down, slightly away from the body.
      const target = new Vector3(0.22 * sign, -1, 0.05).normalize()
      relax = new Quaternion().setFromUnitVectors(restDir, target)
      dir = target
    }
    let length = 0
    bones.forEach(bi => { const b = rig.bones[bi]; length += vecOf(b.tail).distanceTo(vecOf(b.head)) })
    const swingAxis = axisToward(dir, FORWARD, new Vector3(-1, 0, 0))
    const raiseAxis = axisToward(dir, UP, axisToward(dir, outward, new Vector3(0, 0, 1)))
    const foldAxis = axisToward(dir, FORWARD.clone().negate(), new Vector3(1, 0, 0))
    const flexAxes: Vector3[] = [new Vector3()]
    for (let s = 1; s < bones.length; s++) {
      const u = boneDir(rig, bones[s - 1])
      const l = boneDir(rig, bones[s])
      const n = new Vector3().crossVectors(u, l)
      if (n.length() > Math.sin(8 * Math.PI / 180)) {
        flexAxes.push(n.normalize())
      } else {
        // Straight joint: legs fold backward, arms fold forward, wings fold backward, fins flex down.
        const prefer = info.kind === 'arm' ? FORWARD : info.kind === 'leg' && Math.abs(l.y) < 0.5 ? UP.clone().negate() : FORWARD.clone().negate()
        flexAxes.push(axisToward(l, prefer, new Vector3(1, 0, 0)))
      }
    }
    limbs.push({ id, kind: info.kind, group: info.group, side: first.side, sign, order: info.order, bones, length, dir, swingAxis, raiseAxis, foldAxis, flexAxes, relax })
  }

  // Metrics
  let minY = Infinity; let maxY = -Infinity; let minZ = Infinity; let maxZ = -Infinity; let minX = Infinity; let maxX = -Infinity
  rig.bones.forEach(b => {
    for (const p of [b.head, b.tail]) {
      minY = Math.min(minY, p[1]); maxY = Math.max(maxY, p[1]); minZ = Math.min(minZ, p[2]); maxZ = Math.max(maxZ, p[2]); minX = Math.min(minX, p[0]); maxX = Math.max(maxX, p[0])
    }
  })
  const size = Math.max(maxY - Math.min(0, minY), maxZ - minZ, maxX - minX, 1e-3)
  const pelvisPos = pelvis !== null ? vecOf(rig.bones[pelvis].head) : new Vector3(0, size * 0.3, 0)
  const headPos = headIdx >= 0 ? vecOf(rig.bones[headIdx].head) : (spine.length > 0 ? vecOf(rig.bones[spine[spine.length - 1]].tail) : pelvisPos.clone().add(new Vector3(0, 0, size * 0.3)))
  const legs = limbs.filter(l => l.kind === 'leg')
  const legLength = legs.length > 0 ? legs.reduce((s, l) => s + l.length, 0) / legs.length : Math.max(pelvisPos.y, size * 0.1)
  const metrics: RigMetrics = {
    // Blobs pivot at their base; use their body height so hops and squashes scale with the creature.
    hipHeight: Math.max(pelvisPos.y, size * (getTemplate(rig.templateId).locomotion === 'blob' ? 0.45 : 0.02)),
    size,
    bodyLength: Math.max(pelvisPos.distanceTo(headPos), size * 0.1),
    bodyHalfWidth: extra?.bodyHalfWidth ?? Math.max((maxX - minX) * 0.25, size * 0.05),
    legLength,
    ...extra
  }

  return {
    rig, locomotion: getTemplate(rig.templateId).locomotion, byName, root, pelvis, spine, neck,
    head: headIdx >= 0 ? headIdx : null,
    jaw: jawIdx >= 0 ? jawIdx : null,
    tail, body, antennae, ears, limbs, restWorld, metrics
  }
}

export function limbsOf (info: RigInfo, kind: LimbKind, group?: LimbGroup): LimbChain[] {
  return info.limbs.filter(l => l.kind === kind && (group === undefined || l.group === group))
}
