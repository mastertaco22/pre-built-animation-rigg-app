import { BufferAttribute, BufferGeometry, DoubleSide, Mesh, Quaternion, Ray, Vector3 } from 'three'
import { MeshBVH } from 'three-mesh-bvh'
import { weldMeshes } from '../util/weld'
import { COARSE, mirrorSymmetry } from './symmetry'

/**
 * Makes a model left-right symmetric in shape without touching its texture. Every point is moved
 * halfway to the mirror image of the matching point on the other side, a little at a time and with
 * neighbouring points moving together, so both sides meet in the middle. Works on any body and
 * needs no rig. Parts that exist on one side only (a flower on one hand) have no match and are
 * carried along with the surface around them.
 */

/** Mirrored points this close to the surface (share of the model's size) count as symmetric. */
export const FINE = 0.01
const LOOSEST = 8
/**
 * How far a match may be, and how strongly neighbours move together, for each round (for a mesh of
 * STIFF_VERTICES; finer meshes get more, so the same share of the body moves together). It never
 * gets loose: only the pose and the large shapes are evened out, while scales, rocks and folds,
 * which differ from side to side, keep their shape instead of being averaged away.
 */
const ROUNDS: Array<{ reach: number, stiff: number }> = [
  { reach: 0.14, stiff: 60 }, { reach: 0.12, stiff: 40 }, { reach: 0.10, stiff: 25 }, { reach: 0.08, stiff: 16 },
  { reach: 0.06, stiff: LOOSEST }, { reach: 0.05, stiff: LOOSEST }, { reach: 0.05, stiff: LOOSEST }, { reach: 0.04, stiff: LOOSEST }
]
const STIFF_VERTICES = 1700
/** About how many points look for their match on the other side. */
const MATCHED = 5000
/** A match found from the other side may miss by this share of the size (plus half the distance). */
const ROUND_TRIP = 0.006
const MAX_YAW = 16 // degrees the model may be turned off its own middle
const MAX_LEAN = 0.24 // sideways lean straightened first (sideways shift per height)
/**
 * Ways to match the sides, tried in order until one leaves no sign of damage. `loose`: how much more a
 * match may miss in the stiff first rounds (share of its distance); that straightens large differences
 * (a tilted head) but can also pull two legs into one. `gentle` moves only the large shapes.
 */
const WAYS = [{ loose: 1.5, gentle: false }, { loose: 0.7, gentle: false }, { loose: 0, gentle: false }, { loose: 0, gentle: true }]
const GENTLE = 40
/** How much of the surface may show signs of merging (more than before): strict and loose matching. */
const MAX_MERGED = 0.045
const MAX_MERGED_LOOSE = 0.015
/** A model of which this share mirrors onto itself is only centred: evening would soften fine details. */
export const EVEN_ENOUGH = 0.98
/**
 * A model that already stands symmetrically keeps its shape, however uneven its details are (leaves,
 * rocks): the part it stands on (the lowest LOW of its height) and the whole model must mirror onto
 * themselves by these shares at the coarse tolerance for poses, and it must face ahead without leaning.
 */
const LOW = 0.35
const STANDS_EVEN = 0.9
const WHOLE_EVEN = 0.88
const AHEAD_YAW = 3
const AHEAD_LEAN = 0.04
/** A very lopsided model is evened out again while that still helps. */
const REPEATS = 4

export interface EvenResult {
  /** The evened model, facing exactly +Z with its middle at x = 0 (same vertices, UVs, materials). */
  meshes: Mesh[]
  /** Share of the surface that mirrors onto the surface within FINE, before and after. */
  before: number
  /** The same before evening, but with a sideways lean straightened: to compare facings. */
  upright: number
  after: number
  /** The model already stood symmetrically (or could not be improved safely): only centred and turned ahead. */
  kept: boolean
  /** Degrees the model was turned to face straight ahead. */
  yaw: number
  /** Share of the surface that shows signs of merged parts (more than before). */
  merged: number
}

type Tri = Uint32Array
interface Surface { bvh: MeshBVH, tri: Tri, pos: Float32Array }

function surface (pos: Float32Array, tri: Tri): Surface {
  const g = new BufferGeometry()
  g.setAttribute('position', new BufferAttribute(pos, 3))
  // The search tree reorders the triangles it is given.
  const own = tri.slice()
  g.setIndex(new BufferAttribute(own, 1))
  return { bvh: new MeshBVH(g), tri: own, pos }
}

function vertexNormals (pos: Float32Array, tri: Tri): Float32Array {
  const n = new Float32Array(pos.length)
  for (let t = 0; t < tri.length; t += 3) {
    const a = tri[t] * 3; const b = tri[t + 1] * 3; const c = tri[t + 2] * 3
    const ux = pos[b] - pos[a]; const uy = pos[b + 1] - pos[a + 1]; const uz = pos[b + 2] - pos[a + 2]
    const vx = pos[c] - pos[a]; const vy = pos[c + 1] - pos[a + 1]; const vz = pos[c + 2] - pos[a + 2]
    const x = uy * vz - uz * vy; const y = uz * vx - ux * vz; const z = ux * vy - uy * vx
    for (const i of [a, b, c]) { n[i] += x; n[i + 1] += y; n[i + 2] += z }
  }
  for (let i = 0; i < n.length; i += 3) {
    const l = Math.hypot(n[i], n[i + 1], n[i + 2]) || 1
    n[i] /= l; n[i + 1] /= l; n[i + 2] /= l
  }
  return n
}

function sizeOf (pos: Float32Array): { size: number, min: number[], max: number[] } {
  const min = [Infinity, Infinity, Infinity]; const max = [-Infinity, -Infinity, -Infinity]
  for (let i = 0; i < pos.length; i++) { const k = i % 3; if (pos[i] < min[k]) min[k] = pos[i]; if (pos[i] > max[k]) max[k] = pos[i] }
  return { size: Math.hypot(max[0] - min[0], max[1] - min[1], max[2] - min[2]) || 1, min, max }
}

/** Evenly spread vertices to judge symmetry by (at most `n`). */
function sampleOf (count: number, n: number): number[] {
  const step = Math.max(1, count / n); const out: number[] = []
  for (let i = 0; i < count; i += step) out.push(Math.floor(i))
  return out
}

/** Mirrors about the vertical plane through (cx, *, cz) whose normal is turned `yaw` from +X. */
function mirror (out: Vector3, x: number, y: number, z: number, nx: number, nz: number, off: number): Vector3 {
  const d = 2 * (x * nx + z * nz - off)
  return out.set(x - d * nx, y, z - d * nz)
}

/**
 * The mirror plane that fits best: its yaw (radians), its offset along its normal at the lowest
 * point, and how far it shifts sideways per height (the model leans).
 */
interface Plane { yaw: number, off: number, lean: number }
function findPlane (s: Surface, size: number, min: number[], max: number[], near: boolean): Plane {
  const ids = sampleOf(s.pos.length / 3, 350)
  const cap = size * 0.06
  const p = new Vector3(); const hit = { point: new Vector3(), distance: 0, faceIndex: 0 }
  const cost = (yaw: number, off: number, lean: number): number => {
    const nx = Math.cos(yaw); const nz = -Math.sin(yaw)
    let sum = 0
    for (const i of ids) {
      const y = s.pos[i * 3 + 1]
      mirror(p, s.pos[i * 3], y, s.pos[i * 3 + 2], nx, nz, off + lean * (y - min[1]))
      const h = s.bvh.closestPointToPoint(p, hit, 0, cap)
      sum += h === null ? cap : Math.min(cap, h.distance)
    }
    // Slightly prefer the model upright and facing the way it does.
    return sum / ids.length + size * 0.0002 * Math.abs(yaw) / 0.05 + size * 0.0002 * Math.abs(lean) / 0.05
  }
  const cx = (min[0] + max[0]) / 2; const cz = (min[2] + max[2]) / 2; const w = max[0] - min[0]
  let best = { yaw: 0, off: cx, lean: 0, c: Infinity }
  const attempt = (yaw: number, off: number, lean: number): void => {
    const c = cost(yaw, off, lean)
    if (c < best.c) best = { yaw, off, lean, c }
  }
  const D = Math.PI / 180
  const across = (yaw: number, side: number): number => (cx + side) * Math.cos(yaw) - cz * Math.sin(yaw)
  // `near`: the model was centred before, so only the surroundings of x = 0 are searched.
  if (near) attempt(0, 0, 0)
  else for (let l = -MAX_LEAN; l <= MAX_LEAN + 1e-6; l += 0.08) {
    for (let y = -MAX_YAW; y <= MAX_YAW; y += 8) for (let o = -0.32; o <= 0.3201; o += 0.04) attempt(y * D, across(y * D, o * w), l)
  }
  for (const [dy, dw, dl] of [[4, 0.02, 0.04], [2, 0.01, 0.02], [1, 0.005, 0.01], [0.5, 0.0025, 0.005], [0.25, 0.0015, 0.0025]]) {
    for (let round = 0; round < 3; round++) {
      const from = best
      for (const a of [-1, 0, 1]) for (const b of [-1, 0, 1]) for (const e of [-1, 0, 1]) attempt(from.yaw + a * dy * D, from.off + b * dw * w, from.lean + e * dl)
      if (best === from) break
    }
  }
  return best
}

/**
 * Signs of parts that merged, as shares of the surface: `inside` lies inside the body (parts sank into
 * each other), `doubled` has a second surface facing the same way right next to it (two legs became one:
 * lying on top of each other, neither is inside the other).
 */
function merged (pos: Float32Array, tri: Tri, size: number): { inside: number, doubled: number } {
  const s = surface(pos.slice(), tri)
  const nor = vertexNormals(pos, tri)
  const ids = sampleOf(pos.length / 3, 1500)
  const up = new Ray(); const thru = new Ray()
  up.direction.set(0.217, 0.883, 0.415).normalize()
  const e = size * 0.004; const d = size * 0.012
  let inside = 0; let doubled = 0
  for (const i of ids) {
    const x = pos[i * 3]; const y = pos[i * 3 + 1]; const z = pos[i * 3 + 2]
    const nx = nor[i * 3]; const ny = nor[i * 3 + 1]; const nz = nor[i * 3 + 2]
    up.origin.set(x + nx * e, y + ny * e, z + nz * e)
    if (s.bvh.raycast(up, DoubleSide).length % 2 === 1) inside++
    thru.origin.set(x + nx * d, y + ny * d, z + nz * d); thru.direction.set(-nx, -ny, -nz)
    for (const h of s.bvh.raycast(thru, DoubleSide, 0, 2 * d)) {
      const f = h.faceIndex! * 3
      if (s.tri[f] === i || s.tri[f + 1] === i || s.tri[f + 2] === i) continue
      if (h.face!.normal.x * nx + h.face!.normal.y * ny + h.face!.normal.z * nz > 0.5) { doubled++; break }
    }
  }
  const n = Math.max(1, ids.length)
  return { inside: inside / n, doubled: doubled / n }
}

/** Share of the surface whose mirror image (about x = 0) lies on the surface within FINE. */
function share (s: Surface, size: number): number {
  const ids = sampleOf(s.pos.length / 3, 3000)
  const p = new Vector3(); const hit = { point: new Vector3(), distance: 0, faceIndex: 0 }
  let n = 0
  for (const i of ids) {
    p.set(-s.pos[i * 3], s.pos[i * 3 + 1], s.pos[i * 3 + 2])
    const h = s.bvh.closestPointToPoint(p, hit, 0, size * FINE)
    if (h !== null && h.distance < size * FINE) n++
  }
  return n / Math.max(1, ids.length)
}

/** Makes the model symmetric. With `apply` false it is only turned to its middle and measured. */
export function evenShape (meshes: Mesh[], apply = true): EvenResult {
  const welded = weldMeshes(meshes.map(m => ({
    positions: Float32Array.from(m.geometry.getAttribute('position').array as ArrayLike<number>),
    index: m.geometry.index !== null ? (m.geometry.index.array as ArrayLike<number>) : null
  })))
  const V = welded.vertexCount
  const tri = welded.triangles
  const start = welded.positions.slice(0, V * 3)
  const { size } = sizeOf(start)

  // Turns the model so its middle is the plane x = 0, and straightens a sideways lean when `upright`.
  let planeOfStart: Plane | null = null
  const center = (from: Float32Array, upright: boolean, near = false): { pos: Float32Array, yaw: number, lean: number } => {
    const { min, max } = sizeOf(from)
    const plane = from === start && planeOfStart !== null ? planeOfStart : findPlane(surface(from.slice(), tri), size, min, max, near)
    if (from === start) planeOfStart = plane
    const c = Math.cos(plane.yaw); const sn = Math.sin(plane.yaw)
    // Not leaned upright: centred at half height.
    const mid = plane.off + (upright ? 0 : plane.lean * (max[1] - min[1]) / 2)
    const to = new Float32Array(V * 3)
    for (let i = 0; i < V; i++) {
      const x = from[i * 3]; const y = from[i * 3 + 1]; const z = from[i * 3 + 2]
      to[i * 3] = x * c - z * sn - mid - (upright ? plane.lean * (y - min[1]) : 0)
      to[i * 3 + 1] = y
      to[i * 3 + 2] = x * sn + z * c
    }
    return { pos: to, yaw: plane.yaw, lean: plane.lean }
  }
  const plain = center(start, false)
  const standsEven = (m: { pos: Float32Array, yaw: number, lean: number }): boolean => {
    if (Math.abs(m.yaw) * 180 / Math.PI > AHEAD_YAW || Math.abs(m.lean) > AHEAD_LEAN) return false
    const { min, max } = sizeOf(m.pos)
    const low: number[] = []
    for (let i = 0; i < V; i++) if (m.pos[i * 3 + 1] < min[1] + LOW * (max[1] - min[1])) low.push(m.pos[i * 3], m.pos[i * 3 + 1], m.pos[i * 3 + 2])
    return mirrorSymmetry(low, COARSE) >= STANDS_EVEN && mirrorSymmetry(m.pos, COARSE) >= WHOLE_EVEN
  }
  const before = share(surface(plain.pos.slice(), tri), size)

  // Neighbours along the mesh's edges.
  const first = new Uint32Array(V + 1)
  for (let t = 0; t < tri.length; t++) first[tri[t] + 1] += 2
  for (let i = 0; i < V; i++) first[i + 1] += first[i]
  const nb = new Uint32Array(first[V]); const fill = first.slice(0, V)
  for (let t = 0; t < tri.length; t += 3) {
    for (let e = 0; e < 3; e++) { const a = tri[t + e]; nb[fill[a]++] = tri[t + (e + 1) % 3]; nb[fill[a]++] = tri[t + (e + 2) % 3] }
  }

  const p = new Vector3(); const hit = { point: new Vector3(), distance: 0, faceIndex: 0 }
  const back = new Vector3(); const hitBack = { point: new Vector3(), distance: 0, faceIndex: 0 }
  // Big meshes: only every so many points look for a match, the others follow their neighbours.
  const every = Math.max(1, Math.round(V / MATCHED))
  const finer = Math.min(12, Math.max(0.5, V / every / STIFF_VERTICES))
  const even = (pos: Float32Array, loose: number, gentle: boolean): Float32Array => {
    for (const { reach, stiff: base } of ROUNDS) {
      const stiff = Math.max(base, gentle ? GENTLE : 0) * finer
      const slack = base > 20 ? loose : base > LOOSEST ? loose / 2 : 0
      const s = surface(pos.slice(), tri)
      const nor = vertexNormals(pos, tri)
      const want = new Float32Array(V * 3); const sure = new Float32Array(V)
      const far = size * reach
      for (let i = 0; i < V; i += every) {
        p.set(-pos[i * 3], pos[i * 3 + 1], pos[i * 3 + 2])
        const h = s.bvh.closestPointToPoint(p, hit, 0, far)
        if (h === null || h.distance >= far) continue
        // The matching surface must face the mirrored way.
        let nx = 0; let ny = 0; let nz = 0
        for (let k = 0; k < 3; k++) { const v = s.tri[h.faceIndex * 3 + k] * 3; nx += nor[v]; ny += nor[v + 1]; nz += nor[v + 2] }
        const l = Math.hypot(nx, ny, nz) || 1
        const facing = (-nor[i * 3] * nx + nor[i * 3 + 1] * ny + nor[i * 3 + 2] * nz) / l
        if (facing < 0.4) continue
        // The match must point back here. A feather on one side of a hat finds the hat's bare side,
        // but that finds the hat, not the feather: a part without a partner is not pressed flat.
        back.set(-h.point.x, h.point.y, h.point.z)
        const r = s.bvh.closestPointToPoint(back, hitBack, 0, (slack + 0.5) * h.distance + 2 * ROUND_TRIP * size)
        const miss = r === null ? Infinity : Math.hypot(r.point.x - pos[i * 3], r.point.y - pos[i * 3 + 1], r.point.z - pos[i * 3 + 2])
        const round = 1 - (miss - ROUND_TRIP * size - slack * h.distance) / (0.5 * h.distance + ROUND_TRIP * size)
        if (round <= 0) continue
        sure[i] = facing * (1 - (h.distance / far) ** 2) * Math.min(1, round)
        want[i * 3] = (-h.point.x - pos[i * 3]) / 2
        want[i * 3 + 1] = (h.point.y - pos[i * 3 + 1]) / 2
        want[i * 3 + 2] = (h.point.z - pos[i * 3 + 2]) / 2
      }
      // Moves that agree with the wanted ones and with the neighbours' (Gauss-Seidel).
      const move = new Float32Array(V * 3)
      const sweeps = Math.round(Math.min(400, 20 + stiff * 2))
      for (let k = 0; k < sweeps; k++) {
        for (let j = 0; j < V; j++) {
          const i = k % 2 === 0 ? j : V - 1 - j
          const a = first[i]; const b = first[i + 1]
          const n = b - a
          const w = sure[i]
          const total = w + (n > 0 ? stiff : 0)
          if (total <= 0) continue
          let x = 0; let y = 0; let z = 0
          for (let e = a; e < b; e++) { const o = nb[e] * 3; x += move[o]; y += move[o + 1]; z += move[o + 2] }
          const f = n > 0 ? stiff / n : 0
          move[i * 3] = (want[i * 3] * w + x * f) / total
          move[i * 3 + 1] = (want[i * 3 + 1] * w + y * f) / total
          move[i * 3 + 2] = (want[i * 3 + 2] * w + z * f) / total
        }
      }
      pos = pos.map((v, i) => v + move[i])
    }
    return pos
  }

  const upright = center(start, true)
  const uprightShare = share(surface(upright.pos.slice(), tri), size)
  let pos = plain.pos; let yaw = plain.yaw; let after = before; let worse = 0; let kept = true
  if (apply && before < EVEN_ENOUGH && !standsEven(plain)) {
    const was = merged(plain.pos, tri, size)
    for (const { loose, gentle } of WAYS) {
      let at = upright
      let sym = uprightShare
      const limit = loose > 0 ? MAX_MERGED_LOOSE : MAX_MERGED
      let more = 0
      for (let k = 0; k < REPEATS && sym < EVEN_ENOUGH; k++) {
        const again = k === 0 ? at : center(at.pos, true, true)
        const next = even(again.pos, loose, gentle)
        const got = share(surface(next.slice(), tri), size)
        if (got < sym + 0.015) break
        const now = merged(next, tri, size)
        const signs = Math.max(0, now.inside - was.inside, now.doubled - was.doubled)
        // Damage: keep the rounds before it, or try the next, more careful way.
        if (signs > limit) { if (k === 0) sym = 0; break }
        at = { ...again, pos: next, yaw: k === 0 ? again.yaw : at.yaw + again.yaw }; sym = got; more = signs
      }
      if (sym <= after) continue
      pos = at.pos; yaw = at.yaw; after = sym; worse = more; kept = false
      break
    }
  }

  // Back to the meshes: positions, and normals turned as the surface under them turned.
  const turned = new Float32Array(V * 3)
  const cy = Math.cos(yaw); const sy = Math.sin(yaw)
  for (let i = 0; i < V; i++) {
    turned[i * 3] = start[i * 3] * cy - start[i * 3 + 2] * sy
    turned[i * 3 + 1] = start[i * 3 + 1]
    turned[i * 3 + 2] = start[i * 3] * sy + start[i * 3 + 2] * cy
  }
  const n0 = vertexNormals(turned, tri); const n1 = vertexNormals(pos, tri)
  const yawQ = new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), -yaw)
  const out = meshes.map((m, mi) => {
    const g = m.geometry.clone()
    const map = welded.vertexMaps[mi]
    const count = g.getAttribute('position').count
    const P = new Float32Array(count * 3)
    for (let i = 0; i < count; i++) for (let k = 0; k < 3; k++) P[i * 3 + k] = pos[map[i] * 3 + k]
    g.setAttribute('position', new BufferAttribute(P, 3))
    const old = g.getAttribute('normal')
    if (old !== undefined) {
      const N = new Float32Array(count * 3)
      const q = new Quaternion(); const v = new Vector3(); const a = new Vector3(); const b = new Vector3()
      for (let i = 0; i < count; i++) {
        const w = map[i] * 3
        a.set(n0[w], n0[w + 1], n0[w + 2]); b.set(n1[w], n1[w + 1], n1[w + 2])
        v.set(old.getX(i), old.getY(i), old.getZ(i)).applyQuaternion(yawQ)
        if (a.lengthSq() > 0.5 && b.lengthSq() > 0.5) v.applyQuaternion(q.setFromUnitVectors(a, b))
        v.normalize(); N[i * 3] = v.x; N[i * 3 + 1] = v.y; N[i * 3 + 2] = v.z
      }
      g.setAttribute('normal', new BufferAttribute(N, 3))
    }
    g.computeBoundingBox(); g.computeBoundingSphere()
    const copy = new Mesh(g, m.material)
    copy.name = m.name; copy.castShadow = true; copy.receiveShadow = true
    return copy
  })
  return { meshes: out, before, upright: uprightShare, after, yaw: yaw * 180 / Math.PI, merged: worse, kept }
}
