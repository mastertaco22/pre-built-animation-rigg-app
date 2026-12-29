import { BufferAttribute, BufferGeometry, DoubleSide, Matrix4, Ray, Sphere, Vector3, type Material, type Mesh, type Object3D, type SkinnedMesh } from 'three'
import { MeshBVH } from 'three-mesh-bvh'
import { weldMeshes } from '../util/weld'

/** One editable mesh of the model (one material). */
export interface Part { mesh: Mesh, material: Material, triStart: number, triCount: number, vertStart: number, vertCount: number }

export interface SurfaceHit { point: Vector3, normal: Vector3, tri: number, distance: number }

/**
 * The model's whole surface as it stands in the scene, across all its meshes: triangles are numbered
 * through all parts, and vertices that are split at texture seams are joined through `weld`.
 */
export class Surface {
  readonly parts: Part[] = []
  /** World position of each vertex (skeleton pose included). */
  readonly pos: Float32Array
  /** Triangle corners, as vertex numbers. */
  readonly index: Uint32Array
  readonly triPart: Uint16Array
  readonly triNormal: Float32Array
  readonly triArea: Float32Array
  /** Vertex number -> number of its point on the surface. */
  readonly weld: Uint32Array
  readonly points: Float32Array
  readonly triCount: number
  readonly diag: number
  readonly bvh: MeshBVH
  private neighbours: Int32Array | null = null

  constructor (meshes: Mesh[]) {
    const lists: Float32Array[] = []
    let verts = 0; let tris = 0
    const v = new Vector3()
    for (const mesh of meshes) {
      const g = mesh.geometry
      const n = g.getAttribute('position').count
      const p = new Float32Array(n * 3)
      for (let i = 0; i < n; i++) mesh.getVertexPosition(i, v).applyMatrix4(mesh.matrixWorld).toArray(p, i * 3)
      lists.push(p)
      const count = g.index!.count / 3
      this.parts.push({ mesh, material: mesh.material as Material, triStart: tris, triCount: count, vertStart: verts, vertCount: n })
      verts += n; tris += count
    }
    this.triCount = tris
    this.pos = new Float32Array(verts * 3)
    this.index = new Uint32Array(tris * 3)
    this.triPart = new Uint16Array(tris)
    this.parts.forEach((part, pi) => {
      this.pos.set(lists[pi], part.vertStart * 3)
      const idx = part.mesh.geometry.index!.array
      for (let i = 0; i < part.triCount * 3; i++) this.index[part.triStart * 3 + i] = idx[i] + part.vertStart
      this.triPart.fill(pi, part.triStart, part.triStart + part.triCount)
    })
    const w = weldMeshes([{ positions: this.pos, index: null }])
    this.weld = w.vertexMaps[0]
    this.points = w.positions

    this.triNormal = new Float32Array(tris * 3)
    this.triArea = new Float32Array(tris)
    const a = new Vector3(); const b = new Vector3(); const c = new Vector3()
    for (let t = 0; t < tris; t++) {
      this.corner(t, 0, a); this.corner(t, 1, b).sub(a); this.corner(t, 2, c).sub(a)
      b.cross(c)
      const l = b.length()
      this.triArea[t] = l / 2
      if (l > 0) b.divideScalar(l)
      b.toArray(this.triNormal, t * 3)
    }
    const g = new BufferGeometry()
    g.setAttribute('position', new BufferAttribute(this.pos, 3))
    g.setIndex(new BufferAttribute(this.index, 1))
    g.computeBoundingBox()
    this.diag = g.boundingBox!.min.distanceTo(g.boundingBox!.max) || 1
    // "indirect" keeps the triangles' order, so that hits name the model's own triangles.
    this.bvh = new MeshBVH(g, { indirect: true })
  }

  corner (t: number, c: number, out: Vector3): Vector3 { return out.fromArray(this.pos, this.index[t * 3 + c] * 3) }
  point (t: number, c: number): number { return this.weld[this.index[t * 3 + c]] }
  normal (t: number, out = new Vector3()): Vector3 { return out.fromArray(this.triNormal, t * 3) }
  centroid (t: number, out = new Vector3()): Vector3 {
    const i = this.index; const p = this.pos
    const a = i[t * 3] * 3; const b = i[t * 3 + 1] * 3; const c = i[t * 3 + 2] * 3
    return out.set((p[a] + p[b] + p[c]) / 3, (p[a + 1] + p[b + 1] + p[c + 1]) / 3, (p[a + 2] + p[b + 2] + p[c + 2]) / 3)
  }

  raycast (ray: Ray): SurfaceHit | null {
    const h = this.bvh.raycastFirst(ray, DoubleSide)
    if (h === null || h === undefined) return null
    const tri = h.faceIndex as number
    return { point: h.point.clone(), normal: this.normal(tri), tri, distance: h.distance }
  }

  /** Distances at which a ray passes through the surface, up to `far`; a hit on the edge between two triangles counts once. */
  crossings (ray: Ray, far: number): number[] {
    const d = this.bvh.raycast(ray, DoubleSide, 0, far).map(h => h.distance).sort((a, b) => a - b)
    return d.filter((x, i) => i === 0 || x - d[i - 1] > this.diag * 1e-5)
  }

  /** The surface point closest to `p`. */
  closest (p: Vector3): { point: Vector3, distance: number, tri: number } | null {
    const h = this.bvh.closestPointToPoint(p)
    return h === null ? null : { point: h.point, distance: h.distance, tri: h.faceIndex }
  }

  trianglesInSphere (center: Vector3, radius: number): number[] {
    const sphere = new Sphere(center, radius)
    const out: number[] = []
    this.bvh.shapecast({
      intersectsBounds: box => sphere.intersectsBox(box),
      intersectsTriangle: (tri, i) => { if (tri.intersectsSphere(sphere)) out.push(i); return false }
    })
    return out
  }

  /** For each triangle side (corner c to c+1), the triangle on its other side, or -1. */
  adjacency (): Int32Array {
    if (this.neighbours !== null) return this.neighbours
    const n = this.points.length / 3
    const sides = new Map<number, number>()
    const out = new Int32Array(this.triCount * 3).fill(-1)
    for (let t = 0; t < this.triCount; t++) for (let c = 0; c < 3; c++) sides.set(this.point(t, c) * n + this.point(t, (c + 1) % 3), t)
    for (let t = 0; t < this.triCount; t++) for (let c = 0; c < 3; c++) out[t * 3 + c] = sides.get(this.point(t, (c + 1) % 3) * n + this.point(t, c)) ?? -1
    this.neighbours = out
    return out
  }

  /** Splits the triangles for which `inside` is not 0 into connected pieces. */
  pieces (inside: Uint8Array): number[][] {
    const adj = this.adjacency()
    const seen = new Uint8Array(this.triCount)
    const out: number[][] = []
    for (let s = 0; s < this.triCount; s++) {
      if (inside[s] === 0 || seen[s] !== 0) continue
      const piece = [s]
      seen[s] = 1
      for (let i = 0; i < piece.length; i++) {
        for (let c = 0; c < 3; c++) {
          const o = adj[piece[i] * 3 + c]
          if (o >= 0 && inside[o] !== 0 && seen[o] === 0) { seen[o] = 1; piece.push(o) }
        }
      }
      out.push(piece)
    }
    return out
  }

  /**
   * The upright plane the model mirrors onto itself about best: x or z = `at`, with the share of the
   * surface (0..1) that has a counterpart on the other side.
   */
  mirrorPlane (): { axis: 0 | 2, at: number, share: number } {
    const n = this.points.length / 3
    const step = Math.max(1, Math.floor(n / 250))
    const p = new Vector3()
    const tol = this.diag * 0.02
    const score = (axis: 0 | 2, at: number): { cost: number, share: number } => {
      let cost = 0; let hits = 0; let total = 0
      for (let i = 0; i < n; i += step) {
        p.fromArray(this.points, i * 3)
        p.setComponent(axis, 2 * at - p.getComponent(axis))
        const d = this.bvh.closestPointToPoint(p, undefined, 0, tol * 2)?.distance ?? tol * 2
        cost += Math.min(d, tol * 2); total++
        if (d < tol) hits++
      }
      return { cost: cost / total, share: hits / total }
    }
    let best = { axis: 0 as 0 | 2, at: 0, share: 0, cost: Infinity }
    for (const axis of [0, 2] as const) {
      let lo = Infinity; let hi = -Infinity
      for (let i = axis; i < this.points.length; i += 3) { lo = Math.min(lo, this.points[i]); hi = Math.max(hi, this.points[i]) }
      const tryAt = (at: number): void => { const s = score(axis, at); if (s.cost < best.cost) best = { axis, at, ...s } }
      for (let f = 0.25; f <= 0.7501; f += 0.02) tryAt(lo + f * (hi - lo))
      if (best.axis === axis) { const at = best.at; for (let k = -5; k <= 5; k++) tryAt(at + k * 0.003 * (hi - lo)) }
    }
    return { axis: best.axis, at: best.at, share: best.share }
  }
}

/** The transform from a vertex's own coordinates to the scene (skeleton pose included). */
export function vertexMatrix (mesh: Mesh, vertex: number, out = new Matrix4()): Matrix4 {
  out.copy(mesh.matrixWorld)
  const s = mesh as SkinnedMesh
  if (!s.isSkinnedMesh) return out
  const at = (x: number, y: number, z: number): Vector3 => s.applyBoneTransform(vertex, new Vector3(x, y, z)) as Vector3
  const o = at(0, 0, 0); const x = at(1, 0, 0).sub(o); const y = at(0, 1, 0).sub(o); const z = at(0, 0, 1).sub(o)
  return out.multiply(new Matrix4().makeBasis(x, y, z).setPosition(o))
}

/**
 * Makes a model's meshes editable: every mesh gets its own indexed geometry with plain float
 * attributes, and a mesh with several materials becomes one mesh per material.
 */
export function editableMeshes (root: Object3D): Mesh[] {
  const found: Mesh[] = []
  root.traverse(o => {
    const m = o as Mesh
    if (m.isMesh && (m as any).isInstancedMesh !== true && (m as any).isBatchedMesh !== true && m.geometry.getAttribute('position') !== undefined) found.push(m)
  })
  const out: Mesh[] = []
  for (const m of found) {
    const g = plainGeometry(m.geometry)
    if (!Array.isArray(m.material)) { m.geometry = g; out.push(m); continue }
    const materials = m.material
    const groups = g.groups.filter(s => materials[s.materialIndex ?? 0] !== undefined)
    const used = [...new Set(groups.map(s => s.materialIndex ?? 0))]
    used.forEach((mi, k) => {
      const part = k === 0 ? m : m.clone(false)
      const idx = groups.filter(s => (s.materialIndex ?? 0) === mi).flatMap(s => Array.from(g.index!.array.slice(s.start, s.start + s.count)))
      part.geometry = keepUsed(g, idx)
      part.material = materials[mi]
      if (k > 0) { part.name = `${m.name}_${k}`; (m.parent ?? root).add(part) }
      out.push(part)
    })
  }
  root.updateMatrixWorld(true)
  root.traverse(o => { const s = o as SkinnedMesh; if (s.isSkinnedMesh) s.skeleton.update() })
  return out.filter(m => m.geometry.index!.count > 0)
}

function plainAttribute (a: BufferAttribute, floats: boolean): BufferAttribute {
  const out = floats ? new Float32Array(a.count * a.itemSize) : new Uint16Array(a.count * a.itemSize)
  for (let i = 0; i < a.count; i++) for (let c = 0; c < a.itemSize; c++) out[i * a.itemSize + c] = a.getComponent(i, c)
  return new BufferAttribute(out, a.itemSize)
}

function plainGeometry (src: BufferGeometry): BufferGeometry {
  const g = new BufferGeometry()
  g.name = src.name
  g.userData = src.userData
  for (const [k, a] of Object.entries(src.attributes)) g.setAttribute(k, plainAttribute(a as BufferAttribute, k !== 'skinIndex'))
  for (const [k, list] of Object.entries(src.morphAttributes)) {
    g.morphAttributes[k as 'position'] = (list as BufferAttribute[]).map(a => { const p = plainAttribute(a, true); p.name = a.name; return p })
  }
  g.morphTargetsRelative = src.morphTargetsRelative
  const n = src.index?.count ?? src.getAttribute('position').count
  const idx = new Uint32Array(n - n % 3)
  for (let i = 0; i < idx.length; i++) idx[i] = src.index?.getX(i) ?? i
  g.setIndex(new BufferAttribute(idx, 1))
  for (const s of src.groups) g.addGroup(s.start, Math.min(s.count, idx.length - s.start), s.materialIndex)
  return g
}

/** A new vertex, mixed from existing ones. */
export type Mix = Array<[vertex: number, weight: number]>

/**
 * A copy of `g` with only the vertices that `index` uses, followed by new vertices mixed from old ones.
 * In `index`, numbers from the old vertex count up mean the new vertices.
 */
export function keepUsed (g: BufferGeometry, index: number[], added: Mix[] = []): BufferGeometry {
  const old = g.getAttribute('position').count
  const map = new Int32Array(old).fill(-1)
  const from: number[] = []
  for (const i of index) if (i < old && map[i] < 0) { map[i] = from.length; from.push(i) }
  const total = from.length + added.length
  const out = new BufferGeometry()
  out.name = g.name
  out.userData = g.userData
  const copy = (a: BufferAttribute): BufferAttribute => {
    const s = a.itemSize
    const arr = new (a.array.constructor as Float32ArrayConstructor)(total * s)
    from.forEach((v, i) => { for (let c = 0; c < s; c++) arr[i * s + c] = a.array[v * s + c] })
    added.forEach((mix, i) => { for (let c = 0; c < s; c++) for (const [v, w] of mix) arr[(from.length + i) * s + c] += a.array[v * s + c] * w })
    const r = new BufferAttribute(arr, s)
    r.name = a.name
    return r
  }
  for (const [k, a] of Object.entries(g.attributes)) if (k !== 'skinIndex' && k !== 'skinWeight') out.setAttribute(k, copy(a as BufferAttribute))
  const si = g.getAttribute('skinIndex') as BufferAttribute | undefined
  const sw = g.getAttribute('skinWeight') as BufferAttribute | undefined
  if (si !== undefined && sw !== undefined) {
    const ni = new Uint16Array(total * 4); const nw = new Float32Array(total * 4)
    from.forEach((v, i) => { for (let c = 0; c < 4; c++) { ni[i * 4 + c] = si.array[v * 4 + c]; nw[i * 4 + c] = sw.array[v * 4 + c] } })
    added.forEach((mix, i) => {
      const sum = new Map<number, number>()
      for (const [v, w] of mix) for (let c = 0; c < 4; c++) sum.set(si.array[v * 4 + c], (sum.get(si.array[v * 4 + c]) ?? 0) + sw.array[v * 4 + c] * w)
      const top = [...sum].sort((a, b) => b[1] - a[1]).slice(0, 4)
      const all = top.reduce((s, [, w]) => s + w, 0) || 1
      top.forEach(([j, w], c) => { ni[(from.length + i) * 4 + c] = j; nw[(from.length + i) * 4 + c] = w / all })
    })
    out.setAttribute('skinIndex', new BufferAttribute(ni, 4))
    out.setAttribute('skinWeight', new BufferAttribute(nw, 4))
  }
  for (const [k, list] of Object.entries(g.morphAttributes)) out.morphAttributes[k as 'position'] = (list as BufferAttribute[]).map(copy)
  out.morphTargetsRelative = g.morphTargetsRelative
  out.setIndex(new BufferAttribute(Uint32Array.from(index, i => (i < old ? map[i] : from.length + i - old)), 1))
  return out
}
