import type { Vec3 } from '../types'
import type { MarkerPositions } from './types'
import type { Bounds } from './suggest'
import {
  type CurveSkeleton, arcLengths, commonAncestor, dist3, pathBetween, pathToRoot, pointAt, smoothPath
} from './curveSkeleton'

/**
 * Reads a curve skeleton (see curveSkeleton.ts) as a body: which tips are feet, hands, the
 * head and the tail, where the limbs join the trunk, and where the joints are along each
 * traced limb. Works in creature space: +Y up, +Z forward, +X the creature's left.
 *
 * Each reader returns the ids of the markers it placed, or null when the skeleton does not
 * look like that kind of body (the caller then keeps its simpler shape guesses).
 */

/** Optional hints from outside the model, such as where the photo shows the face. */
export interface BodyHints {
  /** Creature-space point on the face (between the eyes), if known. */
  face?: Vec3
}

interface Ctx {
  s: CurveSkeleton
  b: Bounds
  cx: number
  h: number
  w: number
  len: number
  ground: number
  /** Positions of the model's vertices (for toe and foot details). */
  pos: Float32Array
}

export interface Foot {
  tips: number[]
  /** Where the toes meet (ankle side of the foot). */
  node: number
  /** Centroid of the tip positions. */
  p: Vec3
}

function ctxOf (s: CurveSkeleton, pos: Float32Array, b: Bounds): Ctx {
  // The middle of the body is at the thickest point (the skeleton's root), not the middle of the
  // bounding box: one arm stretched out (a pose that is not symmetric) moves the box's middle.
  const mid = (b.min[0] + b.max[0]) / 2
  const rootX = s.nodes.length > 0 ? s.nodes[0].p[0] : mid
  const cx = Math.abs(rootX - mid) < (b.max[0] - b.min[0]) * 0.3 ? rootX : mid
  return {
    s, b, pos,
    cx,
    h: b.max[1] - b.min[1],
    w: b.max[0] - b.min[0],
    len: b.max[2] - b.min[2],
    ground: b.min[1]
  }
}

const P = (c: Ctx, n: number): Vec3 => c.s.nodes[n].p
const avg = (pts: Vec3[]): Vec3 => [0, 1, 2].map(k => pts.reduce((a, p) => a + p[k], 0) / pts.length) as Vec3
const lerp3 = (a: Vec3, b: Vec3, u: number): Vec3 => [0, 1, 2].map(k => a[k] + (b[k] - a[k]) * u) as Vec3

/** Reasons for each decision, for debugging (off unless `on` is set). */
export const anatomyTrace = { on: false, lines: [] as string[] }
const trace = (msg: string): void => { if (anatomyTrace.on) anatomyTrace.lines.push(msg) }

/** Index of the first point at or above height `y` (the last point when none is). */
function firstAbove (pts: Vec3[], y: number): number {
  for (let i = 0; i < pts.length; i++) if (pts[i][1] >= y) return i
  return pts.length - 1
}

/**
 * Feet: limb tips that stand on the ground, grouped (the toes or hoof halves of one foot
 * together). A tip counts when the model touches the ground right under it and the limb rises
 * from there: a tail or a belly lying on the ground runs along it instead, and a fist hanging
 * just above the ground does not touch it.
 */
export function findFeet (c: Ctx, maxH = 0.15): Foot[] {
  return feetDetail(c, maxH).feet
}

/** Toes of one broad foot: at most this far apart (share of the span) ... */
const BROAD_FOOT = 0.25
/** ... and at this height (share of the creature's) inside one leg: closer than this many of its radii. */
const SHIN = 0.1
const ONE_LEG = 0.9

function feetDetail (c: Ctx, maxH = 0.15): { feet: Foot[], raw: number } {
  const contact: number[] = []
  for (let i = 0; i < c.pos.length; i += 3) if (c.pos[i + 1] < c.ground + c.h * 0.025) contact.push(c.pos[i], c.pos[i + 2])
  const span = Math.max(c.w, c.len)
  const low = c.s.tips.filter(t => {
    const p = P(c, t)
    if (p[1] > c.ground + Math.min(c.h * maxH, Math.max(c.s.nodes[t].r * 1.6, c.h * 0.05))) return false
    const r = Math.max(c.s.nodes[t].r * 2, c.s.cell * 2, span * 0.025)
    let touches = false
    for (let i = 0; i < contact.length && !touches; i += 2) if (Math.hypot(contact[i] - p[0], contact[i + 1] - p[2]) < r) touches = true
    trace(`low tip ${t} at ${p.map(x => x.toFixed(2)).join(',')} touches ${String(touches)}`)
    return touches
  })
  const group = low.map((_, i) => i)
  const find = (i: number): number => (group[i] === i ? i : (group[i] = find(group[i])))
  const reach = span * 0.15
  /** Where a limb is a little above the ground, and how thick it is there. */
  const shin = low.map(t => pathToRoot(c.s, t).find(n => P(c, n)[1] >= c.ground + c.h * SHIN) ?? c.s.tips[0])
  for (let i = 0; i < low.length; i++) {
    for (let j = i + 1; j < low.length; j++) {
      const a = P(c, low[i]); const b = P(c, low[j])
      const apart = Math.hypot(a[0] - b[0], a[2] - b[2])
      // Two toes of a broad foot: a little higher up, both are inside one and the same leg.
      const m = P(c, shin[i]); const n = P(c, shin[j])
      const legs = Math.hypot(m[0] - n[0], m[2] - n[2]) / Math.max(c.s.nodes[shin[i]].r, c.s.nodes[shin[j]].r)
      trace(`tips ${low[i]} and ${low[j]}: ${(apart / span).toFixed(3)} of the span, legs ${legs.toFixed(2)} thicknesses apart`)
      if (apart < span * BROAD_FOOT && legs < ONE_LEG) { group[find(i)] = find(j); continue }
      if (apart > reach) continue
      const lca = commonAncestor(c.s, low[i], low[j])
      if (P(c, lca)[1] < c.ground + c.h * 0.2) group[find(i)] = find(j)
    }
  }
  const sets = new Map<number, number[]>()
  low.forEach((t, i) => sets.set(find(i), [...(sets.get(find(i)) ?? []), t]))
  const feet = [...sets.values()].map(tips => {
    let node = tips[0]
    for (const t of tips.slice(1)) node = commonAncestor(c.s, node, t)
    // Toes that meet only far up their leg (a broad foot): the leg is followed up from one of them.
    if (tips.length > 1 && P(c, node)[1] >= c.ground + c.h * 0.2) node = shin[low.indexOf(tips[0])]
    return { tips, node, p: avg(tips.map(t => P(c, t))) }
  })
  if (feet.length < 2) return { feet, raw: feet.length }
  // Above the foot itself, a leg climbs steeply; a tail, a belly or a fish's fin runs along
  // the ground or slopes away sideways.
  const slope = feet.map(f => {
    const path = smoothPath(c.s, pathToRoot(c.s, f.node))
    const y0 = Math.min(...f.tips.map(t => P(c, t)[1]))
    // Measured above the paw, which slants forward to the toes.
    const base = Math.max(path[0][1], y0 + c.h * 0.05)
    const ia = firstAbove(path, base)
    const ib = firstAbove(path, base + c.h * 0.12)
    const rise = path[ib][1] - path[ia][1]
    const run = Math.hypot(path[ib][0] - path[ia][0], path[ib][2] - path[ia][2])
    trace(`foot at ${f.p.map(x => x.toFixed(2)).join(',')} rise ${(rise / c.h).toFixed(3)}h run ${(run / c.h).toFixed(3)}h`)
    return rise > c.h * 0.02 ? run / rise : Infinity
  })
  // Legs that clearly stand up make the sloping ones (a dragon's forelegs reaching forward)
  // believable too; without them, sloping "feet" are fins or tails.
  const steep = feet.filter((_, i) => slope[i] <= 1)
  return { feet: steep.length >= 2 ? feet.filter((_, i) => slope[i] <= 2.5) : steep, raw: feet.length }
}

export interface LegCount {
  /** Feet traced on the skeleton whose leg stands up from them. */
  feet: Foot[]
  /** Legs standing on the ground. */
  legs: number
  /** Separate limb ends touching the ground, legs or not. */
  contacts: number
}

/** Number of legs standing on the ground, read from the skeleton (orientation-free). */
export function countLegs (s: CurveSkeleton, pos: Float32Array, b: Bounds): LegCount {
  const d = feetDetail(ctxOf(s, pos, b))
  trace(`legs ${d.feet.length} of ${d.raw} ground contacts`)
  return { feet: d.feet, legs: d.feet.length, contacts: d.raw }
}

/** Feet traced on the skeleton (orientation-free). */
export function countFeet (s: CurveSkeleton, pos: Float32Array, b: Bounds): Foot[] {
  return findFeet(ctxOf(s, pos, b))
}

/** Path positions from node a to node b, smoothed. */
function track (c: Ctx, a: number, b: number): Vec3[] {
  return smoothPath(c.s, pathBetween(c.s, a, b))
}

/** The first node of `path` reached when walking the tree from `tip`. */
function junction (c: Ctx, tip: number, onPath: Set<number>, anyOn: number): number {
  for (const n of pathBetween(c.s, tip, anyOn)) if (onPath.has(n)) return n
  return anyOn
}

/**
 * Joints along a limb traced from where it leaves the trunk to its tip: the bend is where the
 * limb deviates most from a straight line (or the middle when it is straight).
 */
function bendPoint (pts: Vec3[], from: number, to: number): Vec3 {
  const arc = arcLengths(pts)
  const a = pointAt(pts, from); const b = pointAt(pts, to)
  const ab = [b[0] - a[0], b[1] - a[1], b[2] - a[2]]
  const L = Math.hypot(ab[0], ab[1], ab[2])
  let best = -1; let bestD = 0
  for (let i = 0; i < pts.length; i++) {
    if (arc[i] <= from || arc[i] >= to) continue
    const ap = [pts[i][0] - a[0], pts[i][1] - a[1], pts[i][2] - a[2]]
    const t = (ap[0] * ab[0] + ap[1] * ab[1] + ap[2] * ab[2]) / Math.max(1e-12, L * L)
    const q = [a[0] + ab[0] * t - pts[i][0], a[1] + ab[1] * t - pts[i][1], a[2] + ab[2] * t - pts[i][2]]
    const d = Math.hypot(q[0], q[1], q[2])
    if (d > bestD) { bestD = d; best = i }
  }
  // A clear bend (more than 12% of the limb length) marks the joint; otherwise the middle.
  if (best >= 0 && bestD > L * 0.12) {
    const u = (arc[best] - from) / Math.max(1e-12, to - from)
    if (u > 0.25 && u < 0.75) return pts[best]
  }
  return pointAt(pts, (from + to) / 2)
}

/** Arc length along `pts` where it first leaves a ball of radius `r` around pts[0]. */
function exitAt (pts: Vec3[], r: number): number {
  const arc = arcLengths(pts)
  for (let i = 1; i < pts.length; i++) if (dist3(pts[i], pts[0]) >= r) return arc[i]
  return arc[arc.length - 1] * 0.3
}

/** Lowest model points around a foot: ankle and toe placement. */
function footShape (c: Ctx, foot: Foot): { minZ: number, maxZ: number, x: number } {
  const r = Math.max(c.w, c.len) * 0.12
  let minZ = Infinity; let maxZ = -Infinity; let sx = 0; let n = 0
  for (let i = 0; i < c.pos.length; i += 3) {
    const x = c.pos[i]; const y = c.pos[i + 1]; const z = c.pos[i + 2]
    if (y > c.ground + c.h * 0.04) continue
    if (Math.hypot(x - foot.p[0], z - foot.p[2]) > r) continue
    minZ = Math.min(minZ, z); maxZ = Math.max(maxZ, z); sx += x; n++
  }
  if (n === 0) return { minZ: foot.p[2], maxZ: foot.p[2], x: foot.p[0] }
  return { minZ, maxZ, x: sx / n }
}

/**
 * Short legs standing close together (a mushroom, a chibi character) can trace as one: the
 * feet are then the two halves of where the model touches the ground, each joined to the
 * nearest low point of the traced skeleton on its side.
 */
function stubFeet (c: Ctx): [Foot, Foot] | null {
  const half = (left: boolean): Foot | null => {
    let sx = 0; let sz = 0; let n = 0
    for (let i = 0; i < c.pos.length; i += 3) {
      if (c.pos[i + 1] > c.ground + c.h * 0.06) continue
      const dx = c.pos[i] - c.cx
      if (left ? dx < c.w * 0.03 : dx > -c.w * 0.03) continue
      sx += c.pos[i]; sz += c.pos[i + 2]; n++
    }
    if (n < 3) return null
    const p: Vec3 = [sx / n, c.ground, sz / n]
    let best = -1; let bd = Infinity
    c.s.nodes.forEach((nd, i) => {
      if (nd.p[1] > c.ground + c.h * 0.3 || (nd.p[0] > c.cx) !== left) return
      const d = dist3(nd.p, p)
      if (d < bd) { bd = d; best = i }
    })
    return best < 0 ? null : { tips: [best], node: best, p }
  }
  const l = half(true); const r = half(false)
  if (l === null || r === null || Math.abs(l.p[0] - r.p[0]) < c.w * 0.08) return null
  trace(`stub feet at ${l.p[0].toFixed(2)} and ${r.p[0].toFixed(2)}`)
  return [l, r]
}

/** One foot per side: the lowest, most centered ground contacts. */
function pickPair (c: Ctx, feet: Foot[]): [Foot, Foot] | null {
  const side = (left: boolean): Foot | null => {
    const fs = feet.filter(f => (f.p[0] > c.cx) === left)
    if (fs.length === 0) return null
    return fs.reduce((a, f) => (f.p[1] + Math.abs(f.p[2] - (c.b.min[2] + c.b.max[2]) / 2) * 0.2 < a.p[1] + Math.abs(a.p[2] - (c.b.min[2] + c.b.max[2]) / 2) * 0.2 ? f : a))
  }
  const l = side(true); const r = side(false)
  return l !== null && r !== null ? [l, r] : null
}


interface Arm { tip: number, junction: number, pts: Vec3[], len: number, frac: number }

/**
 * The traced tree is rooted at the thickest point of the model (usually the chest), so where
 * limbs meet in the tree says little about anatomy. Instead, each leg is followed from its foot
 * up toward the root, and the hips (or shoulders) are where two legs come together.
 */
interface Up { nodes: number[], pts: Vec3[] }

function upFrom (c: Ctx, n: number): Up {
  const nodes = pathToRoot(c.s, n)
  return { nodes, pts: smoothPath(c.s, nodes) }
}


/** Height where two traced legs come together: the crotch, or the chest between front legs. */
function meetLevel (c: Ctx, A: Up, B: Up): number {
  const start = Math.max(A.pts[0][1], B.pts[0][1])
  const end = Math.min(Math.max(...A.pts.map(p => p[1])), Math.max(...B.pts.map(p => p[1])))
  for (let y = start; y <= end; y += c.s.cell * 0.5) {
    const ia = firstAbove(A.pts, y); const ib = firstAbove(B.pts, y)
    const rr = c.s.nodes[A.nodes[ia]].r + c.s.nodes[B.nodes[ib]].r
    // Legs standing close together still have a gap between them; past the crotch the two
    // traced lines run inside one body and their thick balls overlap.
    if (A.nodes[ia] === B.nodes[ib] || dist3(A.pts[ia], B.pts[ib]) < rr * 0.85 + c.s.cell) return y
  }
  return end
}

/** A leg from its top (at height `y`) down to the foot. */
function legDown (up: Up, y: number): Vec3[] {
  return up.pts.slice(0, firstAbove(up.pts, y) + 1).reverse()
}

/**
 * Arms: long side branches leaving the trunk between the hips and the head. A hat brim, a cap
 * or a skirt also sticks out sideways, but it sticks out to the front and back as well (a ring
 * of tips around one spot); arms come one per side, so such rings are skipped. Of the rest,
 * the longest branch on each side is the arm.
 */
/**
 * Height of a clear neck: the highest narrowing of the trunk with a much thicker head above it
 * and a thicker body below (null when there is none, e.g. a head sunk into big shoulders). The
 * highest, so a narrow waist under a broad chest is not taken for it; big-headed (chibi)
 * characters have their neck low, so it is looked for from a little above the hips.
 */
export function headNeck (c: Ctx, trunk: number[], lowY: number, highY: number): number | null {
  const nodes = trunk.map(n => c.s.nodes[n]).filter(n => n.p[1] > lowY && n.p[1] < highY - c.h * 0.02)
  const widest = nodes.reduce((a, n) => Math.max(a, n.r), 0)
  const narrow: Array<{ y: number, r: number }> = []
  for (const n of nodes) {
    if (n.p[1] < lowY + (highY - lowY) * 0.12) continue
    let head = 0; let body = 0
    for (const o of nodes) {
      if (o.p[1] > n.p[1]) head = Math.max(head, o.r)
      else body = Math.max(body, o.r)
    }
    // A head is a real part of the body, not a thin tuft or antenna on top.
    if (head >= n.r * 1.2 && body >= n.r * 1.15 && head >= widest * 0.45) narrow.push({ y: n.p[1], r: n.r })
  }
  // The highest such narrowing; within it, its thinnest point.
  const top = narrow.reduce<number | null>((a, n) => (a === null || n.y > a ? n.y : a), null)
  const best = top === null
    ? null
    : narrow.filter(n => n.y >= top - c.h * 0.08).reduce((a, n) => (n.r < a.r ? n : a)).y
  trace(`neck ${best === null ? 'none' : best.toFixed(3)}`)
  return best
}

function findArms (c: Ctx, trunk: number[], top: number, skip: Set<number>, lowY: number, highY: number, maxFrac: number, face: Vec3 | undefined, legs: Vec3[][], neck: number | null = null): { l: Arm | null, r: Arm | null } {
  const onTrunk = new Set(trunk)
  const cands: Arm[] = []
  for (const t of c.s.tips) {
    if (skip.has(t)) continue
    const p = P(c, t)
    const j = junction(c, t, onTrunk, top)
    const pts = track(c, j, t)
    const len = arcLengths(pts)[pts.length - 1]
    // Height of the shoulder (where the branch leaves the trunk), not of the tree junction:
    // the junction can be deep inside the body.
    const sh = pointAt(pts, shoulderArc(c, pts, j))
    const frac = (sh[1] - lowY) / Math.max(1e-9, highY - lowY)
    trace(`arm? tip ${t} at ${p.map(x => x.toFixed(2)).join(',')} frac ${frac.toFixed(2)} len ${(len / c.h).toFixed(2)}h`)
    if (frac < 0.15 || frac > maxFrac) continue
    if (len < c.h * 0.1) continue
    if (Math.abs(p[0] - c.cx) < c.h * 0.08) continue
    // Below the face when the photo shows where it is.
    if (face !== undefined && P(c, j)[1] > face[1]) continue
    // Arms grow from the body; what grows from the head (ears, horns, leaves) is not an arm.
    if (neck !== null && P(c, j)[1] > neck + c.h * 0.02) continue
    // Bumps on a thigh are not arms: a hand is away from the legs.
    if (legs.some(leg => leg.some(q => dist3(q, p) < c.h * 0.06))) continue
    trace('  candidate')
    cands.push({ tip: t, junction: j, pts, len, frac })
  }
  // A hat brim, a mushroom cap or a skirt traces as a ring of branches at one height,
  // pointing every way; arms never point both forward and backward at the same height.
  const ringy = (a: Arm): boolean => {
    const y = P(c, a.tip)[1]
    const group = cands.filter(o => Math.abs(P(c, o.tip)[1] - y) < c.h * 0.15)
    if (group.length < 4) return false
    const dir = (o: Arm): Vec3 => { const t = P(c, o.tip); const j = P(c, o.junction); return [t[0] - j[0], 0, t[2] - j[2]] }
    const fwd = group.some(o => { const d = dir(o); return d[2] > Math.abs(d[0]) })
    const back = group.some(o => { const d = dir(o); return -d[2] > Math.abs(d[0]) })
    return fwd && back
  }
  const arms = cands.filter(a => !ringy(a))
  trace(`arms kept: ${arms.map(a => a.tip).join(' ')}`)
  const best = (left: boolean): Arm | null => {
    const side = arms.filter(a => (P(c, a.tip)[0] > c.cx) === left)
    return side.length === 0 ? null : side.reduce((a, b) => (b.len > a.len ? b : a))
  }
  return { l: best(true), r: best(false) }
}

/** Highest skeleton node near the center line (top of the head, or of a hat). */
function topNode (c: Ctx, near = 0.2): number {
  let best = 0; let by = -Infinity
  c.s.nodes.forEach((n, i) => { if (Math.abs(n.p[0] - c.cx) < c.w * near && n.p[1] > by) { by = n.p[1]; best = i } })
  return best
}

/** Places hip, knee, ankle and toe along a leg traced from its top down to the foot. */
function placeLeg (c: Ctx, out: MarkerPositions, side: 'l' | 'r', pts: Vec3[], foot: Foot): void {
  const arc = arcLengths(pts)
  const total = arc[arc.length - 1]
  const hip = pts[0]
  const legH = hip[1] - c.ground
  // Ankle: where the leg comes down to a little above the ground.
  const ankleY = c.ground + Math.max(c.h * 0.03, legH * 0.12)
  let ankleArc = total * 0.9
  for (let i = 1; i < pts.length; i++) if (pts[i][1] <= ankleY) { ankleArc = arc[i]; break }
  ankleArc = Math.max(ankleArc, total * 0.6)
  const ankle = pointAt(pts, ankleArc)
  const fs = footShape(c, foot)
  const flen = fs.maxZ - fs.minZ
  out[`${side}_hip`] = hip
  out[`${side}_knee`] = bendPoint(pts, 0, ankleArc)
  out[`${side}_ankle`] = [ankle[0], ankleY, Math.min(ankle[2], fs.minZ + flen * 0.45)]
  out[`${side}_toe`] = [fs.x, c.ground + c.h * 0.015, fs.maxZ - flen * 0.12]
}

/**
 * Arc length along a traced arm (trunk end first) where it leaves the body: where it is
 * further out to the side than the trunk is thick at that height.
 */
function shoulderArc (c: Ctx, pts: Vec3[], junction: number): number {
  const arc = arcLengths(pts)
  const total = arc[arc.length - 1]
  const r = c.s.nodes[junction].r
  for (let i = 0; i < pts.length; i++) {
    if (arc[i] > total * 0.35) break
    if (Math.abs(pts[i][0] - c.cx) >= r * 0.9) return arc[i]
  }
  return Math.min(exitAt(pts, r * 0.95), total * 0.35)
}

/** Shoulder, elbow and wrist (or hand) along a traced arm (trunk end first). */
function placeArm (c: Ctx, out: MarkerPositions, side: 'l' | 'r', arm: Arm, handName: string, handAt: number): void {
  const pts = arm.pts
  const total = arcLengths(pts)[pts.length - 1]
  let shAt = shoulderArc(c, pts, arm.junction)
  const wrAt = shAt + (total - shAt) * handAt
  // A hanging arm traced from inside the chest runs out sideways first, over the top of the
  // shoulder, then turns down. A short sideways run before a long drop is the shoulder, not
  // an upper arm (an arm bent at a right angle has two halves of about the same length).
  const sh = pointAt(pts, shAt); const wr = pointAt(pts, wrAt)
  const arc = arcLengths(pts)
  let corner = -1
  for (let i = 0; i < pts.length && arc[i] < wrAt; i++) {
    if (arc[i] <= shAt) continue
    const out1 = Math.abs(pts[i][0] - sh[0]); const drop1 = sh[1] - pts[i][1]
    const drop2 = pts[i][1] - wr[1]; const side2 = Math.hypot(wr[0] - pts[i][0], wr[2] - pts[i][2])
    if (drop1 < out1 * 0.5 && drop2 > side2 * 1.2 && (arc[i] - shAt) < (wrAt - arc[i]) * 0.6) corner = i
  }
  if (corner >= 0 && arc[corner] - shAt > c.s.cell * 2) shAt = arc[corner]
  out[`${side}_shoulder`] = pointAt(pts, shAt)
  out[`${side}_elbow`] = bendPoint(pts, shAt, wrAt)
  out[`${side}_${handName}`] = pointAt(pts, wrAt)
}

/** Narrowest part of the trunk between two heights (the neck), as a height. */
function neckHeight (c: Ctx, trunk: number[], y0: number, y1: number): number {
  let best = (y0 + y1) / 2; let br = Infinity
  for (const n of trunk) {
    const nd = c.s.nodes[n]
    if (nd.p[1] < y0 || nd.p[1] > y1) continue
    if (nd.r < br * 0.97) { br = nd.r; best = nd.p[1] }
  }
  return best
}

interface Hips { feet: [Foot, Foot], up: [Up, Up], y: number, pelvis: Vec3, legs: [Vec3[], Vec3[]], top: [number, number] }

/** The two legs of an upright body and where they meet. */
function twoLegs (c: Ctx): Hips | null {
  const pair = pickPair(c, findFeet(c)) ?? stubFeet(c)
  if (pair === null) return null
  const up: [Up, Up] = [upFrom(c, pair[0].node), upFrom(c, pair[1].node)]
  // Stubby legs pressed together can merge in the trace right away; keep them a short leg.
  const y = Math.max(meetLevel(c, up[0], up[1]), Math.max(up[0].pts[0][1], up[1].pts[0][1]) + c.h * 0.05)
  const legs: [Vec3[], Vec3[]] = [legDown(up[0], y), legDown(up[1], y)]
  const pelvis: Vec3 = [c.cx, y, (legs[0][0][2] + legs[1][0][2]) / 2]
  const top: [number, number] = [up[0].nodes[firstAbove(up[0].pts, y)], up[1].nodes[firstAbove(up[1].pts, y)]]
  return { feet: pair, up, y, pelvis, legs, top }
}

// ------------------------------------------------------------------------- body readers

/** People and other upright two-legged characters with arms. */
export function readHumanoid (s: CurveSkeleton, pos: Float32Array, b: Bounds, out: MarkerPositions, hints: BodyHints = {}): Set<string> | null {
  const c = ctxOf(s, pos, b)
  const hips = twoLegs(c)
  if (hips === null) return null
  const top = topNode(c)
  const trunk = pathBetween(s, hips.top[0], top)
  if (trunk.length < 3) return null
  const tpts = [hips.pelvis, ...smoothPath(s, trunk)]
  const topY = b.max[1]
  const placed = new Set<string>()
  const feetTips = new Set([...hips.feet[0].tips, ...hips.feet[1].tips])
  const neck = headNeck(c, trunk, hips.y, topY)
  const arms = findArms(c, trunk, top, feetTips, hips.y, topY, 0.86, hints.face, hips.legs, neck)
  const found = [arms.l, arms.r].filter((a): a is Arm => a !== null)
  // Without traced arms, the widest part up top may be a hat or cap rather than arms.
  const below = hints.face !== undefined ? Math.min(hints.face[1], topY) : found.length > 0 ? topY : capBottom(c)
  // Shoulders from the arms when found. Otherwise from the neck (the narrowest part of the
  // trunk), not from the height of the model: a big hat or cap would put them in the hat.
  let shoulderY: number
  let neckY: number
  if (found.length > 0) {
    shoulderY = Math.max(...found.map(a => pointAt(a.pts, shoulderArc(c, a.pts, a.junction))[1]))
    neckY = neck !== null && neck > shoulderY ? neck : neckHeight(c, trunk, shoulderY + (below - shoulderY) * 0.05, shoulderY + (below - shoulderY) * 0.45)
  } else {
    neckY = neck ?? neckHeight(c, trunk, hips.y + (below - hips.y) * 0.45, hips.y + (below - hips.y) * 0.85)
    shoulderY = hips.y + (neckY - hips.y) * 0.85
  }
  const at = (y: number): Vec3 => tpts[firstAbove(tpts, y)]
  out.pelvis = [c.cx, hips.y, hips.pelvis[2]]
  out.chest = at(hips.y + (shoulderY - hips.y) * 0.72)
  out.neck = at(neckY)
  out.head = at(neckY + (topY - neckY) * 0.4)
  out.head_top = [c.cx, b.max[1] - c.h * 0.005, P(c, top)[2]]
  for (const id of ['pelvis', 'chest', 'neck', 'head', 'head_top']) placed.add(id)
  for (const [i, side] of [[0, 'l'], [1, 'r']] as const) {
    placeLeg(c, out, side, hips.legs[i], hips.feet[i])
    for (const j of ['hip', 'knee', 'ankle', 'toe']) placed.add(`${side}_${j}`)
  }
  for (const [side, arm] of [['l', arms.l], ['r', arms.r]] as const) {
    if (arm === null) continue
    placeArm(c, out, side, arm, 'wrist', 0.72)
    for (const j of ['shoulder', 'elbow', 'wrist']) placed.add(`${side}_${j}`)
  }
  if (found.length === 0) hangArms(c, out, at(shoulderY), hips.y)
  return placed
}

/**
 * Bottom of a big hat or mushroom cap: a top part much wider than the body under it (the
 * model's top when there is none).
 */
function capBottom (c: Ctx): number {
  const bins = 24
  const lo = new Array<number>(bins).fill(Infinity); const hi = new Array<number>(bins).fill(-Infinity)
  for (let i = 0; i < c.pos.length; i += 3) {
    const k = Math.min(bins - 1, Math.floor((c.pos[i + 1] - c.ground) / c.h * bins))
    lo[k] = Math.min(lo[k], c.pos[i]); hi[k] = Math.max(hi[k], c.pos[i])
  }
  const width = lo.map((l, k) => (hi[k] > l ? hi[k] - l : 0))
  let top = bins / 2
  for (let k = bins / 2; k < bins; k++) if (width[k] > width[top]) top = k
  const lower = width.slice(0, bins / 2).filter(w => w > 0).sort((a, b) => a - b)
  const median = lower[Math.floor(lower.length / 2)] ?? width[top]
  if (width[top] < median * 1.4) return c.b.max[1]
  let k = top
  while (k > bins / 2 && width[k - 1] > width[top] * 0.75) k--
  trace(`cap from ${(c.ground + k / bins * c.h).toFixed(2)}`)
  return c.ground + k / bins * c.h
}

/**
 * No arms traced (arms held tight against the body, or too stubby to trace): arms hanging at
 * the sides of the torso, from the shoulders down to the hips. Left unmarked, so the usual
 * snapping still moves them into the model.
 */
function hangArms (c: Ctx, out: MarkerPositions, chest: Vec3, hipY: number): void {
  // Half the torso's width at shoulder height, from the vertices near the trunk.
  let half = 0
  for (let i = 0; i < c.pos.length; i += 3) {
    if (Math.abs(c.pos[i + 1] - chest[1]) > c.h * 0.03 || Math.abs(c.pos[i + 2] - chest[2]) > c.h * 0.15) continue
    half = Math.max(half, Math.abs(c.pos[i] - c.cx))
  }
  half = Math.min(half > 0 ? half : c.w * 0.25, c.w * 0.45)
  for (const [side, sx] of [['l', 1], ['r', -1]] as const) {
    const x = (k: number): number => c.cx + sx * half * k
    out[`${side}_shoulder`] = [x(0.8), chest[1], chest[2]]
    out[`${side}_elbow`] = [x(0.95), (chest[1] + hipY) / 2 + (chest[1] - hipY) * 0.1, chest[2]]
    out[`${side}_wrist`] = [x(1.0), hipY + (chest[1] - hipY) * 0.1, chest[2]]
  }
}

/** Two-legged creatures with a tail (dinosaurs, kaiju, lizard-people). */
export function readBiped (s: CurveSkeleton, pos: Float32Array, b: Bounds, out: MarkerPositions, hints: BodyHints = {}): Set<string> | null {
  const c = ctxOf(s, pos, b)
  const hips = twoLegs(c)
  if (hips === null) return null
  const feetTips = new Set([...hips.feet[0].tips, ...hips.feet[1].tips])
  const pp = hips.pelvis
  const others = s.tips.filter(t => !feetTips.has(t))
  if (others.length === 0) return null
  // Head: the tip furthest forward and up (or nearest the face in the photo).
  const score = (t: number): number => { const p = P(c, t); return (p[2] - pp[2]) + (p[1] - pp[1]) * 0.7 - Math.abs(p[0] - c.cx) * 1.5 }
  const headTip = hints.face !== undefined
    ? others.reduce((a, t) => (dist3(P(c, t), hints.face!) < dist3(P(c, a), hints.face!) ? t : a))
    : others.reduce((a, t) => (score(t) > score(a) ? t : a))
  const hp = P(c, headTip)
  const trunk = pathBetween(s, hips.top[0], headTip)
  const placed = new Set<string>()
  const arms = findArms(c, trunk, headTip, feetTips, hips.y, hp[1], 0.85, hints.face, hips.legs)
  const found = [arms.l, arms.r].filter((a): a is Arm => a !== null)
  const tpts = [pp, ...smoothPath(s, trunk)]
  const total = arcLengths(tpts)[tpts.length - 1]
  const shoulderArc = found.length > 0
    ? Math.max(...found.map(a => { const sh = P(c, a.junction); return arcLengths(tpts)[tpts.reduce((bi, q, i) => (dist3(q, sh) < dist3(tpts[bi], sh) ? i : bi), 0)] }))
    : total * 0.5
  const neckArc = shoulderArc + (total - shoulderArc) * 0.3
  out.pelvis = [c.cx, pp[1], pp[2]]
  out.chest = pointAt(tpts, shoulderArc * 0.8)
  out.neck = pointAt(tpts, neckArc)
  out.head = pointAt(tpts, neckArc + (total - neckArc) * 0.6)
  out.snout = hp
  for (const id of ['pelvis', 'chest', 'neck', 'head', 'snout']) placed.add(id)
  for (const [i, side] of [[0, 'l'], [1, 'r']] as const) {
    placeLeg(c, out, side, hips.legs[i], hips.feet[i])
    for (const j of ['hip', 'knee', 'ankle', 'toe']) placed.add(`${side}_${j}`)
  }
  for (const [side, arm] of [['l', arms.l], ['r', arms.r]] as const) {
    if (arm === null) continue
    placeArm(c, out, side, arm, 'hand', 0.8)
    for (const j of ['shoulder', 'elbow', 'hand']) placed.add(`${side}_${j}`)
  }
  const tail = tailPath(c, others.filter(t => t !== headTip), pp, hips.top[0])
  if (tail !== null) {
    out.tail_base = tail[0]
    out.tail_tip = tail[tail.length - 1]
    placed.add('tail_base'); placed.add('tail_tip')
  }
  return placed
}

/** The traced tail, from where it leaves the body (behind `rear`) to its tip, if there is one. */
function tailPath (c: Ctx, tips: number[], rear: Vec3, rearNode: number): Vec3[] | null {
  const back = tips.filter(t => P(c, t)[2] < rear[2] - c.len * 0.1 && Math.abs(P(c, t)[0] - c.cx) < c.w * 0.25)
  if (back.length === 0) return null
  const t = back.reduce((a, b) => (P(c, b)[2] < P(c, a)[2] ? b : a))
  const pts = smoothPath(c.s, pathBetween(c.s, rearNode, t))
  const leave = rear[2] - Math.min(c.s.nodes[rearNode].r * 0.8, (rear[2] - P(c, t)[2]) * 0.3)
  const i = pts.findIndex(p => p[2] < leave)
  return i >= 0 ? pts.slice(i) : null
}

/** Four-legged animals (and the body and legs of dragons). */
export function readQuadruped (s: CurveSkeleton, pos: Float32Array, b: Bounds, out: MarkerPositions, hints: BodyHints = {}): Set<string> | null {
  const c = ctxOf(s, pos, b)
  const feet = findFeet(c)
  // Per side, the foot furthest forward and the one furthest back.
  const pick = (left: boolean): [Foot, Foot] | null => {
    const fs = feet.filter(f => (f.p[0] > c.cx) === left)
    if (fs.length < 2) return null
    const front = fs.reduce((a, f) => (f.p[2] > a.p[2] ? f : a))
    const rear = fs.reduce((a, f) => (f.p[2] < a.p[2] ? f : a))
    return front.p[2] - rear.p[2] > c.len * 0.15 ? [front, rear] : null
  }
  let L = pick(true); let R = pick(false)
  // A raised paw: the leg found from the tip hanging where the other side's foot is.
  if (L === null && R !== null) L = mirrorFeet(c, R, feet, true)
  if (R === null && L !== null) R = mirrorFeet(c, L, feet, false)
  if (L === null || R === null) return null
  const [fl, rl] = L; const [fr, rr] = R
  const ups = { fl: upFrom(c, fl.node), fr: upFrom(c, fr.node), rl: upFrom(c, rl.node), rr: upFrom(c, rr.node) }
  const yF = meetLevel(c, ups.fl, ups.fr)
  const yR = meetLevel(c, ups.rl, ups.rr)
  const legs = { fl: legDown(ups.fl, yF), fr: legDown(ups.fr, yF), rl: legDown(ups.rl, yR), rr: legDown(ups.rr, yR) }
  const fp: Vec3 = [c.cx, yF, (legs.fl[0][2] + legs.fr[0][2]) / 2]
  const rp: Vec3 = [c.cx, yR, (legs.rl[0][2] + legs.rr[0][2]) / 2]
  if (fp[2] - rp[2] < c.len * 0.1) return null
  const frontNode = ups.fl.nodes[firstAbove(ups.fl.pts, yF)]
  const rearNode = ups.rl.nodes[firstAbove(ups.rl.pts, yR)]
  const placed = new Set<string>()
  const feetTips = new Set([...fl.tips, ...fr.tips, ...rl.tips, ...rr.tips])
  const others = s.tips.filter(t => !feetTips.has(t))

  // Head: the tip furthest in front of the shoulders (among nearly as far forward ones, the
  // lowest: the snout rather than a horn), or the one nearest the face in the photo.
  let headTip: number | null = null
  if (hints.face !== undefined && others.length > 0) {
    headTip = others.reduce((a, t) => (dist3(P(c, t), hints.face!) < dist3(P(c, a), hints.face!) ? t : a))
  } else {
    const ahead = others.filter(t => P(c, t)[2] > fp[2] + c.len * 0.03 && P(c, t)[1] > c.ground + c.h * 0.08)
    if (ahead.length > 0) {
      const far = Math.max(...ahead.map(t => P(c, t)[2]))
      headTip = ahead.filter(t => P(c, t)[2] > far - c.len * 0.06).reduce((a, t) => (P(c, t)[1] < P(c, a)[1] ? t : a))
    }
  }
  if (headTip !== null) {
    const hpth = smoothPath(s, pathBetween(s, headTip, frontNode))
    const end = hpth.findIndex(p => p[2] <= fp[2])
    const neck = end > 0 ? hpth.slice(0, end + 1) : hpth
    const nl = arcLengths(neck)[neck.length - 1]
    out.snout = P(c, headTip)
    out.head = pointAt(neck, nl * 0.28)
    out.neck = pointAt(neck, nl * 0.85)
    placed.add('snout'); placed.add('head'); placed.add('neck')
  }
  out.pelvis = rp
  out.spine = lerp3(rp, fp, 0.5)
  placed.add('pelvis'); placed.add('spine')

  const tail = tailPath(c, others.filter(t => t !== headTip), rp, rearNode)
  if (tail !== null) {
    out.tail_base = tail[0]
    out.tail_tip = tail[tail.length - 1]
    placed.add('tail_base'); placed.add('tail_tip')
  }

  const chain: Array<[keyof typeof legs, Foot, string, string]> = [
    ['fl', fl, 'shoulder', 'elbow'], ['fr', fr, 'shoulder', 'elbow'], ['rl', rl, 'hip', 'knee'], ['rr', rr, 'hip', 'knee']
  ]
  for (const [id, foot, upper, mid] of chain) {
    const pts = legs[id]
    const footP = avg(foot.tips.map(t => P(c, t)))
    // Sprawling legs (a tortoise, a lizard) trace in toward the middle of the body; the joint
    // stays out at the side, over its foot rather than under the spine.
    const minOut = Math.abs(footP[0] - c.cx) * 0.55
    const top: Vec3 = Math.abs(pts[0][0] - c.cx) < minOut ? [c.cx + Math.sign(footP[0] - c.cx) * minOut, pts[0][1], pts[0][2]] : pts[0]
    out[`${id}_${upper}`] = top
    const chainPts = [top, ...pts.slice(1), footP]
    out[`${id}_${mid}`] = bendPoint(chainPts, 0, arcLengths(chainPts)[chainPts.length - 1])
    out[`${id}_foot`] = [footP[0], Math.max(footP[1], c.ground + c.h * 0.03), footP[2]]
    for (const j of [upper, mid, 'foot']) placed.add(`${id}_${j}`)
  }
  return placed
}

/** A paw held up: the tip hanging where the other side's foot is (mirrored). */
function mirrorFeet (c: Ctx, other: [Foot, Foot], feet: Foot[], left: boolean): [Foot, Foot] | null {
  const mine = feet.filter(f => (f.p[0] > c.cx) === left)
  const near = (target: Vec3): Foot | null => {
    const want: Vec3 = [2 * c.cx - target[0], target[1], target[2]]
    const ground = mine.find(f => Math.hypot(f.p[0] - want[0], f.p[2] - want[2]) < c.len * 0.2)
    if (ground !== undefined) return ground
    let best = -1; let bd = Infinity
    for (const t of c.s.tips) {
      const p = P(c, t)
      if ((p[0] > c.cx) !== left || p[1] > c.ground + c.h * 0.5) continue
      const d = Math.hypot(p[0] - want[0], p[2] - want[2]) + (p[1] - c.ground) * 0.3
      if (d < bd) { bd = d; best = t }
    }
    return best >= 0 && bd < c.len * 0.35 ? { tips: [best], node: best, p: P(c, best) } : null
  }
  const f = near(other[0].p); const r = near(other[1].p)
  return f !== null && r !== null ? [f, r] : null
}

export { lerp3 }
