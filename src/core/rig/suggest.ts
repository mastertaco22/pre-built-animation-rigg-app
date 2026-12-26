import { Box3, Vector3 } from 'three'
import type { BodyTemplate, MarkerPositions } from './types'
import type { Vec3 } from '../types'
import type { CollisionMesh } from '../util/CollisionMesh'
import {
  ShapeProbe, refineAlongBody, refineBiped, refineBird, refineBlob, refineFins, refineHumanoid, refineMultiLeg,
  refineQuadrupedBody, refineWings
} from './refine'
import { curveSkeleton } from './curveSkeleton'
import { COARSE, mirrorSymmetry, SYMMETRIC } from '../pose/symmetry'
import { readBiped, readHumanoid, readQuadruped, type BodyHints } from './anatomy'

export interface Bounds { min: Vec3, max: Vec3 }

export function boundsOf (positions: Float32Array): Bounds {
  const b = new Box3()
  const v = new Vector3()
  for (let i = 0; i < positions.length; i += 3) b.expandByPoint(v.set(positions[i], positions[i + 1], positions[i + 2]))
  return { min: b.min.toArray() as Vec3, max: b.max.toArray() as Vec3 }
}

/** Converts a template's normalized guess into creature space using the bounding box. */
export function guessToPoint (guess: Vec3, b: Bounds): Vec3 {
  const cx = (b.min[0] + b.max[0]) / 2
  const cz = (b.min[2] + b.max[2]) / 2
  const hw = (b.max[0] - b.min[0]) / 2
  const hl = (b.max[2] - b.min[2]) / 2
  const h = b.max[1] - b.min[1]
  return [cx + guess[0] * hw, b.min[1] + guess[1] * h, cz + guess[2] * hl]
}

/**
 * Suggests initial marker positions for a body template. Uses the template's normalized
 * guesses, then refines them with simple shape analysis (e.g. finding the four feet of a
 * quadruped from the lowest vertices), then re-centers markers inside the mesh.
 * The result is only a starting point: the user is expected to check and drag markers.
 */
export function suggestMarkers (template: BodyTemplate, collision: CollisionMesh, hints: BodyHints = {}, info: { traced?: boolean, symmetric?: boolean } = {}): MarkerPositions {
  const pos = collision.welded.positions
  const b = boundsOf(pos)
  const out: MarkerPositions = {}
  for (const m of template.markers) out[m.id] = guessToPoint(m.guess, b)

  const probe = new ShapeProbe(pos, b)
  const hw = (b.max[0] - b.min[0]) / 2
  const len = b.max[2] - b.min[2]
  // Limbs traced through the middle of the model (curveSkeleton.ts / anatomy.ts); the simpler
  // shape guesses below are kept for bodies the skeleton cannot be read as.
  let traced: Set<string> | null = null
  if (['humanoid', 'biped', 'quadruped', 'dragon'].includes(template.id)) {
    const body = template.id === 'dragon' ? bodyOnly(pos, collision.welded.triangles, b, Math.min(hw * 0.3, len * 0.2)) : null
    const read = template.id === 'humanoid' ? readHumanoid : template.id === 'biped' ? readBiped : readQuadruped
    traced = body !== null
      ? read(curveSkeleton(body.pos, body.tri), body.pos, boundsOf(body.pos), out, hints)
      : read(curveSkeleton(pos, collision.welded.triangles), pos, b, out, hints)
  }
  info.traced = traced !== null
  switch (traced !== null ? 'traced' : template.id) {
    case 'traced': if (template.id === 'dragon') refineWings(out, probe); break
    case 'quadruped': refineQuadruped(out, pos, b); break
    case 'humanoid': refineHumanoid(out, probe); break
    case 'biped': refineBiped(out, probe); break
    case 'dragon': refineQuadrupedBody(out, probe, Math.min(hw * 0.3, len * 0.2)); refineWings(out, probe); break
    case 'bird': refineBird(out, probe); refineWings(out, probe); break
    case 'serpent': refineAlongBody(out, probe, ['head', 'neck', 'body_1', 'body_2', 'body_3'], 'snout', 'tail_tip'); break
    case 'fish': refineAlongBody(out, probe, ['head', 'body', 'tail_base'], 'snout', 'tail_tip'); refineFins(out, probe); break
    case 'insect': refineAlongBody(out, probe, ['head', 'thorax', 'abdomen_base'], 'mouth', 'abdomen_tip', 0.08); refineMultiLeg(out, probe, ['l1', 'l2', 'l3'], 'thorax'); break
    case 'spider': refineAlongBody(out, probe, ['thorax', 'abdomen'], 'eyes', 'spinnerets', 0.12); refineMultiLeg(out, probe, ['l1', 'l2', 'l3', 'l4'], 'thorax'); break
    case 'blob': refineBlob(out, probe); break
  }

  // A model that mirrors onto itself gets a mirrored rig (see enforceSymmetry).
  const symmetric = traced !== null && mirrorSymmetry(pos, COARSE) >= SYMMETRIC
  info.symmetric = symmetric
  recenterMarkers(template, out, collision, traced ?? undefined, symmetric)
  return out
}

/** Triangles of the middle of the body (a dragon without its spread wings). */
function bodyOnly (pos: Float32Array, tri: Uint32Array, b: Bounds, halfWidth: number): { pos: Float32Array, tri: Uint32Array } | null {
  const cx = (b.min[0] + b.max[0]) / 2
  const keep: number[] = []
  for (let t = 0; t < tri.length; t += 3) {
    let ok = true
    for (let k = 0; k < 3; k++) if (Math.abs(pos[tri[t + k] * 3] - cx) > halfWidth) ok = false
    if (ok) keep.push(tri[t], tri[t + 1], tri[t + 2])
  }
  return keep.length >= 30 ? { pos, tri: new Uint32Array(keep) } : null
}

/** Moves markers inside the mesh along their snap axes (center markers onto the center plane). */
export function recenterMarkers (template: BodyTemplate, out: MarkerPositions, collision: CollisionMesh, traced?: Set<string>, average = false): void {
  const b = boundsOf(collision.welded.positions)
  for (const m of template.markers) {
    if (out[m.id] === undefined) continue
    let p = new Vector3(...out[m.id])
    if (m.side === 'C') p.x = (b.min[0] + b.max[0]) / 2
    // Joints traced along the skeleton are already in the middle of their limb; snapping them
    // along an axis could jump to a neighbouring leg.
    if (traced?.has(m.id) === true) { out[m.id] = [p.x, p.y, p.z]; continue }
    const axes = m.snap ?? (m.side === 'C' ? ['y'] : [])
    for (const a of axes) {
      const axis: Vec3 = a === 'x' ? [1, 0, 0] : a === 'y' ? [0, 1, 0] : [0, 0, 1]
      const c = collision.centerAlongAxis(p, axis)
      // Never move more than 25% of the creature size in one step (avoids jumping to other parts).
      if (c.distanceTo(p) < collision.diag * 0.25) p = c
    }
    out[m.id] = [p.x, p.y, p.z]
  }
  enforceSymmetry(template, out, (b.min[0] + b.max[0]) / 2, traced, average)
}

/**
 * Mirrors every left marker onto its right partner (x negated around the center plane).
 * Pairs that were both traced on the model itself are left as they are (a pose that is not
 * symmetric, such as one arm raised); a side that was not found copies the other side.
 */
export function enforceSymmetry (template: BodyTemplate, markers: MarkerPositions, centerX = 0, traced?: Set<string>, average = false): void {
  for (const m of template.markers) {
    if (m.side === 'C') { markers[m.id] = [centerX, markers[m.id][1], markers[m.id][2]]; continue }
    if (traced !== undefined && m.mirror !== undefined) {
      const l = m.side === 'L' ? m.id : m.mirror; const r = m.side === 'L' ? m.mirror : m.id
      if (traced.has(l) && traced.has(r)) {
        // On a model that is itself symmetric, the two traced sides only differ by tracing
        // noise: both become the average of the two (one mirrored).
        if (average && m.side === 'L' && markers[l] !== undefined && markers[r] !== undefined) {
          const a = markers[l]; const b = markers[r]
          const x = ((a[0] - centerX) + (centerX - b[0])) / 2
          markers[l] = [centerX + x, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2]
          markers[r] = [centerX - x, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2]
        }
        continue
      }
      if (traced.has(r) && !traced.has(l) && m.side === 'R') {
        const p = markers[m.id]
        markers[m.mirror] = [2 * centerX - p[0], p[1], p[2]]
        continue
      }
    }
    if (m.side === 'L' && m.mirror !== undefined && markers[m.id] !== undefined) {
      const p = markers[m.id]
      markers[m.mirror] = [2 * centerX - p[0], p[1], p[2]]
    }
  }
}

function centroid (pts: Vector3[]): Vector3 | null {
  if (pts.length === 0) return null
  const c = new Vector3()
  pts.forEach(p => c.add(p))
  return c.divideScalar(pts.length)
}

function refineQuadruped (out: MarkerPositions, pos: Float32Array, b: Bounds): void {
  const h = b.max[1] - b.min[1]
  const len = b.max[2] - b.min[2]
  const cx = (b.min[0] + b.max[0]) / 2
  const all: Vector3[] = []
  for (let i = 0; i < pos.length; i += 3) all.push(new Vector3(pos[i], pos[i + 1], pos[i + 2]))

  // Feet: the lowest vertices, split into four quadrants.
  const low = all.filter(v => v.y < b.min[1] + h * 0.07)
  if (low.length >= 8) {
    const zs = low.map(v => v.z).sort((a, c) => a - c)
    // Split front/back at the biggest gap in z between ground-contact vertices.
    let splitZ = zs[Math.floor(zs.length / 2)]
    let bestGap = 0
    for (let i = Math.floor(zs.length * 0.15); i < Math.ceil(zs.length * 0.85); i++) {
      const gap = zs[i + 1] - zs[i]
      if (gap > bestGap) { bestGap = gap; splitZ = (zs[i] + zs[i + 1]) / 2 }
    }
    const quad = (left: boolean, front: boolean): Vector3 | null => centroid(low.filter(v => (v.x > cx) === left && (v.z > splitZ) === front))
    const feet = { fl: quad(true, true), fr: quad(false, true), rl: quad(true, false), rr: quad(false, false) }
    if (feet.fl !== null && feet.fr !== null && feet.rl !== null && feet.rr !== null) {
      const legH = h * 0.04
      const upperJoint: Record<string, string> = { fl: 'shoulder', fr: 'shoulder', rl: 'hip', rr: 'hip' }
      const midJoint: Record<string, string> = { fl: 'elbow', fr: 'elbow', rl: 'knee', rr: 'knee' }
      for (const [k, f] of Object.entries(feet) as Array<[string, Vector3]>) {
        const topY = out[`${k}_${upperJoint[k]}`][1]
        out[`${k}_foot`] = [f.x, b.min[1] + legH, f.z]
        out[`${k}_${upperJoint[k]}`] = [cx + (f.x - cx) * 0.8, topY, f.z]
        const midY = b.min[1] + (topY - b.min[1]) * 0.45
        out[`${k}_${midJoint[k]}`] = [f.x, midY, f.z]
      }
      const frontZ = (feet.fl.z + feet.fr.z) / 2
      const rearZ = (feet.rl.z + feet.rr.z) / 2
      const bodyY = out.pelvis[1]
      out.pelvis = [cx, bodyY, rearZ]
      out.neck = [cx, out.neck[1], frontZ + (frontZ - rearZ) * 0.08]
      out.spine = [cx, bodyY, (frontZ + rearZ) / 2]

      // Head and snout: frontmost vertices.
      const maxZ = b.max[2]
      const snoutPts = all.filter(v => v.z > maxZ - len * 0.04)
      const snout = centroid(snoutPts)
      if (snout !== null) out.snout = [cx, snout.y, snout.z - len * 0.01]
      const headPts = all.filter(v => v.z > maxZ - len * 0.2 && v.z < maxZ - len * 0.05 && v.y > b.min[1] + h * 0.45)
      const head = centroid(headPts)
      if (head !== null) out.head = [cx, head.y, head.z]
      if (out.neck[2] > out.head[2] - len * 0.03) out.neck[2] = out.head[2] - len * 0.08

      // Tail: rearmost vertices, if they lie behind the back legs.
      const minZ = b.min[2]
      if (minZ < rearZ - len * 0.08) {
        const tipPts = all.filter(v => v.z < minZ + len * 0.03)
        const tip = centroid(tipPts)
        if (tip !== null) out.tail_tip = [cx, tip.y, tip.z + len * 0.01]
        // Tail base: just behind the pelvis, at the height of the rear body surface.
        const baseZ = rearZ - Math.min(len * 0.08, (rearZ - minZ) * 0.2)
        out.tail_base = [cx, bodyY, baseZ]
      } else {
        out.tail_base = [cx, bodyY, rearZ - len * 0.05]
        out.tail_tip = [cx, bodyY, rearZ - len * 0.12]
      }
    }
  }
}
