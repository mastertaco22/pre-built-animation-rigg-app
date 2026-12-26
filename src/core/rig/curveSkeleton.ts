import type { Vec3 } from '../types'

/**
 * Curve skeleton of a closed surface: the thin "stick figure" running through the middle of
 * the body, arms, legs, tail and head, as a tree of points with the body's thickness at each.
 *
 * Method (TEASAR, Sato et al. 2000, as used for neuron tracing):
 *  1. fill the model with voxels and measure, for every inside voxel, how far it is from the
 *     surface (the thickness map);
 *  2. start at the thickest point (the middle of the body);
 *  3. repeatedly take the inside voxel that is furthest away (walking inside the model) from
 *     everything traced so far, and trace the cheapest path back to the skeleton, where walking
 *     near the surface is expensive, so the path keeps to the middle of the limb;
 *  4. after each path, every voxel inside a ball around it (a bit bigger than the limb) is
 *     done, so the next path goes to a different limb;
 *  5. finally drop short twigs (bumps, spikes, fingers that are shorter than the part they
 *     grow from is thick).
 *
 * The result does not know what an arm or a leg is: the rig code interprets the tips.
 */

export interface SkelNode {
  p: Vec3
  /** Distance to the surface (local half-thickness), in model units. */
  r: number
  /** Index of the parent node (toward the root), -1 for the root. */
  parent: number
  children: number[]
}

export interface CurveSkeleton {
  /** Node 0 is the root: the thickest point of the model. */
  nodes: SkelNode[]
  /** Leaf nodes (ends of limbs, head, tail...). */
  tips: number[]
  /** Voxel size in model units. */
  cell: number
}

const PAD = 2

/** Binary min-heap of (key, value) pairs. */
class Heap {
  private keys = new Float64Array(1024)
  private vals = new Int32Array(1024)
  size = 0
  push (k: number, v: number): void {
    if (this.size === this.keys.length) {
      const nk = new Float64Array(this.size * 2); nk.set(this.keys); this.keys = nk
      const nv = new Int32Array(this.size * 2); nv.set(this.vals); this.vals = nv
    }
    let i = this.size++
    while (i > 0) {
      const p = (i - 1) >> 1
      if (this.keys[p] <= k) break
      this.keys[i] = this.keys[p]; this.vals[i] = this.vals[p]; i = p
    }
    this.keys[i] = k; this.vals[i] = v
  }

  /** Removes the smallest entry; returns its value (its key is left in `lastKey`). */
  lastKey = 0
  pop (): number {
    const top = this.vals[0]; this.lastKey = this.keys[0]
    const k = this.keys[--this.size]; const v = this.vals[this.size]
    let i = 0
    for (;;) {
      let c = 2 * i + 1
      if (c >= this.size) break
      if (c + 1 < this.size && this.keys[c + 1] < this.keys[c]) c++
      if (this.keys[c] >= k) break
      this.keys[i] = this.keys[c]; this.vals[i] = this.vals[c]; i = c
    }
    this.keys[i] = k; this.vals[i] = v
    return top
  }
}

/** Squared 1-D distance transform (Felzenszwalb & Huttenlocher), in place on `f` with stride. */
function dt1d (f: Float64Array, start: number, stride: number, n: number, d: Float64Array, v: Int32Array, z: Float64Array): void {
  let k = 0
  v[0] = 0; z[0] = -Infinity; z[1] = Infinity
  const sAt = (q: number, vk: number): number => ((f[start + q * stride] + q * q) - (f[start + vk * stride] + vk * vk)) / (2 * q - 2 * vk)
  for (let q = 1; q < n; q++) {
    let s = sAt(q, v[k])
    while (s <= z[k]) { k--; s = sAt(q, v[k]) }
    k++
    v[k] = q; z[k] = s; z[k + 1] = Infinity
  }
  k = 0
  for (let q = 0; q < n; q++) {
    while (z[k + 1] < q) k++
    const vk = v[k]
    d[q] = (q - vk) * (q - vk) + f[start + vk * stride]
  }
  for (let q = 0; q < n; q++) f[start + q * stride] = d[q]
}

export interface SkeletonOptions {
  /** Most voxels along the longest side of the model (default 110). */
  resolution?: number
  /** Most voxels in the whole grid (default 600 000). */
  maxVoxels?: number
}

export function curveSkeleton (positions: ArrayLike<number>, triangles: ArrayLike<number>, opts: SkeletonOptions = {}): CurveSkeleton {
  const res = opts.resolution ?? 110
  const budget = opts.maxVoxels ?? 6e5
  const min: Vec3 = [Infinity, Infinity, Infinity]
  const max: Vec3 = [-Infinity, -Infinity, -Infinity]
  for (let i = 0; i < positions.length; i += 3) {
    for (let k = 0; k < 3; k++) { const x = positions[i + k]; if (x < min[k]) min[k] = x; if (x > max[k]) max[k] = x }
  }
  const ext = Math.max(max[0] - min[0], max[1] - min[1], max[2] - min[2], 1e-9)
  // As fine as the voxel budget allows: a model with wide thin parts (wings) gets the same
  // detail on its legs as a compact one.
  const vol = Math.max(max[0] - min[0], ext * 0.02) * Math.max(max[1] - min[1], ext * 0.02) * Math.max(max[2] - min[2], ext * 0.02)
  const cell = Math.max(ext / res, Math.cbrt(vol / budget))
  const nx = Math.ceil((max[0] - min[0]) / cell) + 1 + 2 * PAD
  const ny = Math.ceil((max[1] - min[1]) / cell) + 1 + 2 * PAD
  const nz = Math.ceil((max[2] - min[2]) / cell) + 1 + 2 * PAD
  const nxy = nx * ny
  const N = nxy * nz
  const vox = (x: number, k: number): number => Math.floor((x - min[k]) / cell) + PAD

  // 1. Surface voxels, then a one-voxel thicker wall so small holes do not leak.
  const wall = new Uint8Array(N)
  const triCount = Math.floor(triangles.length / 3)
  for (let t = 0; t < triCount; t++) {
    const a = triangles[t * 3] * 3; const b = triangles[t * 3 + 1] * 3; const c = triangles[t * 3 + 2] * 3
    let longest = 0
    for (const [p, q] of [[a, b], [b, c], [c, a]]) {
      const dx = positions[p] - positions[q]; const dy = positions[p + 1] - positions[q + 1]; const dz = positions[p + 2] - positions[q + 2]
      longest = Math.max(longest, Math.sqrt(dx * dx + dy * dy + dz * dz))
    }
    const n = Math.min(400, Math.max(1, Math.ceil(longest / (cell * 0.5))))
    for (let i = 0; i <= n; i++) {
      for (let j = 0; j <= n - i; j++) {
        const u = i / n; const v = j / n
        const x = positions[a] + (positions[b] - positions[a]) * u + (positions[c] - positions[a]) * v
        const y = positions[a + 1] + (positions[b + 1] - positions[a + 1]) * u + (positions[c + 1] - positions[a + 1]) * v
        const z = positions[a + 2] + (positions[b + 2] - positions[a + 2]) * u + (positions[c + 2] - positions[a + 2]) * v
        wall[vox(x, 0) + nx * (vox(y, 1) + ny * vox(z, 2))] = 1
      }
    }
  }
  const thick = new Uint8Array(N)
  for (let i = 0; i < N; i++) {
    if (wall[i] === 0) continue
    thick[i] = 1
    for (const o of [1, -1, nx, -nx, nxy, -nxy]) { const j = i + o; if (j >= 0 && j < N) thick[j] = 1 }
  }

  // 2. Everything the outside cannot reach is inside.
  const outside = new Uint8Array(N)
  const queue = new Int32Array(N)
  let qh = 0; let qt = 0
  outside[0] = 1; queue[qt++] = 0
  while (qh < qt) {
    const i = queue[qh++]
    const x = i % nx; const y = Math.floor(i / nx) % ny; const z = Math.floor(i / nxy)
    if (x > 0 && outside[i - 1] === 0 && thick[i - 1] === 0) { outside[i - 1] = 1; queue[qt++] = i - 1 }
    if (x < nx - 1 && outside[i + 1] === 0 && thick[i + 1] === 0) { outside[i + 1] = 1; queue[qt++] = i + 1 }
    if (y > 0 && outside[i - nx] === 0 && thick[i - nx] === 0) { outside[i - nx] = 1; queue[qt++] = i - nx }
    if (y < ny - 1 && outside[i + nx] === 0 && thick[i + nx] === 0) { outside[i + nx] = 1; queue[qt++] = i + nx }
    if (z > 0 && outside[i - nxy] === 0 && thick[i - nxy] === 0) { outside[i - nxy] = 1; queue[qt++] = i - nxy }
    if (z < nz - 1 && outside[i + nxy] === 0 && thick[i + nxy] === 0) { outside[i + nxy] = 1; queue[qt++] = i + nxy }
  }

  // 3. Distance from the surface (squared, in voxels), separable exact transform.
  const dist = new Float64Array(N)
  for (let i = 0; i < N; i++) dist[i] = outside[i] === 1 ? 0 : 1e12
  const nmax = Math.max(nx, ny, nz)
  const d1 = new Float64Array(nmax); const v1 = new Int32Array(nmax); const z1 = new Float64Array(nmax + 1)
  for (let z = 0; z < nz; z++) for (let y = 0; y < ny; y++) dt1d(dist, nx * (y + ny * z), 1, nx, d1, v1, z1)
  for (let z = 0; z < nz; z++) for (let x = 0; x < nx; x++) dt1d(dist, x + nxy * z, nx, ny, d1, v1, z1)
  for (let y = 0; y < ny; y++) for (let x = 0; x < nx; x++) dt1d(dist, x + nx * y, nxy, nz, d1, v1, z1)
  let root = -1; let maxD = 0
  for (let i = 0; i < N; i++) { const d = Math.sqrt(dist[i]); dist[i] = d; if (outside[i] === 0 && d > maxD) { maxD = d; root = i } }
  if (root < 0) return { nodes: [{ p: [(min[0] + max[0]) / 2, (min[1] + max[1]) / 2, (min[2] + max[2]) / 2], r: 0, parent: -1, children: [] }], tips: [], cell }

  // 4. Shortest paths from the root: plain walking distance (which voxel is furthest), and a
  // penalized one that keeps paths away from the surface.
  const offs: number[] = []; const lens: number[] = []
  for (let dz = -1; dz <= 1; dz++) for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
    if (dx === 0 && dy === 0 && dz === 0) continue
    offs.push(dx + nx * dy + nxy * dz); lens.push(Math.sqrt(dx * dx + dy * dy + dz * dz))
  }
  const dijkstra = (penalized: boolean, parent: Int32Array | null): Float64Array => {
    const g = new Float64Array(N).fill(Infinity)
    const heap = new Heap()
    g[root] = 0; heap.push(0, root)
    while (heap.size > 0) {
      const i = heap.pop()
      if (heap.lastKey > g[i]) continue
      for (let k = 0; k < 26; k++) {
        const j = i + offs[k]
        if (outside[j] === 1) continue
        let w = lens[k]
        if (penalized) { const f = 1 - dist[j] / maxD; w *= 1 + 5000 * f ** 16 }
        const nd = g[i] + w
        if (nd < g[j]) { g[j] = nd; if (parent !== null) parent[j] = i; heap.push(nd, j) }
      }
    }
    return g
  }
  const walk = dijkstra(false, null)
  const via = new Int32Array(N).fill(-1)
  dijkstra(true, via)

  // 5. Trace paths to the furthest voxels left.
  const valid = new Uint8Array(N)
  const inside: number[] = []
  for (let i = 0; i < N; i++) if (outside[i] === 0 && Number.isFinite(walk[i])) { valid[i] = 1; inside.push(i) }
  const node = new Int32Array(N).fill(-1)
  const center = (i: number): Vec3 => {
    const x = i % nx; const y = Math.floor(i / nx) % ny; const z = Math.floor(i / nxy)
    return [min[0] + (x - PAD + 0.5) * cell, min[1] + (y - PAD + 0.5) * cell, min[2] + (z - PAD + 0.5) * cell]
  }
  const nodes: SkelNode[] = [{ p: center(root), r: dist[root] * cell, parent: -1, children: [] }]
  const vIdx: number[] = [root]
  node[root] = 0
  const invalidate = (i: number): void => {
    const rad = 1.6 * dist[i] + 2
    const R = Math.ceil(rad)
    const x0 = i % nx; const y0 = Math.floor(i / nx) % ny; const z0 = Math.floor(i / nxy)
    for (let dz = -R; dz <= R; dz++) {
      const z = z0 + dz; if (z < 0 || z >= nz) continue
      for (let dy = -R; dy <= R; dy++) {
        const y = y0 + dy; if (y < 0 || y >= ny) continue
        const r2 = rad * rad - dz * dz - dy * dy
        if (r2 < 0) continue
        const rx = Math.floor(Math.sqrt(r2))
        const base = nx * (y + ny * z)
        for (let x = Math.max(0, x0 - rx); x <= Math.min(nx - 1, x0 + rx); x++) valid[base + x] = 0
      }
    }
  }
  invalidate(root)
  for (let iter = 0; iter < 120; iter++) {
    let target = -1; let far = -1
    for (const i of inside) if (valid[i] === 1 && walk[i] > far) { far = walk[i]; target = i }
    if (target < 0) break
    const path: number[] = []
    let v = target
    while (v >= 0 && node[v] < 0) { path.push(v); v = via[v] }
    if (v < 0 || path.length === 0) { valid[target] = 0; continue }
    let parentNode = node[v]
    for (let k = path.length - 1; k >= 0; k--) {
      const i = path[k]
      const n = nodes.length
      nodes.push({ p: center(i), r: dist[i] * cell, parent: parentNode, children: [] })
      vIdx.push(i)
      nodes[parentNode].children.push(n)
      node[i] = n
      parentNode = n
    }
    for (const i of path) invalidate(i)
  }

  // 6. Drop twigs shorter than the part they grow from is thick (bumps, spikes, ridges), or
  // tiny next to the whole model (curls of hair, folds of cloth).
  let changed = true
  const removed = new Uint8Array(nodes.length)
  while (changed) {
    changed = false
    for (let n = 1; n < nodes.length; n++) {
      if (removed[n] === 1 || nodes[n].children.length > 0) continue
      // Walk up to the branching point.
      const twig: number[] = [n]
      let len = 0
      let m = n
      while (nodes[m].parent >= 0 && nodes[nodes[m].parent].children.length === 1 && nodes[m].parent !== 0) {
        len += dist3(nodes[m].p, nodes[nodes[m].parent].p)
        m = nodes[m].parent; twig.push(m)
      }
      const fork = nodes[m].parent
      if (fork < 0) continue
      len += dist3(nodes[m].p, nodes[fork].p)
      if (len < Math.max(nodes[fork].r * 1.1 + cell * 1.5, ext * 0.035)) {
        for (const t of twig) removed[t] = 1
        nodes[fork].children = nodes[fork].children.filter(c => c !== m)
        changed = true
      }
    }
  }
  // Re-index without the removed nodes.
  const map = new Int32Array(nodes.length).fill(-1)
  const kept: SkelNode[] = []
  nodes.forEach((nd, i) => { if (removed[i] === 0) { map[i] = kept.length; kept.push(nd) } })
  for (const nd of kept) {
    nd.parent = nd.parent >= 0 ? map[nd.parent] : -1
    nd.children = nd.children.map(c => map[c]).filter(c => c >= 0)
  }
  const tips = kept.map((nd, i) => (i > 0 && nd.children.length === 0 ? i : -1)).filter(i => i >= 0)
  return { nodes: kept, tips, cell }
}

function dist3 (a: Vec3, b: Vec3): number {
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2])
}

// ------------------------------------------------------------------------------- tree helpers

/** Nodes from `n` up to (and including) the root. */
export function pathToRoot (s: CurveSkeleton, n: number): number[] {
  const out: number[] = []
  for (let m = n; m >= 0; m = s.nodes[m].parent) out.push(m)
  return out
}

/** Lowest common ancestor of two nodes. */
export function commonAncestor (s: CurveSkeleton, a: number, b: number): number {
  const up = new Set(pathToRoot(s, a))
  for (let m = b; m >= 0; m = s.nodes[m].parent) if (up.has(m)) return m
  return 0
}

/** The path between two nodes (through their common ancestor), as node indices from a to b. */
export function pathBetween (s: CurveSkeleton, a: number, b: number): number[] {
  const c = commonAncestor(s, a, b)
  const pa = pathToRoot(s, a); const pb = pathToRoot(s, b)
  return [...pa.slice(0, pa.indexOf(c) + 1), ...pb.slice(0, pb.indexOf(c)).reverse()]
}

/** Positions along a node path, lightly smoothed (voxel paths zig-zag). */
export function smoothPath (s: CurveSkeleton, path: number[], window = 2): Vec3[] {
  const pts = path.map(n => s.nodes[n].p)
  return pts.map((_, i) => {
    const lo = Math.max(0, i - window); const hi = Math.min(pts.length - 1, i + window)
    const c: Vec3 = [0, 0, 0]
    for (let j = lo; j <= hi; j++) for (let k = 0; k < 3; k++) c[k] += pts[j][k]
    return c.map(x => x / (hi - lo + 1)) as Vec3
  })
}

/** Cumulative arc lengths along a polyline. */
export function arcLengths (pts: Vec3[]): number[] {
  const out = [0]
  for (let i = 1; i < pts.length; i++) out.push(out[i - 1] + dist3(pts[i - 1], pts[i]))
  return out
}

/** The point at arc length `t` along a polyline. */
export function pointAt (pts: Vec3[], t: number): Vec3 {
  const arc = arcLengths(pts)
  if (t <= 0) return pts[0]
  for (let i = 1; i < pts.length; i++) {
    if (arc[i] >= t) {
      const u = (t - arc[i - 1]) / Math.max(1e-12, arc[i] - arc[i - 1])
      return [0, 1, 2].map(k => pts[i - 1][k] + (pts[i][k] - pts[i - 1][k]) * u) as Vec3
    }
  }
  return pts[pts.length - 1]
}

export { dist3 }
