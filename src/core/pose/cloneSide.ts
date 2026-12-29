import { BufferAttribute, BufferGeometry, DoubleSide, Mesh, Ray, Vector3 } from 'three'
import { MeshBVH } from 'three-mesh-bvh'
import { weldMeshes } from '../util/weld'

/**
 * Makes both sides of a creature the same by cloning: the model is cut down its middle (x = 0), one half
 * is kept exactly as it is, and the other is replaced by its mirror image, surface and texture. The clone
 * uses the same place in the texture, so eyes, markings and colours are identical, not repainted.
 */
export type Side = 'left' | 'right'

/** Points this close to the middle (share of the size) are laid onto it, so the cut leaves no slivers. */
const SNAP = 0.0015
/** Pieces the cut leaves behind that are smaller than this share of the half (a hand reaching across) go. */
const LEFTOVER = 0.06
/** ... unless this share of the separate part they belong to is on the kept side. */
const OWN_SHARE = 0.3

/** The creature faces +Z, so its left is +X. */
const signOf = (side: Side): number => side === 'left' ? 1 : -1

interface Source { positions: Float32Array, index: Uint32Array }
const sources = (meshes: Mesh[]): Source[] => meshes.map(m => {
  const p = m.geometry.getAttribute('position')
  const positions = new Float32Array(p.count * 3)
  for (let i = 0; i < p.count; i++) for (let k = 0; k < 3; k++) positions[i * 3 + k] = p.getComponent(i, k)
  const ix = m.geometry.index
  return { positions, index: ix !== null ? Uint32Array.from(ix.array as ArrayLike<number>) : Uint32Array.from({ length: p.count }, (_, i) => i) }
})

function sizeOf (list: Source[]): number {
  const lo = [Infinity, Infinity, Infinity]; const hi = [-Infinity, -Infinity, -Infinity]
  for (const { positions: p } of list) for (let i = 0; i < p.length; i++) { const k = i % 3; lo[k] = Math.min(lo[k], p[i]); hi[k] = Math.max(hi[k], p[i]) }
  return Math.hypot(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]) || 1
}

/** Keeps one half of the model (facing +Z, middle at x = 0) and puts its mirror image on the other side. */
export function cloneSide (meshes: Mesh[], side: Side): Mesh[] {
  const s = signOf(side)
  const list = sources(meshes)
  const snap = sizeOf(list) * SNAP
  const halves = meshes.map((m, mi) => cutHalf(m, list[mi], s, snap))
  dropLeftovers(halves, list)
  return meshes.map((m, mi) => {
    const h = halves[mi]
    const n = h.count
    const g = new BufferGeometry()
    // The mirrored points follow the kept ones; those on the middle line are shared by both halves.
    const twin = new Uint32Array(n)
    let total = n
    const middle = (i: number): boolean => h.data.position.values[i * 3] === 0
    for (let i = 0; i < n; i++) twin[i] = middle(i) ? i : total++
    for (const [name, a] of Object.entries(h.data)) {
      const out = new Float32Array(total * a.size)
      out.set(a.values)
      for (let i = 0; i < n; i++) {
        for (let k = 0; k < a.size; k++) {
          const flip = k === 0 && (name === 'position' || name === 'normal' || name === 'tangent')
          if (twin[i] !== i) out[twin[i] * a.size + k] = flip ? -a.values[i * a.size + k] : a.values[i * a.size + k]
          else if (flip) out[i * a.size] = 0
        }
        if (name === 'normal' && twin[i] === i) {
          // Square to the middle on the middle line: no crease where the halves meet.
          const l = Math.hypot(out[i * 3 + 1], out[i * 3 + 2])
          if (l > 1e-6) { out[i * 3 + 1] /= l; out[i * 3 + 2] /= l } else out[i * 3] = a.values[i * 3]
        }
        if (name === 'tangent' && a.size === 4 && twin[i] !== i) out[twin[i] * 4 + 3] = -a.values[i * 4 + 3]
      }
      g.setAttribute(name, new BufferAttribute(out, a.size))
    }
    const t = h.triangles
    const index = new Uint32Array(t.length * 2)
    index.set(t)
    for (let i = 0; i < t.length; i += 3) {
      index[t.length + i] = twin[t[i]]; index[t.length + i + 1] = twin[t[i + 2]]; index[t.length + i + 2] = twin[t[i + 1]]
    }
    g.setIndex(new BufferAttribute(index, 1))
    if (Array.isArray(m.material)) {
      for (const r of h.groups) { g.addGroup(r.start, r.count, r.material); g.addGroup(t.length + r.start, r.count, r.material) }
    }
    g.computeBoundingBox(); g.computeBoundingSphere()
    const out = new Mesh(g, m.material)
    out.name = m.name; out.castShadow = true; out.receiveShadow = true
    return out
  }).filter(m => m.geometry.index!.count > 0)
}

interface Half {
  /** The original's vertex each vertex comes from (one end of the edge, on the cut). */
  from: number[]
  data: Record<string, { size: number, values: number[] }>
  count: number
  triangles: number[]
  groups: Array<{ start: number, count: number, material: number }>
}

/** The part of a mesh on side `s`, with the triangles across the middle cut along it. */
function cutHalf (mesh: Mesh, src: Source, s: number, snap: number): Half {
  const g = mesh.geometry
  const names = Object.keys(g.attributes)
  const attrs = names.map(n => g.getAttribute(n))
  const half: Half = { from: [], data: {}, count: 0, triangles: [], groups: [] }
  names.forEach((n, i) => { half.data[n] = { size: attrs[i].itemSize, values: [] } })
  const X = (i: number): number => { const x = src.positions[i * 3] * s; return Math.abs(x) < snap ? 0 : x }
  const kept = new Map<number, number>()
  const keep = (i: number): number => {
    let id = kept.get(i)
    if (id === undefined) {
      id = half.count++
      kept.set(i, id); half.from.push(i)
      names.forEach((n, a) => { for (let k = 0; k < attrs[a].itemSize; k++) half.data[n].values.push(attrs[a].getComponent(i, k)) })
      if (X(i) === 0) half.data.position.values[id * 3] = 0
    }
    return id
  }
  const cuts = new Map<string, number>()
  const cut = (i: number, j: number): number => {
    const key = i < j ? `${i}_${j}` : `${j}_${i}`
    let id = cuts.get(key)
    if (id === undefined) {
      id = half.count++
      cuts.set(key, id); half.from.push(i)
      const t = X(i) / (X(i) - X(j))
      names.forEach((n, a) => {
        const at = half.data[n].values
        for (let k = 0; k < attrs[a].itemSize; k++) at.push(attrs[a].getComponent(i, k) * (1 - t) + attrs[a].getComponent(j, k) * t)
        if (n === 'normal') {
          const e = at.length - 3; const l = Math.hypot(at[e], at[e + 1], at[e + 2]) || 1
          for (let k = 0; k < 3; k++) at[e + k] /= l
        }
      })
      half.data.position.values[id * 3] = 0
    }
    return id
  }
  const groups = g.groups.length > 0 && Array.isArray(mesh.material) ? g.groups : [{ start: 0, count: src.index.length, materialIndex: 0 }]
  for (const gr of groups) {
    const start = half.triangles.length
    for (let t = gr.start; t + 2 < Math.min(src.index.length, gr.start + gr.count); t += 3) {
      const c = [src.index[t], src.index[t + 1], src.index[t + 2]]
      const x = c.map(X)
      if (x.every(v => v <= 0)) continue
      const poly: number[] = []
      for (let k = 0; k < 3; k++) {
        const a = k; const b = (k + 1) % 3
        if (x[a] >= 0) poly.push(keep(c[a]))
        if (x[a] * x[b] < 0) poly.push(cut(c[a], c[b]))
      }
      for (let k = 1; k + 1 < poly.length; k++) half.triangles.push(poly[0], poly[k], poly[k + 1])
    }
    half.groups.push({ start, count: half.triangles.length - start, material: gr.materialIndex ?? 0 })
  }
  return half
}

/** The separate parts of a surface, and the area of each. */
function parts (list: Array<{ positions: ArrayLike<number>, index: ArrayLike<number> }>) {
  const w = weldMeshes(list)
  const root = Uint32Array.from({ length: w.vertexCount }, (_, i) => i)
  const find = (i: number): number => { while (root[i] !== i) { root[i] = root[root[i]]; i = root[i] } return i }
  list.forEach(({ index }, m) => {
    for (let t = 0; t < index.length; t += 3) for (const k of [1, 2]) root[find(w.vertexMaps[m][index[t + k]])] = find(w.vertexMaps[m][index[t]])
  })
  const area = new Map<number, number>(); let total = 0
  const a = new Vector3(); const b = new Vector3(); const c = new Vector3()
  list.forEach(({ positions: at, index }, m) => {
    for (let t = 0; t < index.length; t += 3) {
      a.fromArray(at as number[], index[t] * 3); b.fromArray(at as number[], index[t + 1] * 3).sub(a); c.fromArray(at as number[], index[t + 2] * 3).sub(a)
      const s = b.cross(c).length() / 2; const r = find(w.vertexMaps[m][index[t]])
      area.set(r, (area.get(r) ?? 0) + s); total += s
    }
  })
  return { w, find, area, total }
}

/**
 * Removes small pieces that hung on the other half only: a hand reaching over the middle leaves its
 * fingertips on the kept side, joined to nothing. Loose parts that never touched the cut stay, and so do
 * small separate parts of which enough is on the kept side (a nose).
 */
function dropLeftovers (halves: Half[], originals: Source[]): void {
  const whole = parts(originals)
  const { w, find, area, total } = parts(halves.map(h => ({ positions: h.data.position.values, index: h.triangles })))
  const each = (f: (h: Half, hi: number, t: number, p: number) => void): void => {
    halves.forEach((h, hi) => { for (let t = 0; t < h.triangles.length; t += 3) f(h, hi, t, w.vertexMaps[hi][h.triangles[t]]) })
  }
  /** Pieces that touch the cut, with the area of the whole part each was cut from. */
  const cut = new Map<number, number>()
  each((h, hi, t, p) => {
    const at = h.data.position.values
    if ([0, 1, 2].some(k => at[h.triangles[t + k] * 3] === 0)) cut.set(find(p), whole.area.get(whole.find(whole.w.vertexMaps[hi][h.from[h.triangles[t]]])) ?? 0)
  })
  const gone = new Set([...area].filter(([r, s]) => cut.has(r) && s < LEFTOVER * total && s < OWN_SHARE * cut.get(r)!).map(([r]) => r))
  if (gone.size === 0) return
  halves.forEach((h, hi) => {
    const groups: Half['groups'] = []; const triangles: number[] = []
    for (const gr of h.groups) {
      const start = triangles.length
      for (let t = gr.start; t < gr.start + gr.count; t += 3) {
        if (!gone.has(find(w.vertexMaps[hi][h.triangles[t]]))) triangles.push(h.triangles[t], h.triangles[t + 1], h.triangles[t + 2])
      }
      groups.push({ ...gr, start, count: triangles.length - start })
    }
    h.triangles = triangles; h.groups = groups
    // Points no triangle uses any more are taken out as well.
    const to = new Map<number, number>()
    h.triangles = triangles.map(i => { let n = to.get(i); if (n === undefined) { n = to.size; to.set(i, n) } return n })
    for (const d of Object.values(h.data)) {
      const values = new Array<number>(to.size * d.size)
      for (const [i, n] of to) for (let k = 0; k < d.size; k++) values[n * d.size + k] = d.values[i * d.size + k]
      d.values = values
    }
    const { from } = h; h.from = []; for (const [i, n] of to) h.from[n] = from[i]
    h.count = to.size
  })
}

/**
 * How well the photo shows each side of the finished model: the surface it sees, by how squarely, with
 * the head counting most (`head` gives a point's weight). `made` is the model as generated, in the photo's
 * pose, with the same vertices as `posed`; `camera` points from it toward the camera.
 */
export function sidesSeen (made: Mesh[], posed: Mesh[], camera: [number, number, number], head: (y: number, z: number) => number): Record<Side, number> {
  const from = sources(made); const to = sources(posed)
  const view = new Vector3(...camera).normalize()
  const eps = sizeOf(from) * 0.002
  const seen = { left: 0, right: 0 }
  const trees = from.map(m => {
    const g = new BufferGeometry()
    g.setAttribute('position', new BufferAttribute(m.positions, 3)); g.setIndex(new BufferAttribute(m.index.slice(), 1))
    return new MeshBVH(g)
  })
  const a = new Vector3(); const b = new Vector3(); const c = new Vector3(); const n = new Vector3(); const ray = new Ray()
  from.forEach((m, mi) => {
    const q = to[mi].positions
    if (q.length !== m.positions.length) throw new Error('The posed model does not have the points of the original.')
    for (let t = 0; t + 2 < m.index.length; t += 3) {
      const [i, j, k] = [m.index[t] * 3, m.index[t + 1] * 3, m.index[t + 2] * 3]
      a.fromArray(m.positions, i); b.fromArray(m.positions, j); c.fromArray(m.positions, k)
      n.copy(b).sub(a).cross(ray.origin.copy(c).sub(a))
      const area = n.length() / 2
      if (area < 1e-14) continue
      const square = n.dot(view) / (2 * area)
      if (square < 0.15) continue
      ray.origin.copy(a).add(b).add(c).divideScalar(3).addScaledVector(n, eps / (2 * area))
      ray.direction.copy(view)
      if (trees.some(tree => tree.raycastFirst(ray, DoubleSide) !== null)) continue
      const x = (q[i] + q[j] + q[k]) / 3; const y = (q[i + 1] + q[j + 1] + q[k + 1]) / 3; const z = (q[i + 2] + q[j + 2] + q[k + 2]) / 3
      seen[x > 0 ? 'left' : 'right'] += area * square * square * head(y, z)
    }
  })
  return seen
}
