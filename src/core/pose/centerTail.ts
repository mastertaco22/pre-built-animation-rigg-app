import { BufferAttribute, BufferGeometry, Mesh, Vector3 } from 'three'
import { MeshBVH } from 'three-mesh-bvh'
import { weldMeshes } from '../util/weld'

/**
 * Swings a tail that curls to one side into the middle plane, so that cloning one half of the body
 * neither doubles the tail nor cuts it off. A tail is found by its shape alone: the one large part at
 * the back that has no counterpart on the other side and joins the body near its middle.
 */

/** A point is one-sided when its mirror image is this far off the surface (share of the size). */
const ALONE = 0.045
/** Share of the surface a one-sided part needs to count as a tail. */
const MIN_AREA = 0.012
/** The rest of the one-sided surface on the other half may be at most this share of it (else it is a pair in different poses). */
const PARTNER = 0.45
/** Width of the bands the tail is followed in (share of the size). */
const BAND = 0.03
/** Where the bands get this much wider than the tail, the body begins. */
const WIDENS = 1.7
/** The tail must join the body this close to the middle (share of the model's width). */
const ROOT_OFF = 0.3

/** A tip this close to the middle (share of the size) is in the middle; and how wide a tail's bands may be. */
const SLIGHT = 0.006
/** A part whose mirrored tip is this close to another part's surface (share of the size) has a twin. */
const TWIN = 0.03
const THIN = 0.07
/** ... and how much farther from the body's middle than the feet its tip must be, when it touches the ground. */
const LONGER = 1.3
/** How much a band of the tail may be sheared (sideways per height or depth). */
const MAX_LEAN = 1.5
/** Swinging the wrong part (a horn) makes the rest near the cut fit clearly worse: more than this, and it is left. */
const WORSE_NEAR = 0.02

export interface Centered { meshes: Mesh[], moved: boolean }

/** A change to a part found by its tip alone must make the clone at least this much cleaner. */
const GAIN = 0.003
/** How far a part must stick out to be tried (share of the size), how many are tried, and how often. */
const STICKS_OUT = 0.08
const TRIED = 5
const ROUNDS = 3

/**
 * The model faces +Z with its middle at x = 0. `judge` tells how badly a model would clone (0: cleanly):
 * every part that sticks out at the back is tried, and only what makes the clone cleaner is kept, so
 * it does not matter what the creature looks like. `upright`: on two legs, where ears and arms stick out
 * behind the middle too, only the surest tail is tried.
 */
export function centerTail (meshes: Mesh[], judge: (meshes: Mesh[]) => { cost: number, apart: number }, upright = false): Centered {
  let now = meshes; let moved = false; let { cost: least, apart } = judge(meshes)
  for (let round = 0; round < ROUNDS; round++) {
    let better: Mesh[] | null = null
    const { first, tips, swing } = findTails(now)
    const attempt = (tip: number | null, gain: number): boolean => {
      const next = swing(tip)
      if (next === null) return false
      const f = judge(next)
      if (f.cost > least - gain || f.apart > apart + WORSE_NEAR) return false
      least = Math.min(least, f.cost); apart = Math.min(apart, f.apart); better = next
      return true
    }
    // The one-sided part or, without one, the rearmost point is a tail for sure: it only must do no harm.
    const sure = round === 0 && attempt(first, -0.002)
    if (!sure && !upright) for (const tip of tips.slice(0, TRIED)) if (attempt(tip, Math.min(GAIN, 0.15 * least))) break
    if (better === null) break
    now = better; moved = true
  }
  return { meshes: now, moved }
}

interface Tails {
  /** The surest tail: null for the one-sided part, otherwise the point at its tip. */
  first: number | null
  /** Tips of all the parts that stick out at the back, the longest first. */
  tips: number[]
  /** The model with that tail swung into the middle, or null when it is no tail. */
  swing: (tip: number | null) => Mesh[] | null
}

function findTails (meshes: Mesh[]): Tails {
  const w = weldMeshes(meshes.map(m => ({ positions: m.geometry.getAttribute('position').array as ArrayLike<number>, index: m.geometry.index !== null ? m.geometry.index.array as ArrayLike<number> : null })))
  const V = w.vertexCount; const tri = w.triangles; const P = w.positions
  const lo = [Infinity, Infinity, Infinity]; const hi = [-Infinity, -Infinity, -Infinity]
  for (let i = 0; i < V * 3; i++) { const k = i % 3; lo[k] = Math.min(lo[k], P[i]); hi[k] = Math.max(hi[k], P[i]) }
  const size = Math.hypot(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]) || 1

  // Points without a counterpart, and how much surface belongs to each point.
  const g = new BufferGeometry()
  g.setAttribute('position', new BufferAttribute(P.slice(0, V * 3), 3)); g.setIndex(new BufferAttribute(tri.slice(), 1))
  const bvh = new MeshBVH(g)
  const p = new Vector3(); const hit = { point: new Vector3(), distance: 0, faceIndex: 0 }
  const alone = new Uint8Array(V)
  for (let i = 0; i < V; i++) {
    p.set(-P[i * 3], P[i * 3 + 1], P[i * 3 + 2])
    if (bvh.closestPointToPoint(p, hit, 0, ALONE * size) === null) alone[i] = 1
  }
  const area = new Float32Array(V); let whole = 0
  const near: number[][] = Array.from({ length: V }, () => [])
  const a = new Vector3(); const b = new Vector3(); const c = new Vector3()
  for (let t = 0; t < tri.length; t += 3) {
    a.fromArray(P, tri[t] * 3); b.fromArray(P, tri[t + 1] * 3).sub(a); c.fromArray(P, tri[t + 2] * 3).sub(a)
    const s = b.cross(c).length() / 2
    whole += s
    for (let k = 0; k < 3; k++) { const v = tri[t + k]; area[v] += s / 3; near[v].push(tri[t + (k + 1) % 3], tri[t + (k + 2) % 3]) }
  }
  // The largest one-sided part.
  const part = new Int32Array(V).fill(-1)
  const parts: Array<{ points: number[], area: number, x: number }> = []
  for (let i = 0; i < V; i++) {
    if (alone[i] === 0 || part[i] >= 0) continue
    const points = [i]; part[i] = parts.length; let s = 0; let x = 0
    for (let k = 0; k < points.length; k++) {
      const v = points[k]; s += area[v]; x += area[v] * P[v * 3]
      for (const o of near[v]) if (alone[o] === 1 && part[o] < 0) { part[o] = parts.length; points.push(o) }
    }
    parts.push({ points, area: s, x: x / Math.max(s, 1e-12) })
  }
  const back = (q: { points: number[] }): number => q.points.reduce((s, v) => s + P[v * 3 + 2], 0) / q.points.length
  const middleZ = (lo[2] + hi[2]) / 2
  const oneSided = ((): typeof parts[number] | undefined => {
  let tail = parts.filter(q => q.area >= MIN_AREA * whole && back(q) < middleZ).sort((q, r) => r.area - q.area)[0] as typeof parts[number] | undefined
  if (tail !== undefined) {
    const { x, area: own } = tail
    const other = parts.filter(q => q !== tail && q.x * x < 0 && back(q) < middleZ).reduce((s, q) => s + q.area, 0)
    if (other > PARTNER * own) tail = undefined
  }
  return tail
  })()

  /** Distances along the surface. */
  const walk = (from: number[]): Float64Array => {
    const d = new Float64Array(V).fill(Infinity)
    const heap: Array<[number, number]> = []
    const push = (e: [number, number]): void => {
      let i = heap.push(e) - 1
      while (i > 0) { const up = (i - 1) >> 1; if (heap[up][0] <= heap[i][0]) break; [heap[up], heap[i]] = [heap[i], heap[up]]; i = up }
    }
    const pop = (): [number, number] => {
      const top = heap[0]; const last = heap.pop()!
      if (heap.length > 0) {
        heap[0] = last
        for (let i = 0; ;) {
          let m = i
          for (const k of [2 * i + 1, 2 * i + 2]) if (k < heap.length && heap[k][0] < heap[m][0]) m = k
          if (m === i) break
          [heap[m], heap[i]] = [heap[i], heap[m]]; i = m
        }
      }
      return top
    }
    for (const v of from) { d[v] = 0; push([0, v]) }
    while (heap.length > 0) {
      const [at, v] = pop()
      if (at > d[v]) continue
      for (const o of near[v]) {
        const l = at + Math.hypot(P[v * 3] - P[o * 3], P[v * 3 + 1] - P[o * 3 + 1], P[v * 3 + 2] - P[o * 3 + 2])
        if (l < d[o]) { d[o] = l; push([l, o]) }
      }
    }
    return d
  }
  const step = BAND * size
  interface Band { points: number[], x: number, y: number, z: number, r: number }
  /** Bands around the surface, one after the other from a tip: middle and width of each. */
  const bandsFrom = (along: Float64Array, length: number): Band[] | null => {
    const bands: Band[] = []
    for (let i = 0; i * step < length; i++) bands.push({ points: [], x: 0, y: 0, z: 0, r: 0 })
    for (let v = 0; v < V; v++) { const k = Math.floor(along[v] / step); if (k < bands.length) bands[k].points.push(v) }
    for (const q of bands) {
      if (q.points.length === 0) return null
      let s = 0
      for (const v of q.points) { const m = area[v] + 1e-12; s += m; q.x += m * P[v * 3]; q.y += m * P[v * 3 + 1]; q.z += m * P[v * 3 + 2] }
      q.x /= s; q.y /= s; q.z /= s
      for (const v of q.points) q.r += (area[v] + 1e-12) / s * Math.hypot(P[v * 3] - q.x, P[v * 3 + 1] - q.y, P[v * 3 + 2] - q.z)
    }
    return bands
  }

  // Everything that sticks out: peaks of the distance from the body's middle, joined from the far end inward.
  let rear = 0; for (let v = 1; v < V; v++) if (P[v * 3 + 2] < P[rear * 3 + 2]) rear = v
  const center = [0, 0, 0]
  for (let v = 0; v < V; v++) for (let k = 0; k < 3; k++) center[k] += P[v * 3 + k] * area[v] / whole
  const off = (v: number): number => Math.hypot(P[v * 3] - center[0], P[v * 3 + 1] - center[1], P[v * 3 + 2] - center[2])
  let heart = 0; for (let v = 1; v < V; v++) if (off(v) < off(heart)) heart = v
  const out = walk([heart])
  const order = Array.from({ length: V }, (_, v) => v).filter(v => out[v] < Infinity).sort((q, r) => out[r] - out[q])
  const peak = new Int32Array(V).fill(-1)
  const top = (v: number): number => { while (peak[v] !== v) { peak[v] = peak[peak[v]]; v = peak[v] } return v }
  const tips: number[] = []
  for (const v of order) {
    peak[v] = v
    for (const o of near[v]) {
      if (peak[o] < 0) continue
      const q = top(o); const r = top(v)
      if (q === r) continue
      const [high, low] = out[q] >= out[r] ? [q, r] : [r, q]
      if (out[low] - out[v] > STICKS_OUT * size) tips.push(low)
      peak[low] = high
    }
  }
  if (order.length > 0) tips.push(order[0])
  const low = (v: number): boolean => P[v * 3 + 1] < lo[1] + 0.08 * (hi[1] - lo[1])
  const feet = tips.filter(low).map(v => out[v]).sort((q, r) => q - r)
  const leg = feet.length > 0 ? feet[feet.length >> 1] : Infinity
  const asTail = tips.filter(v => P[v * 3 + 2] < middleZ).sort((q, r) => out[r] - out[q])

  return { first: oneSided !== undefined ? null : rear, tips: asTail, swing: tip => swingTail(tip) }

  function swingTail (from: number | null): Mesh[] | null {
  let tail = from === null ? oneSided : undefined
  let along: Float64Array; let bands: Band[] | null
  if (tail !== undefined) {
    // Its tip: the point farthest along the surface from where the part joins the body.
    const joins = tail.points.filter(v => near[v].some(o => alone[o] === 0))
    if (joins.length < 3) return null // a loose piece
    const fromBody = walk(joins)
    along = walk([tail.points.reduce((m, v) => fromBody[v] > fromBody[m] ? v : m)])
    bands = bandsFrom(along, Math.max(...tail.points.map(v => along[v])) + 0.35 * size)
    if (bands === null) return null
  } else {
    // A small tail, or one only a little to one side (it mirrors onto itself, more or less): known by its tip.
    const tip = from!
    if (Math.abs(P[tip * 3]) < SLIGHT * size) return null
    along = walk([tip])
    // One of a pair (feet, wing tips) finds its twin on the other side, far away along the surface.
    p.set(-P[tip * 3], P[tip * 3 + 1], P[tip * 3 + 2])
    bvh.closestPointToPoint(p, hit)
    const twin = [0, 1, 2].map(k => g.index!.getX(hit.faceIndex * 3 + k)).reduce((m, v) => along[v] < along[m] ? v : m)
    if (hit.distance < TWIN * size && along[twin] > 2.5 * Math.abs(P[tip * 3]) + step) return null
    // A foot stepping back has its twin elsewhere; a tail that hangs to the ground is longer than the legs.
    if (low(tip) && !(out[tip] > LONGER * leg)) return null
    bands = bandsFrom(along, 0.6 * size)
    if (bands === null) return null
    // It is thin, and gets thicker only slowly.
    let n = 1
    while (n < bands.length && bands[n].r < THIN * size && bands[n].r < Math.max(1.5 * step, 1.5 * bands[n - 1].r)) n++
    if (n < 3 || n === bands.length) return null
    tail = { points: bands.slice(0, n).flatMap(q => q.points), area: 0, x: P[tip * 3] }
  }
  const inside = new Set(tail.points)
  // The band where the tail meets the body: past the one-sided part, until the bands widen or reach the middle.
  const own = bands.findIndex(q => q.points.filter(v => inside.has(v)).length < 0.5 * q.points.length)
  let root = own < 0 ? bands.length - 1 : Math.max(1, own)
  const usual = bands.slice(0, root).map(q => q.r).sort((q, r) => q - r)[Math.floor(root * 0.6)]
  const sideOf = Math.sign(tail.x)
  const front = middleZ + 0.1 * (hi[2] - lo[2])
  for (;;) {
    if (bands[root].x * sideOf <= 0.004 * size) break
    // A fin or tuft makes a band or two wider: look a little past them.
    const next = [1, 2, 3].map(k => root + k).find(k => k < bands.length && bands[k].r < WIDENS * usual &&
      Math.abs(bands[k].x) < Math.abs(bands[root].x) && bands[k].z < front)
    if (next === undefined) break
    root = next
  }
  const R = bands[root]
  if (Math.abs(R.x) > ROOT_OFF * (hi[0] - lo[0]) / 2 || R.z > front) return null

  // Which way the tail goes from there, and the turn that points it straight back.
  let far = R; for (const q of bands.slice(0, root)) if (Math.hypot(q.x - R.x, q.z - R.z) > Math.hypot(far.x - R.x, far.z - R.z)) far = q
  const full = Math.atan2(far.x - R.x, -(far.z - R.z)) // about the vertical axis; 0: straight back
  if (Math.abs(full) > 1.9) return null
  const smooth = (t: number): number => { const u = Math.min(1, Math.max(0, t)); return u * u * (3 - 2 * u) }
  // A long tail that leans only a little to the side (hanging down, say) is slid over, not turned.
  const aside = Math.max(...bands.slice(0, root).map(q => Math.abs(q.x - R.x))) / ((root + 0.5) * step)
  const turn = full * smooth((aside - 0.28) / 0.1)
  const rootAt = (root + 0.5) * step
  const blend = Math.max(2 * step, 1.2 * usual)
  /** A point of the tail at distance `s` from the tip, turned back and moved onto the middle. */
  const swing = (x: number, z: number, s: number): [number, number] => {
    const t = turn * smooth((rootAt + 0.5 * blend - s) / (1.5 * blend))
    const c = Math.cos(t); const n = Math.sin(t)
    const dx = x - R.x; const dz = z - R.z
    return [dx * c + dz * n, R.z - dx * n + dz * c]
  }
  // What is left of its curl is taken out by sliding each band sideways onto the middle.
  const left = bands.slice(0, root + 1).map((q, i) => swing(q.x, q.z, (i + 0.5) * step)[0])
  for (let k = 0; k < 2; k++) for (let i = 1; i + 1 < left.length; i++) left[i] = (left[i - 1] + 2 * left[i] + left[i + 1]) / 4
  const slide = (s: number): number => {
    const at = Math.min(left.length - 1, Math.max(0, s / step - 0.5)); const i = Math.floor(at)
    return left[i] + (left[Math.min(left.length - 1, i + 1)] - left[i]) * (at - i)
  }
  // A fin that hangs at a slant would become two: each band is sheared until it leans to neither side.
  // (One that lies flat already lies the same way on both sides, and stays.)
  const lean = bands.slice(0, root + 1).map((q, i): [number, number, number, number] => {
    let m = 1e-12; let y = 0; let z = 0; let xy = 0; let xz = 0; let yy = 0; let zz = 0; let yz = 0
    const at = q.points.map(v => { const [x, zv] = swing(P[v * 3], P[v * 3 + 2], along[v]); return [x - slide(along[v]), P[v * 3 + 1], zv, area[v]] })
    for (const [, yv, zv, w] of at) { m += w; y += w * yv; z += w * zv }
    y /= m; z /= m
    for (const [x, yv, zv, w] of at) { const b = yv - y; const c = zv - z; xy += w * x * b; xz += w * x * c; yy += w * b * b; zz += w * c * c; yz += w * b * c }
    const hold = 0.1 * (yy + zz) + m * (0.004 * size) ** 2; yy += hold; zz += hold
    const det = yy * zz - yz * yz
    const taper = Math.min(1, (root - i) / 2)
    const clamp = (b: number): number => taper * Math.min(MAX_LEAN, Math.max(-MAX_LEAN, b))
    return [clamp((xy * zz - xz * yz) / det), clamp((xz * yy - xy * yz) / det), y, z]
  })
  for (const j of [0, 1]) for (let k = 0; k < 2; k++) {
    const old = lean.map(l => l[j])
    for (let i = 0; i < old.length; i++) lean[i][j] = (old[Math.max(0, i - 1)] + 2 * old[i] + old[Math.min(old.length - 1, i + 1)]) / 4
  }
  const upright = (y: number, z: number, s: number): number => {
    const at = Math.min(lean.length - 1, Math.max(0, s / step - 0.5)); const i = Math.floor(at); const j = Math.min(lean.length - 1, i + 1)
    const of = (l: [number, number, number, number]): number => l[0] * (y - l[2]) + l[1] * (z - l[3])
    return of(lean[i]) + (of(lean[j]) - of(lean[i])) * (at - i)
  }
  const moved = P.slice(0, V * 3)
  for (let v = 0; v < V; v++) {
    // The body next to the tail follows a little, so that the surface stays whole.
    const f = 1 - smooth((along[v] - rootAt) / blend)
    if (f <= 0) continue
    const [x, z] = swing(P[v * 3], P[v * 3 + 2], along[v])
    moved[v * 3] += f * (x - slide(along[v]) - upright(P[v * 3 + 1], z, along[v]) - P[v * 3]); moved[v * 3 + 2] += f * (z - P[v * 3 + 2])
  }
  const turned = meshes.map((m, mi) => {
    const geo = m.geometry.clone(); const map = w.vertexMaps[mi]
    const at = new Float32Array(map.length * 3)
    for (let i = 0; i < map.length; i++) for (let k = 0; k < 3; k++) at[i * 3 + k] = moved[map[i] * 3 + k]
    geo.setAttribute('position', new BufferAttribute(at, 3))
    const old = geo.getAttribute('normal')
    if (old !== undefined) {
      // Normals turn with the tail.
      const n = new Float32Array(map.length * 3)
      for (let i = 0; i < map.length; i++) {
        const s = along[map[i]]
        const t = turn * smooth((rootAt + 0.5 * blend - s) / (1.5 * blend)) * (1 - smooth((s - rootAt) / blend))
        const co = Math.cos(t); const si = Math.sin(t)
        n[i * 3] = old.getX(i) * co + old.getZ(i) * si; n[i * 3 + 1] = old.getY(i); n[i * 3 + 2] = -old.getX(i) * si + old.getZ(i) * co
      }
      geo.setAttribute('normal', new BufferAttribute(n, 3))
    }
    geo.computeBoundingBox(); geo.computeBoundingSphere()
    const copy = new Mesh(geo, m.material)
    copy.name = m.name; copy.castShadow = true; copy.receiveShadow = true
    return copy
  })
  return turned
}
}
