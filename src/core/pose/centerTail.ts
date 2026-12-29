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

export interface Centered { meshes: Mesh[], moved: boolean }

/** The model faces +Z with its middle at x = 0. */
export function centerTail (meshes: Mesh[]): Centered {
  const as = { meshes, moved: false }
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
  const tail = parts.filter(q => q.area >= MIN_AREA * whole && back(q) < middleZ).sort((q, r) => r.area - q.area)[0]
  if (tail === undefined) return as
  const other = parts.filter(q => q !== tail && q.x * tail.x < 0 && back(q) < middleZ).reduce((s, q) => s + q.area, 0)
  if (other > PARTNER * tail.area) return as

  // Its tip: the point farthest along the surface from where the part joins the body.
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
  const joins = tail.points.filter(v => near[v].some(o => alone[o] === 0))
  if (joins.length < 3) return as // a loose piece
  const fromBody = walk(joins)
  const tip = tail.points.reduce((m, v) => fromBody[v] > fromBody[m] ? v : m)
  const along = walk([tip])

  // Bands from the tip to the body: middle and width of each.
  const step = BAND * size
  const reach = Math.max(...tail.points.map(v => along[v]))
  const bands: Array<{ points: number[], x: number, y: number, z: number, r: number }> = []
  const inside = new Set(tail.points)
  for (let i = 0; i * step < reach + 0.35 * size; i++) bands.push({ points: [], x: 0, y: 0, z: 0, r: 0 })
  for (let v = 0; v < V; v++) { const k = Math.floor(along[v] / step); if (k < bands.length) bands[k].points.push(v) }
  for (const q of bands) {
    if (q.points.length === 0) return as
    let s = 0
    for (const v of q.points) { const m = area[v] + 1e-12; s += m; q.x += m * P[v * 3]; q.y += m * P[v * 3 + 1]; q.z += m * P[v * 3 + 2] }
    q.x /= s; q.y /= s; q.z /= s
    for (const v of q.points) q.r += (area[v] + 1e-12) / s * Math.hypot(P[v * 3] - q.x, P[v * 3 + 1] - q.y, P[v * 3 + 2] - q.z)
  }
  // The band where the tail meets the body: past the one-sided part, until the bands widen or reach the middle.
  const own = bands.findIndex(q => q.points.filter(v => inside.has(v)).length < 0.5 * q.points.length)
  let root = own < 0 ? bands.length - 1 : Math.max(1, own)
  const usual = bands.slice(0, root).map(q => q.r).sort((q, r) => q - r)[Math.floor(root * 0.6)]
  const sideOf = Math.sign(tail.x)
  while (root + 1 < bands.length && bands[root].x * sideOf > 0.004 * size && bands[root + 1].r < WIDENS * usual && Math.abs(bands[root + 1].x) < Math.abs(bands[root].x)) root++
  const R = bands[root]
  if (Math.abs(R.x) > ROOT_OFF * (hi[0] - lo[0]) / 2 || R.z > middleZ + 0.1 * (hi[2] - lo[2])) return as

  // Which way the tail goes from there, and the turn that points it straight back.
  let far = R; for (const q of bands.slice(0, root)) if (Math.hypot(q.x - R.x, q.z - R.z) > Math.hypot(far.x - R.x, far.z - R.z)) far = q
  const turn = Math.atan2(far.x - R.x, -(far.z - R.z)) // about the vertical axis; 0: straight back
  if (Math.abs(turn) > 1.9) return as
  const smooth = (t: number): number => { const u = Math.min(1, Math.max(0, t)); return u * u * (3 - 2 * u) }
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
  const moved = P.slice(0, V * 3)
  for (let v = 0; v < V; v++) {
    // The body next to the tail follows a little, so that the surface stays whole.
    const f = 1 - smooth((along[v] - rootAt) / blend)
    if (f <= 0) continue
    const [x, z] = swing(P[v * 3], P[v * 3 + 2], along[v])
    moved[v * 3] += f * (x - slide(along[v]) - P[v * 3]); moved[v * 3 + 2] += f * (z - P[v * 3 + 2])
  }
  const out = meshes.map((m, mi) => {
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
  return { meshes: out, moved: true }
}
