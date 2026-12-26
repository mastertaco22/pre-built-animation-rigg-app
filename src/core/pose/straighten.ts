import { BufferAttribute, Mesh, Quaternion, Vector3 } from 'three'
import type { RigBone, RigData } from '../rig/types'
import type { SkinData } from '../rig/creature'
import { COARSE, mirrorSymmetry, SYMMETRIC } from './symmetry'

export { COARSE, mirrorSymmetry, SYMMETRIC }

/**
 * Straightening a model into a symmetric pose.
 *
 * A model made from a photo has the pose of the photo: an arm raised, the head tilted, a tail
 * curled to one side. Joints are easier to place, and animations look right on both sides,
 * when the model stands symmetrically. After a first rig (which finds where every limb is),
 * each bone is turned to a symmetric direction:
 *
 *  - bones down the middle (spine, neck, head, tail) are lined up in the middle plane;
 *  - each left limb and its right partner point in mirrored directions (the average of the two);
 *  - for humanoids, the arms go straight out to the sides (T-pose) and the legs straight down.
 *
 * The mesh follows its bones with the skin weights (dual-quaternion skinning, which keeps
 * volume at shoulders and hips better than a plain weighted average), and the result becomes
 * the new model to rig again.
 */

export interface PoseReading {
  /** Largest angle between a left bone and the mirror image of its right partner (degrees). */
  asymmetry: number
  /** Which limb group that was ("arm", "front", "wing", ...). */
  asymmetricLimb: string | null
  /** How far the middle of the body (spine, neck, head) leans or turns sideways (degrees). */
  lean: number
  /** Humanoids: how far the arms are from a T-pose, on average (degrees; 90 = hanging down). */
  armsFromT: number | null
}

export interface Straightened {
  meshes: Mesh[]
  /** The largest turn given to any bone (degrees). */
  maxTurn: number
}

const deg = (r: number): number => r * 180 / Math.PI

function dir (b: RigBone): Vector3 {
  return new Vector3(b.tail[0] - b.head[0], b.tail[1] - b.head[1], b.tail[2] - b.head[2]).normalize()
}

const mirror = (v: Vector3): Vector3 => new Vector3(-v.x, v.y, v.z)

/** Partner bone on the other side, or -1. */
function partners (rig: RigData): number[] {
  const out = rig.bones.map(() => -1)
  rig.bones.forEach((b, i) => {
    if (b.side !== 'L') return
    let best = -1; let bd = Infinity
    rig.bones.forEach((o, j) => {
      if (o.side !== 'R' || o.role !== b.role) return
      if (b.limb !== undefined && (o.limb?.group !== b.limb.group || o.limb.order !== b.limb.order || o.limbSegment !== b.limbSegment)) return
      if (b.chain !== undefined && (o.chain === undefined || o.chainIndex !== b.chainIndex)) return
      const d = Math.hypot(b.head[0] + o.head[0] - 2 * center(rig), b.head[1] - o.head[1], b.head[2] - o.head[2])
      if (d < bd) { bd = d; best = j }
    })
    if (best >= 0) { out[i] = best; out[best] = i }
  })
  return out
}

function center (rig: RigData): number {
  const mid = rig.bones.filter(b => b.side === 'C')
  if (mid.length === 0) return 0
  return mid.reduce((a, b) => a + b.head[0], 0) / mid.length
}

/** Reads how the model stands: how asymmetric it is, and (humanoids) where the arms are. */
export function readPose (rig: RigData): PoseReading {
  const pair = partners(rig)
  let asymmetry = 0; let asymmetricLimb: string | null = null
  rig.bones.forEach((b, i) => {
    if (b.side !== 'L' || pair[i] < 0) return
    const a = deg(dir(b).angleTo(mirror(dir(rig.bones[pair[i]]))))
    if (a > asymmetry) { asymmetry = a; asymmetricLimb = b.limb?.group ?? b.chain ?? b.role }
  })
  let lean = 0
  for (const b of rig.bones) {
    if (b.side !== 'C' || b.role === 'root' || !['spine', 'chest', 'neck', 'head', 'pelvis'].includes(b.role)) continue
    const d = dir(b)
    lean = Math.max(lean, deg(Math.asin(Math.min(1, Math.abs(d.x)))))
  }
  let armsFromT: number | null = null
  if (rig.templateId === 'humanoid') {
    const arms = rig.bones.filter(b => b.limb?.kind === 'arm' && b.limbSegment === 0)
    if (arms.length > 0) armsFromT = arms.reduce((a, b) => a + deg(dir(b).angleTo(new Vector3(b.side === 'L' ? 1 : -1, 0, 0))), 0) / arms.length
  }
  return { asymmetry, asymmetricLimb, lean, armsFromT }
}

/**
 * Which part of the body a bone belongs to, for leaving a part alone: a limb and its mirror
 * partner together ("arm0"), a chain ("tail"), or the middle of the body.
 */
export function groupOf (b: RigBone): string {
  if (b.limb !== undefined) return `${b.limb.group}${b.limb.order}`
  if (b.chain !== undefined && b.chain !== 'spine' && b.chain !== 'neck') return b.chain
  return b.side === 'C' ? 'middle' : b.role
}

/** Target direction for every bone (null: keep it as it is relative to its parent). */
function targets (rig: RigData, leave: Set<string>, tpose: boolean, even: boolean): Array<Vector3 | null> {
  const pair = partners(rig)
  const humanoid = rig.templateId === 'humanoid'
  return rig.bones.map((b, i) => {
    if (b.role === 'root' || !b.deform && b.role !== 'pelvis') return null
    if (leave.has(groupOf(b))) return null
    const d = dir(b)
    if (humanoid && tpose && b.limb?.kind === 'arm') return new Vector3(b.side === 'L' ? 1 : b.side === 'R' ? -1 : 0, 0, 0)
    if (!even) return null
    if (humanoid && b.limb?.kind === 'leg' && (b.limbSegment ?? 0) < 2) return new Vector3(0, -1, 0)
    if (b.side === 'C') {
      // In the middle plane: no sideways component.
      const t = new Vector3(0, d.y, d.z)
      return t.lengthSq() > 0.04 ? t.normalize() : null
    }
    if (pair[i] < 0) return null
    const avg = b.side === 'L' ? d.clone().add(mirror(dir(rig.bones[pair[i]]))) : mirror(dir(rig.bones[pair[i]]).add(mirror(d)))
    return avg.lengthSq() > 1e-6 ? avg.normalize() : null
  })
}

/** Bones ordered so that every parent comes before its children. */
function order (rig: RigData): number[] {
  const out: number[] = []
  const seen = new Set<number>()
  const visit = (i: number): void => {
    if (seen.has(i)) return
    if (rig.bones[i].parent >= 0) visit(rig.bones[i].parent)
    seen.add(i); out.push(i)
  }
  rig.bones.forEach((_, i) => visit(i))
  return out
}

/** World rotation and new head position of every bone in the straightened pose. */
export function straightPose (rig: RigData, leave = new Set<string>(), tpose = true, even = true): { rot: Quaternion[], head: Vector3[], maxTurn: number } {
  const want = targets(rig, leave, tpose, even)
  const n = rig.bones.length
  const extra = rig.bones.map(() => new Quaternion())
  const rot = rig.bones.map(() => new Quaternion())
  const head = rig.bones.map(b => new Vector3(...b.head))
  const seq = order(rig)
  let maxTurn = 0
  const forward = (): void => {
    for (const i of seq) {
      const b = rig.bones[i]
      const p = b.parent
      const inherited = p >= 0 ? rot[p].clone() : new Quaternion()
      if (p >= 0) head[i] = new Vector3(...b.head).sub(new Vector3(...rig.bones[p].head)).applyQuaternion(rot[p]).add(head[p])
      const t = want[i]
      const base = t === null ? inherited : new Quaternion().setFromUnitVectors(dir(b).applyQuaternion(inherited), t).multiply(inherited)
      rot[i] = extra[i].clone().multiply(base)
    }
  }
  forward()
  for (let i = 0; i < n; i++) if (want[i] !== null) maxTurn = Math.max(maxTurn, deg(dir(rig.bones[i]).angleTo(want[i]!)))
  plantFeet(rig, extra, rot, head, forward)
  return { rot, head, maxTurn }
}

const tailOf = (rig: RigData, rot: Quaternion[], head: Vector3[], i: number): Vector3 => {
  const b = rig.bones[i]
  return new Vector3(b.tail[0] - b.head[0], b.tail[1] - b.head[1], b.tail[2] - b.head[2]).applyQuaternion(rot[i]).add(head[i])
}

/**
 * Keeps standing feet on the ground: evening out the spine or a leg can lift a foot or push it
 * into the floor. Each leg that stood on the ground (or whose partner did) is bent at its top
 * two joints (a few rounds of cyclic coordinate descent) until its end is back at that height.
 */
function plantFeet (rig: RigData, extra: Quaternion[], rot: Quaternion[], head: Vector3[], forward: () => void): void {
  let minY = Infinity; let maxY = -Infinity
  for (const b of rig.bones) { minY = Math.min(minY, b.head[1], b.tail[1]); maxY = Math.max(maxY, b.head[1], b.tail[1]) }
  const h = Math.max(1e-9, maxY - minY)
  const chains = new Map<string, number[]>()
  rig.bones.forEach((b, i) => {
    if (b.limb?.kind !== 'leg' || !b.deform) return
    const key = `${b.limb.id}`
    chains.set(key, [...(chains.get(key) ?? []), i])
  })
  const ends = new Map<string, { chain: number[], end: number, y: number }>()
  for (const [key, chain] of chains) {
    chain.sort((a, b) => (rig.bones[a].limbSegment ?? 0) - (rig.bones[b].limbSegment ?? 0))
    const end = chain[chain.length - 1]
    ends.set(key, { chain, end, y: rig.bones[end].tail[1] })
  }
  // Standing: as low as the lowest leg end (paw joints sit a little above the floor).
  const lowest = Math.min(...[...ends.values()].map(e => e.y))
  const grounded = (y: number): boolean => y < lowest + h * 0.06
  const pair = partners(rig)
  for (const { chain, end, y } of ends.values()) {
    if (chain.length < 2) continue
    const other = pair[end] >= 0 ? rig.bones[pair[end]].tail[1] : y
    if (!grounded(y) && !grounded(other)) continue
    const goalY = Math.min(y, other)
    for (let round = 0; round < 12; round++) {
      const now = tailOf(rig, rot, head, end)
      if (Math.abs(now.y - goalY) < h * 0.002) break
      const goal = new Vector3(now.x, goalY, now.z)
      for (const j of [chain[1], chain[0]]) {
        const tip = tailOf(rig, rot, head, end)
        const a = tip.clone().sub(head[j]); const g = goal.clone().sub(head[j])
        if (a.lengthSq() < 1e-12 || g.lengthSq() < 1e-12) continue
        const q = new Quaternion().setFromUnitVectors(a.normalize(), g.normalize())
        extra[j].premultiply(q)
        forward()
      }
    }
  }
}

/**
 * Bends the (creature-space) meshes into the straightened pose. Returns new meshes with the
 * same materials, UVs and topology.
 */
export function straightenMeshes (meshes: Mesh[], rig: RigData, skins: SkinData[], leave = new Set<string>(), tpose = true, even = true): Straightened {
  const { rot, head, maxTurn } = straightPose(rig, leave, tpose, even)
  // Each bone's motion as a dual quaternion: v' = q v q* + t, with t = head' - q head.
  const real = rot
  const dual = rig.bones.map((b, i) => {
    const t = head[i].clone().sub(new Vector3(...b.head).applyQuaternion(rot[i]))
    const q = rot[i]
    // dual = 0.5 * (t as pure quaternion) * q
    return new Quaternion(
      0.5 * (t.x * q.w + t.y * q.z - t.z * q.y),
      0.5 * (-t.x * q.z + t.y * q.w + t.z * q.x),
      0.5 * (t.x * q.y - t.y * q.x + t.z * q.w),
      -0.5 * (t.x * q.x + t.y * q.y + t.z * q.z)
    )
  })
  const out = meshes.map((m, mi) => {
    const g = m.geometry.clone()
    const pos = g.getAttribute('position') as BufferAttribute
    const nor = g.getAttribute('normal') as BufferAttribute | undefined
    const { indices, weights } = skins[mi]
    const v = new Vector3(); const n = new Vector3()
    const r = new Quaternion(); const d = new Quaternion()
    for (let k = 0; k < pos.count; k++) {
      r.set(0, 0, 0, 0); d.set(0, 0, 0, 0)
      let first: Quaternion | null = null
      for (let s = 0; s < 4; s++) {
        const w = weights[k * 4 + s]
        if (w <= 0) continue
        const j = indices[k * 4 + s]
        const qr = real[j]; const qd = dual[j]
        if (first === null) first = qr
        // Blend along the shorter way round.
        const sw = first.dot(qr) < 0 ? -w : w
        r.x += qr.x * sw; r.y += qr.y * sw; r.z += qr.z * sw; r.w += qr.w * sw
        d.x += qd.x * sw; d.y += qd.y * sw; d.z += qd.z * sw; d.w += qd.w * sw
      }
      if (first === null) continue
      const len = Math.hypot(r.x, r.y, r.z, r.w)
      r.x /= len; r.y /= len; r.z /= len; r.w /= len
      d.x /= len; d.y /= len; d.z /= len; d.w /= len
      // Translation t = 2 * dual * conj(real).
      const tx = 2 * (-d.w * r.x + d.x * r.w - d.y * r.z + d.z * r.y)
      const ty = 2 * (-d.w * r.y + d.x * r.z + d.y * r.w - d.z * r.x)
      const tz = 2 * (-d.w * r.z - d.x * r.y + d.y * r.x + d.z * r.w)
      v.fromBufferAttribute(pos, k).applyQuaternion(r)
      pos.setXYZ(k, v.x + tx, v.y + ty, v.z + tz)
      if (nor !== undefined) { n.fromBufferAttribute(nor, k).applyQuaternion(r).normalize(); nor.setXYZ(k, n.x, n.y, n.z) }
    }
    pos.needsUpdate = true
    if (nor !== undefined) nor.needsUpdate = true
    g.computeBoundingBox(); g.computeBoundingSphere()
    const copy = new Mesh(g, m.material)
    copy.name = m.name
    copy.castShadow = true
    copy.receiveShadow = true
    return copy
  })
  return { meshes: out, maxTurn }
}

// ------------------------------------------------------------------------ safe straightening

/** An edge longer than this many times its old length, or shorter than its inverse, is torn. */
export const TEAR = 1.8
/** ...and changes length by more than this share of the model's size. */
const TEAR_VISIBLE = 0.004
/** A part of the body is left alone when this share of its edges (and at least TEAR_MIN) tear. */
const TEAR_SHARE = 0.01
const TEAR_MIN = 6

/** Torn edges per body part (by the bone that moves each edge's ends most). */
export function tears (before: Mesh[], after: Mesh[], rig: RigData, skins: SkinData[]): { torn: Map<string, number>, edges: Map<string, number>, total: number, share: number } {
  const torn = new Map<string, number>(); const edges = new Map<string, number>()
  let total = 0; let count = 0
  const group = rig.bones.map(groupOf)
  // A tear also has to be visible: tiny edges (raw scanned or generated meshes have many) can
  // stretch a lot relative to their length while moving far less than a pixel.
  const lo = [Infinity, Infinity, Infinity]; const hi = [-Infinity, -Infinity, -Infinity]
  for (const m of before) {
    const p = m.geometry.getAttribute('position')
    for (let i = 0; i < p.count; i++) for (let k = 0; k < 3; k++) { const x = p.getComponent(i, k); if (x < lo[k]) lo[k] = x; if (x > hi[k]) hi[k] = x }
  }
  const visible = Math.hypot(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]) * TEAR_VISIBLE
  before.forEach((m, mi) => {
    const a = m.geometry.getAttribute('position'); const b = after[mi].geometry.getAttribute('position')
    const index = m.geometry.getIndex()
    const tri = index !== null ? (index.array as ArrayLike<number>) : Array.from({ length: a.count }, (_, i) => i)
    const { indices, weights } = skins[mi]
    const main = (v: number): string => {
      let best = 0; let bw = -1
      for (let s = 0; s < 4; s++) if (weights[v * 4 + s] > bw) { bw = weights[v * 4 + s]; best = indices[v * 4 + s] }
      return group[best]
    }
    const len = (p: typeof a, i: number, j: number): number => Math.hypot(p.getX(i) - p.getX(j), p.getY(i) - p.getY(j), p.getZ(i) - p.getZ(j))
    for (let t = 0; t + 2 < tri.length; t += 3) {
      for (let k = 0; k < 3; k++) {
        const i = tri[t + k]; const j = tri[t + (k + 1) % 3]
        if (i > j) continue // each edge once (from either of its two triangles)
        const l0 = len(a, i, j)
        if (l0 < 1e-9) continue
        const l1 = len(b, i, j)
        const r = l1 / l0
        const g = main(i)
        edges.set(g, (edges.get(g) ?? 0) + 1); count++
        if ((r > TEAR || r < 1 / TEAR) && Math.abs(l1 - l0) > visible) {
          const gj = main(j)
          torn.set(g, (torn.get(g) ?? 0) + 1)
          if (gj !== g) torn.set(gj, (torn.get(gj) ?? 0) + 1)
          total++
        }
      }
    }
  })
  return { torn, edges, total, share: total / Math.max(1, count) }
}

export interface StraightenResult {
  /** The straightened meshes (creature space), or null when the model is left as it is. */
  meshes: Mesh[] | null
  /** How the rig stood before. */
  reading: PoseReading
  /** Share of the model that mirrors onto itself (mirrorSymmetry at COARSE), before. */
  symmetry: number
  /** Body parts that were left as they are, because moving them would tear the model. */
  left: string[]
  /** Whether a humanoid's arms were put in a T-pose. */
  tpose: boolean
  /** Whether left and right were evened out (the model itself was lopsided). */
  evened: boolean
  maxTurn: number
  /** Why nothing was changed (when meshes is null). */
  reason?: string
}


/**
 * Straightens the model where that is safe. Two separate things:
 *  - a humanoid's arms go out to a T-pose (when they are real arms, below the neck);
 *  - left and right are evened out, only when the model itself is lopsided (a rig is often a
 *    little uneven on a symmetric model, and evening that out would make the model lopsided).
 * A body part whose move would tear the model (the rig is wrong there, or the part is fused to
 * the body) stops the change.
 */
export function straightenSafely (meshes: Mesh[], rig: RigData, skins: SkinData[], allowEven = true): StraightenResult {
  const reading = readPose(rig)
  const symmetry = mirrorSymmetry(allPositions(meshes), COARSE)
  const kept = (reason: string, left: string[] = []): StraightenResult => ({ meshes: null, reading, symmetry, left, tpose: false, evened: false, maxTurn: 0, reason })
  const even = allowEven && symmetry < SYMMETRIC
  let tpose = rig.templateId === 'humanoid' && reading.armsFromT !== null && reading.armsFromT > 15 && armsBelowNeck(rig)
  if (!even && !tpose && !allowEven) return kept('evening out left and right did not make the model more symmetric')
  if (!even && !tpose) {
    const arms = rig.templateId !== 'humanoid' || reading.armsFromT === null
      ? ''
      : reading.armsFromT <= 15 ? ' and its arms are already in a T-pose' : ' and its arms are not ones that can be raised'
    return kept(`the model is already symmetric (${Math.round(symmetry * 100)}% of it mirrors onto itself)${arms}`)
  }
  // A left and right limb pointing very different ways are rarely one pair in a pose; more
  // often the rig is wrong there (an arm traced into a leg), and moving them would wreck the model.
  const odd = oddPairs(rig)
  if (odd.length > 0) return kept(`the left and right ${odd.map(partName).join(' and ')} differ too much to be a pair (the rig may be wrong there)`, odd)
  const leave = new Set<string>()
  for (let round = 0; round < 5; round++) {
    if (!even && !tpose) break
    const st = straightenMeshes(meshes, rig, skins, leave, tpose, even)
    const t = tears(meshes, st.meshes, rig, skins)
    const bad = [...t.torn.entries()].filter(([g, n]) => n >= Math.max(TEAR_MIN, TEAR_SHARE * (t.edges.get(g) ?? 0)) && !leave.has(g)).map(([g]) => g)
    if (bad.length === 0) {
      if (st.maxTurn < 1) break
      return { meshes: st.meshes, reading, symmetry, left: [...leave], tpose, evened: even, maxTurn: st.maxTurn }
    }
    // Arms that tear in a T-pose (pressed against the body) stay where they are.
    if (tpose && bad.some(g => g.startsWith('arm'))) { tpose = false; continue }
    // A limb that tears when evened out is fused to the body or rigged wrong: leave it all.
    const limbs = bad.filter(g => rig.bones.some(b => b.limb !== undefined && groupOf(b) === g))
    if (limbs.length > 0) return kept(`evening out the ${limbs.map(partName).join(' and ')} would tear the model`, limbs)
    for (const g of bad) leave.add(g)
  }
  return kept(even ? 'straightening would tear the model' : 'the arms are pressed against the body, so they stay as they are')
}

/** A humanoid's arms start below its neck (they are not ears or horns rigged as arms). */
function armsBelowNeck (rig: RigData): boolean {
  const neck = rig.bones.find(b => b.role === 'neck')
  const arms = rig.bones.filter(b => b.limb?.kind === 'arm' && b.limbSegment === 0)
  return neck !== undefined && arms.length > 0 && arms.every(a => a.head[1] < neck.head[1])
}

/** Maximum angle between a left limb's bones and their mirrored right partners (degrees). */
export const ODD_PAIR = 80

function oddPairs (rig: RigData): string[] {
  const pair = partners(rig)
  const out = new Set<string>()
  rig.bones.forEach((b, i) => {
    if (b.side !== 'L' || pair[i] < 0 || b.limb === undefined) return
    if (deg(dir(b).angleTo(mirror(dir(rig.bones[pair[i]])))) > ODD_PAIR) out.add(groupOf(b))
  })
  return [...out]
}

/** Plain name of a body part group ("arm0" -> "arms", "front0" -> "front legs"). */
export function partName (g: string): string {
  const base = g.replace(/\d+$/, '')
  const names: Record<string, string> = { arm: 'arms', front: 'front legs', rear: 'legs', mid: 'middle legs', wing: 'wings', fin: 'fins', middle: 'body', tail: 'tail' }
  return names[base] ?? base
}



function allPositions (meshes: Mesh[]): Float32Array {
  const total = meshes.reduce((a, m) => a + m.geometry.getAttribute('position').count, 0)
  const out = new Float32Array(total * 3)
  let k = 0
  for (const m of meshes) {
    const p = m.geometry.getAttribute('position')
    for (let i = 0; i < p.count; i++) { out[k++] = p.getX(i); out[k++] = p.getY(i); out[k++] = p.getZ(i) }
  }
  return out
}
