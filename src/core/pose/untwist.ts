import { Box3, BufferAttribute, Mesh, Vector3 } from 'three'
import { CollisionMesh } from '../util/CollisionMesh'

/**
 * Turns a head that looks to one side straight ahead, so that cloning one half cuts through the middle
 * of the face. No rig is needed: the body is looked at in slices (from the feet up, or from tail to nose
 * on animals that stand on all fours), each slice gets the upright plane it is most mirror-symmetric
 * about, neighbouring slices must agree, and then every slice is turned and moved so that its plane
 * becomes the middle.
 */

const SLICES = 12
const YAWS = [-40, -35, -30, -25, -20, -15, -10, -5, 0, 5, 10, 15, 20, 25, 30, 35, 40].map(d => d * Math.PI / 180)
/** Offsets of the plane from the middle (share of the size). */
const OFFSETS = Array.from({ length: 19 }, (_, i) => (i - 9) * 0.015)
const PROBES = 4000
/** At most this many points are looked at in a slice. */
const IN_SLICE = 100
/** A mirrored point farther off the surface than this counts as this far (share of the size): one-sided parts must not pull. */
const FAR = 0.04
/** How much neighbouring slices are held together, and all of them to the middle. */
const HOLD = 0.0009
const CENTER = 0.00012
/** The mirror error must fall by this share, or the model is left as it is. */
const MIN_GAIN = 0.1

export interface Untwisted { meshes: Mesh[], turned: boolean, degrees: number }

/** The model faces +Z, its middle is at x = 0. `upright`: stands on two legs (slices by height). */
export function untwist (meshes: Mesh[], upright: boolean): Untwisted {
  const as = { meshes, turned: false, degrees: 0 }
  const surface = new CollisionMesh(meshes)
  const size = surface.diag
  const { min, max } = new Box3().setFromBufferAttribute(surface.geometry.getAttribute('position') as BufferAttribute)
  const axis = upright ? 1 : 2
  const from = min.getComponent(axis); const length = max.getComponent(axis) - from
  const zc = (min.z + max.z) / 2
  const points = samples(meshes, PROBES)
  const inSlice: Vector3[][] = Array.from({ length: SLICES }, () => [])
  for (const p of points) inSlice[Math.min(SLICES - 1, Math.floor((p.getComponent(axis) - from) / length * SLICES))].push(p)
  // Thin ends (a nose, the tip of a tail) have little surface, but a cut beside their middle doubles them:
  // slices count by the root of their surface.
  const count = inSlice.map(l => Math.sqrt(l.length)); const all = count.reduce((a, b) => a + b, 0) || 1

  // The error of every slice for every plane.
  const nO = OFFSETS.length; const states = YAWS.length * nO
  const q = new Vector3(); const hit = { point: new Vector3(), distance: 0, faceIndex: 0 }
  const cost = inSlice.map((whole, s) => {
    const every = Math.max(1, whole.length / IN_SLICE)
    const list = Array.from({ length: Math.min(whole.length, IN_SLICE) }, (_, i) => whole[Math.floor(i * every)])
    const weight = count[s] / all
    const mid = upright ? zc : from + (s + 0.5) / SLICES * length
    const out = new Float64Array(states)
    for (let y = 0; y < YAWS.length; y++) {
      const c = Math.cos(YAWS[y]); const n = Math.sin(YAWS[y])
      for (let o = 0; o < nO; o++) {
        let e = 0
        for (const p of list) {
          // Distance to the plane through (offset, mid) whose normal is (c, 0, -n): the slice looks toward (n, 0, c).
          const d = (p.x - OFFSETS[o] * size) * c - (p.z - mid) * n
          q.set(p.x - 2 * d * c, p.y, p.z + 2 * d * n)
          e += surface.bvh.closestPointToPoint(q, hit, 0, FAR * size) === null ? FAR : hit.distance / size
        }
        out[y * nO + o] = (list.length > 0 ? e / list.length * weight : 0) + CENTER * weight * ((YAWS[y] / 0.26) ** 2 + (OFFSETS[o] / 0.05) ** 2)
      }
    }
    return out
  })
  // The best plane for all slices together (Viterbi): each close to its neighbours'.
  const apart = (a: number, b: number): number => {
    const dy = (YAWS[Math.floor(a / nO)] - YAWS[Math.floor(b / nO)]) / 0.26; const d = (OFFSETS[a % nO] - OFFSETS[b % nO]) / 0.05
    return HOLD * (dy * dy + d * d)
  }
  let best = cost[0]; const cameFrom: Int32Array[] = []
  for (let s = 1; s < SLICES; s++) {
    const next = new Float64Array(states); const back = new Int32Array(states)
    for (let a = 0; a < states; a++) {
      let m = Infinity
      for (let b = 0; b < states; b++) { const v = best[b] + apart(a, b); if (v < m) { m = v; back[a] = b } }
      next[a] = m + cost[s][a]
    }
    best = next; cameFrom.push(back)
  }
  let at = best.reduce((m, v, i) => v < best[m] ? i : m, 0)
  const straight = YAWS.indexOf(0) * nO + OFFSETS.findIndex(o => Math.abs(o) < 1e-9)
  const before = cost.reduce((e, c) => e + c[straight], 0)
  if (best[at] > (1 - MIN_GAIN) * before) return as
  const path = [at]
  for (let s = SLICES - 2; s >= 0; s--) { at = cameFrom[s][at]; path.unshift(at) }
  let yaw = path.map(a => YAWS[Math.floor(a / nO)]); let off = path.map(a => OFFSETS[a % nO] * size)
  const soften = (v: number[]): number[] => v.map((x, i) => (v[Math.max(0, i - 1)] + 2 * x + v[Math.min(v.length - 1, i + 1)]) / 4)
  yaw = soften(yaw); off = soften(off)
  const value = (v: number[], t: number): number => {
    const f = Math.min(SLICES - 1, Math.max(0, t * SLICES - 0.5)); const i = Math.floor(f)
    return v[i] + (v[Math.min(SLICES - 1, i + 1)] - v[i]) * (f - i)
  }

  const out = meshes.map(m => {
    const geo = m.geometry.clone()
    const pos = geo.getAttribute('position'); const nor = geo.getAttribute('normal')
    const P = new Float32Array(pos.count * 3); const N = nor !== undefined ? new Float32Array(pos.count * 3) : null
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i); const y = pos.getY(i); const z = pos.getZ(i)
      const t = ((upright ? y : z) - from) / length
      const a = value(yaw, t); const c = Math.cos(a); const n = Math.sin(a)
      const mid = upright ? zc : z
      const dx = x - value(off, t); const dz = z - mid
      P[i * 3] = dx * c - dz * n; P[i * 3 + 1] = y; P[i * 3 + 2] = mid + dx * n + dz * c
      if (N !== null) { N[i * 3] = nor.getX(i) * c - nor.getZ(i) * n; N[i * 3 + 1] = nor.getY(i); N[i * 3 + 2] = nor.getX(i) * n + nor.getZ(i) * c }
    }
    geo.setAttribute('position', new BufferAttribute(P, 3))
    if (N !== null) geo.setAttribute('normal', new BufferAttribute(N, 3))
    geo.computeBoundingBox(); geo.computeBoundingSphere()
    const copy = new Mesh(geo, m.material)
    copy.name = m.name; copy.castShadow = true; copy.receiveShadow = true
    return copy
  })
  return { meshes: out, turned: true, degrees: Math.max(...yaw.map(Math.abs)) * 180 / Math.PI }
}

/** Points spread evenly over the surface (the same every time). */
function samples (meshes: Mesh[], count: number): Vector3[] {
  const a = new Vector3(); const b = new Vector3(); const c = new Vector3()
  const each = (visit: (area: number) => void): void => {
    for (const m of meshes) {
      const p = m.geometry.getAttribute('position'); const ix = m.geometry.index
      const n = ix !== null ? ix.count : p.count
      for (let t = 0; t + 2 < n; t += 3) {
        const [i, j, k] = [t, t + 1, t + 2].map(e => ix !== null ? ix.getX(e) : e)
        a.fromBufferAttribute(p, i); b.fromBufferAttribute(p, j); c.fromBufferAttribute(p, k)
        visit(new Vector3().subVectors(b, a).cross(new Vector3().subVectors(c, a)).length() / 2)
      }
    }
  }
  let whole = 0; each(s => { whole += s })
  const step = whole / count; let next = step / 2; let sum = 0
  const out: Vector3[] = []
  each(s => {
    sum += s
    while (next < sum) { out.push(new Vector3().add(a).add(b).add(c).divideScalar(3)); next += step }
  })
  return out
}
