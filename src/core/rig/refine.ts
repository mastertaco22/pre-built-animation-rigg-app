import { Vector3 } from 'three'
import type { MarkerPositions } from './types'
import type { Vec3 } from '../types'
import type { Bounds } from './suggest'

/**
 * Shape-analysis heuristics that move the template's first-guess markers closer to the right
 * body parts (feet on the ground, hands at the arm ends, wing tips, leg tips...). They only need
 * to be roughly right: markers are re-centered inside the mesh afterwards and the user checks them.
 * Every step falls back to the template guess when the shape does not look as expected.
 */
export class ShapeProbe {
  readonly pts: Vector3[]
  readonly cx: number
  readonly h: number
  readonly len: number
  readonly hw: number
  constructor (positions: Float32Array, readonly b: Bounds) {
    this.pts = []
    for (let i = 0; i < positions.length; i += 3) this.pts.push(new Vector3(positions[i], positions[i + 1], positions[i + 2]))
    this.cx = (b.min[0] + b.max[0]) / 2
    this.h = b.max[1] - b.min[1]
    this.len = b.max[2] - b.min[2]
    this.hw = (b.max[0] - b.min[0]) / 2
  }

  where (pred: (v: Vector3) => boolean): Vector3[] { return this.pts.filter(pred) }

  /** Centroid of the points that are within `frac` (of the extent) of the extreme along `key`. */
  extreme (key: (v: Vector3) => number, frac: number, pred: (v: Vector3) => boolean = () => true): Vector3 | null {
    const set = this.where(pred)
    if (set.length === 0) return null
    let mx = -Infinity; let mn = Infinity
    for (const v of set) { const k = key(v); if (k > mx) mx = k; if (k < mn) mn = k }
    const cut = mx - (mx - mn) * frac
    return centroid(set.filter(v => key(v) >= cut))
  }

  /** Centroid of the points in a thin slab across z (optionally only near the center line). */
  sliceZ (z: number, width: number, pred: (v: Vector3) => boolean = () => true): Vector3 | null {
    return centroid(this.where(v => Math.abs(v.z - z) < width && pred(v)))
  }

  /** Lowest points (ground contacts). */
  low (frac = 0.06): Vector3[] { return this.where(v => v.y < this.b.min[1] + this.h * frac) }

  isLeft (v: Vector3): boolean { return v.x > this.cx }

  /**
   * Width (as a fraction of the height) of the body part crossing the center line at height
   * `f` (fraction of the height): parts separated from it by a gap (a hand held away from
   * the body, a hat feather) are not counted. null when the height has too few points.
   */
  centralWidth (f: number): number | null {
    const y0 = this.b.min[1] + this.h * f
    const bin = this.h * 0.01
    const occ = new Set<number>()
    for (const v of this.pts) if (Math.abs(v.y - y0) < this.h * 0.012) occ.add(Math.floor((v.x - this.cx) / bin))
    if (occ.size < 3) return null
    let lo = 0; let hi = 0
    while (occ.has(lo - 1) || occ.has(lo - 2) || occ.has(lo - 3)) lo--
    while (occ.has(hi + 1) || occ.has(hi + 2) || occ.has(hi + 3)) hi++
    return (hi - lo + 1) * 0.01
  }
}

export function centroid (pts: Vector3[]): Vector3 | null {
  if (pts.length === 0) return null
  const c = new Vector3()
  pts.forEach(p => c.add(p))
  return c.divideScalar(pts.length)
}

function V (p: Vec3): Vector3 { return new Vector3(p[0], p[1], p[2]) }

/** Splits points into `k` clusters by angle around a center (for leg tips spread around a body). */
function angularClusters (pts: Vector3[], c: Vector3, k: number): Vector3[][] | null {
  if (pts.length < k * 2) return null
  const withA = pts.map(p => ({ p, a: Math.atan2(p.z - c.z, Math.abs(p.x - c.x)) })).sort((a, b) => b.a - a.a)
  // Biggest k-1 gaps in angle split the clusters (front-most first).
  const gaps = withA.slice(1).map((w, i) => ({ i: i + 1, g: withA[i].a - w.a })).sort((a, b) => b.g - a.g).slice(0, k - 1).map(g => g.i).sort((a, b) => a - b)
  const out: Vector3[][] = []
  let start = 0
  for (const g of [...gaps, withA.length]) { out.push(withA.slice(start, g).map(w => w.p)); start = g }
  return out.every(c => c.length > 0) ? out : null
}

// -------------------------------------------------------------------------------------------

/** Humanoids and upright bipeds: hands at the arm ends, feet from the lowest points. */
/**
 * Height (fraction of the total) of the neck: the narrowest part of the body between the
 * shoulders and the top of the head. About 0.86 for realistic proportions, much lower for
 * cartoon characters with big heads (or tall hats).
 */
export function measureNeck (s: ShapeProbe): number {
  const widths: Array<[number, number]> = []
  for (let f = 0.55; f <= 0.951; f += 0.02) {
    const w = s.centralWidth(f)
    if (w !== null) widths.push([f, w])
  }
  if (widths.length < 5) return 0.86
  const min = Math.min(...widths.map(w => w[1]))
  // The lowest of the narrowest heights (above it come the head, hat and hair).
  const neck = widths.find(w => w[1] <= min * 1.15)
  return neck !== undefined ? Math.min(0.9, Math.max(0.6, neck[0])) : 0.86
}

export function refineHumanoid (out: MarkerPositions, s: ShapeProbe): void {
  const { b, cx, h } = s
  // Proportions: everything below the neck scales with the neck height, so a big-headed
  // cartoon character gets shoulders, hips and knees where its body really has them.
  const neckF = measureNeck(s)
  const k = neckF / 0.86
  const headLen = 1 - neckF
  const at = (f: number): number => b.min[1] + h * f
  const top = s.extreme(v => v.y, 0.02)
  if (top !== null) {
    out.head_top = [cx, b.max[1] - h * 0.005, top.z]
    out.head = [cx, at(neckF + headLen * 0.45), top.z]
    out.neck = [cx, at(neckF - headLen * 0.18), top.z]
  }
  // Feet: lowest points split left/right.
  const low = s.low(0.04)
  for (const side of ['l', 'r'] as const) {
    const foot = low.filter(v => (side === 'l') === s.isLeft(v))
    if (foot.length < 3) continue
    const c = centroid(foot)!
    let minZ = Infinity; let maxZ = -Infinity
    for (const v of foot) { minZ = Math.min(minZ, v.z); maxZ = Math.max(maxZ, v.z) }
    const flen = maxZ - minZ
    out[`${side}_ankle`] = [c.x, b.min[1] + h * 0.045, minZ + flen * 0.22]
    out[`${side}_toe`] = [c.x, b.min[1] + h * 0.015, maxZ - flen * 0.12]
    const hipX = cx + Math.sign(c.x - cx) * Math.min(Math.abs(c.x - cx), h * 0.07 * k)
    out[`${side}_hip`] = [hipX, at(0.5 * k), out[`${side}_hip`][2]]
    out[`${side}_knee`] = [(hipX + c.x) / 2, at(0.28 * k), minZ + flen * 0.35]
  }
  // Hands: the points furthest out sideways between the hips and the head (hats, hair and
  // feathers above the shoulders are not hands).
  const bodyZ = out.neck[2]
  for (const side of ['l', 'r'] as const) {
    const sign = side === 'l' ? 1 : -1
    const shoulderF = neckF - headLen * 0.36
    const shoulder = new Vector3(cx + sign * h * 0.095 * k, at(shoulderF), bodyZ)
    out[`${side}_shoulder`] = [shoulder.x, shoulder.y, shoulder.z]
    const hand = s.extreme(v => sign * (v.x - cx), 0.03, v => v.y > at(0.35 * k) && v.y < at(neckF))
    if (hand !== null && sign * (hand.x - cx) >= h * 0.2) {
      // Arms held out (T-pose / A-pose).
      const wrist = hand.clone().lerp(shoulder, 0.24)
      out[`${side}_wrist`] = [wrist.x, wrist.y, wrist.z]
      const elbow = shoulder.clone().lerp(wrist, 0.5)
      out[`${side}_elbow`] = [elbow.x, elbow.y, elbow.z]
      continue
    }
    // Arms hanging beside the body: follow the outer edge of the body down from the shoulder.
    const edge = (y0: number, y1: number): Vector3 | null =>
      s.extreme(v => sign * (v.x - cx), 0.1, v => v.y > b.min[1] + h * y0 && v.y < b.min[1] + h * y1 && sign * (v.x - cx) > 0)
    const elbowF = shoulderF - 0.18 * k
    const wristF = shoulderF - 0.34 * k
    const el = edge(elbowF - 0.05 * k, elbowF + 0.05 * k)
    const wr = edge(wristF - 0.05 * k, wristF + 0.05 * k)
    const inset = sign * h * 0.03 * k
    out[`${side}_elbow`] = el !== null ? [el.x - inset, at(elbowF), el.z] : [shoulder.x + inset, at(elbowF), bodyZ]
    out[`${side}_wrist`] = wr !== null ? [wr.x - inset, at(wristF), wr.z] : [shoulder.x + inset, at(wristF), bodyZ]
  }
  out.pelvis = [cx, at(0.53 * k), out.pelvis[2]]
}

/** Bipedal creatures with a tail: feet from the lowest off-center points, head front, tail back. */
export function refineBiped (out: MarkerPositions, s: ShapeProbe): void {
  const { b, cx, h, len, hw } = s
  const low = s.low(0.06).filter(v => Math.abs(v.x - cx) > hw * 0.08)
  const feet: Record<string, Vector3> = {}
  for (const side of ['l', 'r'] as const) {
    const foot = low.filter(v => (side === 'l') === s.isLeft(v))
    if (foot.length < 3) continue
    const c = centroid(foot)!
    let minZ = Infinity; let maxZ = -Infinity
    for (const v of foot) { minZ = Math.min(minZ, v.z); maxZ = Math.max(maxZ, v.z) }
    feet[side] = c
    out[`${side}_toe`] = [c.x, b.min[1] + h * 0.015, maxZ - (maxZ - minZ) * 0.1]
    out[`${side}_ankle`] = [c.x, b.min[1] + h * 0.07, minZ + (maxZ - minZ) * 0.2]
  }
  const snout = s.extreme(v => v.z, 0.03, v => v.y > b.min[1] + h * 0.3)
  if (snout !== null) out.snout = [cx, snout.y, snout.z - len * 0.01]
  const tail = s.extreme(v => -v.z, 0.03)
  if (tail !== null && tail.z < b.min[2] + len * 0.2) out.tail_tip = [cx, tail.y, tail.z + len * 0.01]
  if (feet.l !== undefined && feet.r !== undefined) {
    const fz = (feet.l.z + feet.r.z) / 2
    const pelvisY = b.min[1] + h * 0.5
    out.pelvis = [cx, pelvisY, fz]
    for (const side of ['l', 'r'] as const) {
      const f = feet[side]
      const hipX = cx + (f.x - cx) * 0.85
      out[`${side}_hip`] = [hipX, pelvisY - h * 0.03, fz]
      out[`${side}_knee`] = [(hipX + f.x) / 2, b.min[1] + h * 0.3, fz + len * 0.04]
    }
    if (snout !== null) {
      const head = s.extreme(v => v.y, 0.15, v => v.z > snout.z - len * 0.22)
      if (head !== null) out.head = [cx, head.y - h * 0.04, Math.min(head.z, snout.z - len * 0.06)]
      out.neck = [cx, (out.head[1] + pelvisY) / 2 + h * 0.08, fz + (out.head[2] - fz) * 0.65]
      out.chest = [cx, (out.neck[1] + pelvisY) / 2, fz + (out.head[2] - fz) * 0.35]
      for (const side of ['l', 'r'] as const) {
        const sign = side === 'l' ? 1 : -1
        // Arms held out sideways (T-pose): the sideways extremes above the hips.
        const hand = s.extreme(v => sign * (v.x - cx), 0.03, v => v.y > pelvisY + h * 0.05)
        if (hand !== null && sign * (hand.x - cx) > hw * 0.6) {
          const reach = hand.x - cx
          const at = (u: number): Vec3 => [cx + reach * u, hand.y, hand.z]
          out[`${side}_shoulder`] = at(0.3)
          out[`${side}_elbow`] = at(0.62)
          out[`${side}_hand`] = at(0.86)
          continue
        }
        const sh = new Vector3(cx + sign * hw * 0.3, out.chest[1] - h * 0.04, out.chest[2] + len * 0.02)
        out[`${side}_shoulder`] = [sh.x, sh.y, sh.z]
        out[`${side}_elbow`] = [sh.x + sign * hw * 0.05, sh.y - h * 0.12, sh.z + len * 0.03]
        out[`${side}_hand`] = [sh.x + sign * hw * 0.05, sh.y - h * 0.18, sh.z + len * 0.09]
      }
    }
    out.tail_base = [cx, pelvisY, fz - len * 0.08]
  }
}

/** Wing tips at the sideways extremes; wing joints along the leading edge. */
export function refineWings (out: MarkerPositions, s: ShapeProbe): void {
  const { cx, hw } = s
  if (out.lw_tip === undefined) return
  const tip = s.extreme(v => v.x - cx, 0.02)
  if (tip === null || tip.x - cx < hw * 0.6) return // wings folded: keep guesses
  out.lw_tip = [tip.x, tip.y, tip.z]
  const root = V(out.lw_shoulder)
  for (const [id, u] of [['lw_elbow', 0.32], ['lw_wrist', 0.62]] as const) {
    const x = root.x + (tip.x - root.x) * u
    const slab = s.where(v => Math.abs(v.x - x) < hw * 0.04)
    if (slab.length < 3) continue
    // Leading edge: front-most points of the slab, a little behind the very edge.
    let maxZ = -Infinity; let minZ = Infinity
    for (const v of slab) { maxZ = Math.max(maxZ, v.z); minZ = Math.min(minZ, v.z) }
    const front = centroid(slab.filter(v => v.z > maxZ - (maxZ - minZ) * 0.2))!
    out[id] = [x, front.y, maxZ - (maxZ - minZ) * 0.12]
  }
}

/** Quadruped feet/head/tail analysis restricted to the body (ignores wings spread sideways). */
export function refineQuadrupedBody (out: MarkerPositions, s: ShapeProbe, bodyHalfWidth: number): void {
  const { b, cx, h, len } = s
  const near = (v: Vector3): boolean => Math.abs(v.x - cx) < bodyHalfWidth
  const low = s.low(0.07).filter(near)
  if (low.length < 8) return
  const zs = low.map(v => v.z).sort((a, c) => a - c)
  let splitZ = zs[Math.floor(zs.length / 2)]
  let bestGap = 0
  for (let i = Math.floor(zs.length * 0.15); i < Math.ceil(zs.length * 0.85); i++) {
    const gap = zs[i + 1] - zs[i]
    if (gap > bestGap) { bestGap = gap; splitZ = (zs[i] + zs[i + 1]) / 2 }
  }
  const quad = (left: boolean, front: boolean): Vector3 | null => centroid(low.filter(v => s.isLeft(v) === left && (v.z > splitZ) === front))
  const feet = { fl: quad(true, true), fr: quad(false, true), rl: quad(true, false), rr: quad(false, false) }
  if (feet.fl === null || feet.fr === null || feet.rl === null || feet.rr === null) return
  const upper: Record<string, string> = { fl: 'shoulder', fr: 'shoulder', rl: 'hip', rr: 'hip' }
  const mid: Record<string, string> = { fl: 'elbow', fr: 'elbow', rl: 'knee', rr: 'knee' }
  for (const [k, f] of Object.entries(feet) as Array<[string, Vector3]>) {
    const topY = out[`${k}_${upper[k]}`][1]
    out[`${k}_foot`] = [f.x, b.min[1] + h * 0.04, f.z]
    out[`${k}_${upper[k]}`] = [cx + (f.x - cx) * 0.8, topY, f.z]
    out[`${k}_${mid[k]}`] = [f.x, b.min[1] + (topY - b.min[1]) * 0.45, f.z]
  }
  const frontZ = (feet.fl.z + feet.fr.z) / 2
  const rearZ = (feet.rl.z + feet.rr.z) / 2
  const bodyY = out.pelvis[1]
  out.pelvis = [cx, bodyY, rearZ]
  out.spine = [cx, bodyY, (frontZ + rearZ) / 2]
  out.neck = [cx, out.neck[1], frontZ + (frontZ - rearZ) * 0.15]
  const snout = s.extreme(v => v.z, 0.03, near)
  if (snout !== null && snout.z > frontZ) {
    out.snout = [cx, snout.y, snout.z - len * 0.01]
    const head = centroid(s.where(v => near(v) && v.z > snout.z - len * 0.12 && v.z < snout.z - len * 0.03))
    if (head !== null) out.head = [cx, head.y, head.z]
  }
  const tail = s.extreme(v => -v.z, 0.03, near)
  if (tail !== null && tail.z < rearZ - len * 0.08) {
    out.tail_tip = [cx, tail.y, tail.z + len * 0.01]
    out.tail_base = [cx, bodyY, rearZ - Math.min(len * 0.06, (rearZ - tail.z) * 0.15)]
  }
}

/** Bird legs (two feet under the body), beak and tail. */
export function refineBird (out: MarkerPositions, s: ShapeProbe): void {
  const { b, cx, h, len, hw } = s
  const beak = s.extreme(v => v.z, 0.02, v => Math.abs(v.x - cx) < hw * 0.15)
  if (beak !== null) out.beak = [cx, beak.y, beak.z - len * 0.005]
  const tail = s.extreme(v => -v.z, 0.02, v => Math.abs(v.x - cx) < hw * 0.2)
  if (tail !== null) out.tail_tip = [cx, tail.y, tail.z + len * 0.01]
  const low = s.low(0.06).filter(v => Math.abs(v.x - cx) < hw * 0.3)
  for (const side of ['l', 'r'] as const) {
    const foot = centroid(low.filter(v => (side === 'l') === s.isLeft(v)))
    if (foot === null) continue
    out[`${side}_foot`] = [foot.x, b.min[1] + h * 0.03, foot.z]
    out[`${side}_knee`] = [foot.x, b.min[1] + h * 0.25, foot.z - len * 0.03]
    out[`${side}_hip`] = [cx + (foot.x - cx) * 0.8, out[`${side}_hip`][1], foot.z]
  }
}

/** Center-line markers follow the middle of the body slice at their z (straight serpents, fish). */
export function refineAlongBody (out: MarkerPositions, s: ShapeProbe, ids: string[], frontId: string, backId: string, centralFrac = 0.35): void {
  const { cx, len, hw } = s
  const central = (v: Vector3): boolean => Math.abs(v.x - cx) < hw * centralFrac
  const front = s.extreme(v => v.z, 0.01, central)
  const back = s.extreme(v => -v.z, 0.01, central)
  if (front !== null) out[frontId] = [cx, front.y, front.z - len * 0.005]
  if (back !== null) out[backId] = [cx, back.y, back.z + len * 0.005]
  for (const id of ids) {
    const c = s.sliceZ(out[id][2], len * 0.02, central)
    if (c !== null) out[id] = [cx, c.y, out[id][2]]
  }
}

/** Fish pectoral fins: tip at the sideways extreme, base on the body surface toward it. */
export function refineFins (out: MarkerPositions, s: ShapeProbe): void {
  const { cx, len, hw } = s
  const tip = s.extreme(v => v.x - cx, 0.03, v => v.z > out.tail_base[2] + len * 0.1)
  if (tip === null || tip.x - cx < hw * 0.4) return
  const body = s.sliceZ(tip.z, len * 0.03, v => Math.abs(v.x - cx) < hw * 0.15)
  out.l_fin_tip = [tip.x, tip.y, tip.z]
  if (body !== null) {
    const base = body.clone().lerp(tip, 0.3)
    out.l_fin_base = [base.x, Math.min(base.y, body.y), base.z + len * 0.03]
  }
}

/**
 * Multi-legged bodies: leg tips from ground clusters around the body, knees at the highest
 * point part-way along each leg, bases just outside the body center.
 */
export function refineMultiLeg (out: MarkerPositions, s: ShapeProbe, legIds: string[], bodyCenterId: string): void {
  const { b, cx, h, hw, len } = s
  const c = V(out[bodyCenterId])
  // Body height from the points above the ground near the center (fangs / mouthparts can
  // reach the ground and pull a simple slice centroid down).
  const raised = centroid(s.where(v => Math.abs(v.x - cx) < hw * 0.12 && Math.abs(v.z - c.z) < len * 0.12 && v.y > b.min[1] + h * 0.15))
  if (raised !== null && raised.y > c.y) {
    c.y = raised.y
    out[bodyCenterId] = [cx, c.y, c.z]
  }
  // Other center-line markers that ended up on the ground are lifted to the body height.
  for (const [id, p] of Object.entries(out)) {
    if (id.includes('_') || p[0] !== cx) continue
    if (p[1] < b.min[1] + h * 0.15) out[id] = [cx, c.y, p[2]]
  }
  const low = s.low(0.05).filter(v => s.isLeft(v) && v.x - cx > s.hw * 0.25)
  const clusters = angularClusters(low, c, legIds.length)
  if (clusters === null) return
  const bodyR = s.hw * 0.12
  clusters.forEach((cl, i) => {
    const id = legIds[i]
    const tip = centroid(cl)!
    out[`${id}_tip`] = [tip.x, b.min[1] + h * 0.02, tip.z]
    const dir = new Vector3(tip.x - c.x, 0, tip.z - c.z)
    const reach = dir.length()
    dir.normalize()
    const base = c.clone().addScaledVector(dir, Math.min(bodyR, reach * 0.2))
    out[`${id}_base`] = [base.x, c.y, base.z]
    const kxz = c.clone().addScaledVector(dir, reach * 0.42)
    const near = s.where(v => Math.hypot(v.x - kxz.x, v.z - kxz.z) < reach * 0.08 && s.isLeft(v))
    let maxY = -Infinity
    for (const v of near) maxY = Math.max(maxY, v.y)
    out[`${id}_knee`] = [kxz.x, Number.isFinite(maxY) ? maxY - h * 0.03 : out[`${id}_knee`][1], kxz.z]
  })
}

export function refineBlob (out: MarkerPositions, s: ShapeProbe): void {
  const { b, cx, h } = s
  const bottom = s.extreme(v => -v.y, 0.02)
  const top = s.extreme(v => v.y, 0.02)
  const cz = (b.min[2] + b.max[2]) / 2
  out.base = [cx, b.min[1] + h * 0.02, bottom?.z ?? cz]
  out.top = [cx, b.max[1] - h * 0.02, top?.z ?? cz]
  out.center = [cx, b.min[1] + h * 0.45, cz]
}
