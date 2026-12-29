import {
  BufferAttribute, Matrix3, Matrix4, Vector3,
  type AnimationClip, type BufferGeometry, type Material, type Mesh, type Object3D, type PerspectiveCamera, type Ray, type SkinnedMesh, type Texture
} from 'three'
import { GLTFExporter } from 'three/examples/jsm/exporters/GLTFExporter.js'
import { Raycaster, Vector2 } from 'three'
import { readAccessor, readGlb, writeGlb } from '../export/glb'
import { closeHole, edgeLoops, edgeWeights, type Cap } from './cap'
import { Surface, editableMeshes, keepUsed, vertexMatrix, type Mix, type SurfaceHit } from './Surface'
import { TextureLayer, type Pixels, type TileChange } from './TextureLayer'

/** Reads and shows pictures: a canvas in the app (ui/textureIO.ts). */
export interface TextureIO {
  read: (t: Texture) => Pixels | null
  /** Replaces the picture of these textures with one whose pixels can be shown with `show`. Returns the new textures. */
  adopt: (layer: Pixels, textures: Texture[]) => Texture[]
  show: (layer: TextureLayer, texture: Texture) => void
}

export type PaintTool = 'paint' | 'mirror' | 'clone' | 'picture' | 'soften'

export interface Brush {
  tool: PaintTool
  /** In scene units. */
  radius: number
  /** 0 = soft edge … 1 = hard edge. */
  hardness: number
  strength: number
  color: [number, number, number]
  /** Picture tool: the picture, and the circle of it (in its pixels) that fills the brush. */
  picture?: Pixels & { cx: number, cy: number, r: number, flip: boolean }
}

export interface RemoveReport { removed: number, added: number, closed: number, leftOpen: number }

interface Step {
  label: string
  shapes: Array<{ mesh: Mesh, before: BufferGeometry, after: BufferGeometry }>
  pictures: Array<{ layer: TextureLayer, tiles: TileChange[] }>
}

const MAP_KEYS = ['map', 'normalMap', 'roughnessMap', 'metalnessMap', 'aoMap', 'emissiveMap', 'bumpMap', 'specularMap', 'alphaMap'] as const
const MAX_STEPS = 60
/** Pixels around the painted areas of a texture that belong to the nearest area (they show at its edges). */
const GUTTER = 3

/** Editing one opened model: selecting and removing parts, and painting its texture. Changes the model in place, with undo. */
export class EditSession {
  readonly meshes: Mesh[]
  surface: Surface
  selected: Uint8Array
  private readonly layers = new Map<unknown, { layer: TextureLayer, textures: Texture[] } | null>()
  private readonly owners = new Map<TextureLayer, Int32Array>()
  private undoSteps: Step[] = []
  private redoSteps: Step[] = []
  private stroke: { brush: Brush, map: ((p: Vector3) => Vector3) | null, missed: number, painted: number, frame?: { right: Vector3, up: Vector3 } } | null = null
  private plane: ReturnType<Surface['mirrorPlane']> | null = null
  cloneFrom: { point: Vector3, normal: Vector3 } | null = null
  private savedAt: Step | null = null

  constructor (readonly root: Object3D, private readonly clips: AnimationClip[], private readonly io: TextureIO) {
    this.meshes = editableMeshes(root)
    if (this.meshes.length === 0) throw new Error('This model has no mesh that can be edited.')
    this.surface = new Surface(this.meshes)
    this.selected = new Uint8Array(this.surface.triCount)
  }

  /** Call after the model was moved in the scene. */
  refresh (): void {
    this.root.updateWorldMatrix(true, true)
    this.surface = new Surface(this.meshes)
    if (this.selected.length !== this.surface.triCount) this.selected = new Uint8Array(this.surface.triCount)
    this.owners.clear()
    this.plane = null
  }

  get canUndo (): boolean { return this.undoSteps.length > 0 }
  get canRedo (): boolean { return this.redoSteps.length > 0 }
  get changed (): boolean { return (this.undoSteps[this.undoSteps.length - 1] ?? null) !== this.savedAt }
  get selectedCount (): number { let n = 0; for (const s of this.selected) n += s; return n }

  // ------------------------------------------------------------------ selecting

  clearSelection (): void { this.selected.fill(0) }

  /** Adds (or takes away) the triangles around a point. */
  selectAround (hit: SurfaceHit, radius: number, on: boolean): void {
    const c = new Vector3()
    for (const t of this.surface.trianglesInSphere(hit.point, radius)) {
      if (t === hit.tri || this.surface.centroid(t, c).distanceTo(hit.point) <= radius) this.selected[t] = on ? 1 : 0
    }
    this.selected[hit.tri] = on ? 1 : 0
  }

  /**
   * Selects what lies inside a line drawn on the screen (points from -1 to 1): the part nearest to the
   * camera, right through to its back, but not what stands behind it (another leg, the far side of the body).
   */
  selectLasso (line: Array<[number, number]>, camera: PerspectiveCamera, on: boolean): number {
    if (line.length < 3) return 0
    const s = this.surface
    const rc = new Raycaster()
    const p = new Vector3(); const n = new Vector3()
    const xs = line.map(l => l[0]); const ys = line.map(l => l[1])
    const half = Math.tan(camera.fov * Math.PI / 360)
    // Circled width and height per unit of distance. A part is hardly deeper than it is wide or long.
    const extent = Math.max((Math.max(...xs) - Math.min(...xs)) * half * camera.aspect, (Math.max(...ys) - Math.min(...ys)) * half)

    /** 1 = belongs to the nearest part, 2 = inside the line, but behind something. */
    const kind = new Uint8Array(s.triCount)
    const seen = new Uint8Array(s.triCount)
    for (let t = 0; t < s.triCount; t++) {
      s.centroid(t, p)
      const q = p.clone().project(camera)
      if (q.z <= -1 || q.z >= 1 || !inPolygon(q.x, q.y, line)) continue
      rc.setFromCamera(new Vector2(q.x, q.y), camera)
      const far = p.distanceTo(rc.ray.origin)
      const before = s.crossings(rc.ray, far - s.diag * 1e-4)
      const first = before[0] ?? far
      kind[t] = before.length <= 1 && far - first < extent * first ? 1 : 2
      if (before.length === 0 && s.normal(t, n).dot(rc.ray.direction) < 0) seen[t] = 1
    }
    const near = kind.map(k => (k === 1 ? 1 : 0))
    const areaOf = (piece: number[]): number => piece.reduce((a, t) => a + s.triArea[t], 0)
    const depth = (t: number): number => s.centroid(t, p).distanceTo(camera.position)
    const pieces = s.pieces(near).filter(piece => piece.some(t => seen[t] !== 0)) // unseen: the far side of something else
    const main = pieces.reduce<number[]>((a, b) => (areaOf(b) > areaOf(a) ? b : a), [])
    const back = main.reduce((d, t) => Math.max(d, depth(t)), 0)
    let changed = 0
    const take = (piece: number[]): void => { for (const t of piece) { this.selected[t] = on ? 1 : 0; kind[t] = 0; changed++ } }
    // What lies wholly behind the main part and only peeks out past it stays.
    for (const piece of pieces) if (piece.reduce((d, t) => Math.min(d, depth(t)), Infinity) <= back) take(piece)
    // Hidden bits no deeper than the main part belong to it: a finger behind a finger, the inside of a fold.
    const limit = back * (1 + extent * 0.05)
    for (const piece of s.pieces(kind)) if (piece.every(t => depth(t) <= limit)) take(piece)
    return changed
  }

  // ------------------------------------------------------------------ removing a part

  /** Removes the selected triangles and closes the holes that this leaves. */
  removeSelected (): RemoveReport {
    const s = this.surface
    const cut = this.selected.slice()
    const total = cut.reduce((a, b) => a + b, 0)
    if (total === 0) return { removed: 0, added: 0, closed: 0, leftOpen: 0 }
    if (total === s.triCount) throw new Error('That is the whole model. Select only the part to remove.')
    this.tidyCut(cut)
    let removed = 0
    for (const c of cut) removed += c
    if (removed >= s.triCount) throw new Error('Nothing would be left of the model.')

    // The edge of the hole: sides of removed triangles whose other side stays.
    const N = s.points.length / 3
    const kept = new Map<number, number>()
    for (let t = 0; t < s.triCount; t++) if (cut[t] === 0) for (let c = 0; c < 3; c++) kept.set(s.point(t, c) * N + s.point(t, (c + 1) % 3), t)
    const edges: Array<[number, number]> = []
    for (let t = 0; t < s.triCount; t++) {
      if (cut[t] === 0) continue
      for (let c = 0; c < 3; c++) {
        const a = s.point(t, c); const b = s.point(t, (c + 1) % 3)
        if (a !== b && kept.has(b * N + a) && !kept.has(a * N + b)) edges.push([a, b])
      }
    }
    const { loops, open } = edgeLoops(edges)

    const points = s.points.slice()
    const moved = new Set<number>()
    for (const loop of loops) { smoothLoop(points, loop); loop.forEach(p => moved.add(p)) }
    const around = new Map<number, Set<number>>()
    const trisAt = new Map<number, number[]>()
    for (const p of moved) { around.set(p, new Set()); trisAt.set(p, []) }
    for (let t = 0; t < s.triCount; t++) {
      if (cut[t] !== 0) continue
      for (let c = 0; c < 3; c++) {
        const a = s.point(t, c)
        const set = around.get(a)
        if (set === undefined) continue
        set.add(s.point(t, (c + 1) % 3)); set.add(s.point(t, (c + 2) % 3))
        trisAt.get(a)!.push(t)
      }
    }
    const caps = loops.map(loop => closeHole(points, loop, p => around.get(p)!))

    // Each patch joins the mesh that has most of the hole's edge.
    const extra = new Map<number, { mixes: Mix[], world: number[], tris: number[] }>()
    let added = 0
    for (const cap of caps) {
      const votes = new Map<number, number>()
      cap.loop.forEach((a, i) => {
        const pi = s.triPart[kept.get(cap.loop[(i + 1) % cap.loop.length] * N + a)!]
        votes.set(pi, (votes.get(pi) ?? 0) + 1)
      })
      const pi = [...votes].sort((a, b) => b[1] - a[1])[0][0]
      const e = extra.get(pi) ?? { mixes: [], world: [], tris: [] }
      extra.set(pi, e)
      this.addPatch(cap, pi, cut, points, trisAt, e)
      added += cap.triangles.length / 3
    }

    const step: Step = { label: 'Remove part', shapes: [], pictures: [] }
    s.parts.forEach((part, pi) => {
      const g = part.mesh.geometry
      const idx: number[] = []
      const local = g.index!.array
      for (let t = 0; t < part.triCount; t++) if (cut[part.triStart + t] === 0) idx.push(local[t * 3], local[t * 3 + 1], local[t * 3 + 2])
      const e = extra.get(pi)
      const touchesEdge = idx.some(v => moved.has(s.weld[part.vertStart + v]))
      if (e === undefined && idx.length === part.triCount * 3 && !touchesEdge) return
      const from: number[] = []
      const seen = new Set<number>()
      for (const v of idx) if (!seen.has(v)) { seen.add(v); from.push(v) }
      const next = keepUsed(g, idx.concat(e?.tris.map(v => v + part.vertCount) ?? []), e?.mixes ?? [])
      if (next.index!.count === 0) { step.shapes.push({ mesh: part.mesh, before: g, after: next }); return }
      this.place(part.mesh, next, from.map(v => s.weld[part.vertStart + v]), points, moved, e?.world ?? [])
      step.shapes.push({ mesh: part.mesh, before: g, after: next })
    })
    for (const sh of step.shapes) this.swap(sh.mesh, sh.after)
    this.finishNormals(moved)
    step.pictures = this.takePictures()
    this.push(step)
    this.selected = new Uint8Array(0)
    this.refresh()
    return { removed, added, closed: caps.length, leftOpen: open > 0 ? 1 : 0 }
  }

  /** Evens out a ragged selection edge, and takes along small crumbs that would be left floating. */
  private tidyCut (cut: Uint8Array): void {
    const s = this.surface
    const adj = s.adjacency()
    for (let round = 0; round < 4; round++) {
      let more = 0
      const add: number[] = []
      for (let t = 0; t < s.triCount; t++) {
        if (cut[t] !== 0) continue
        let n = 0
        for (let c = 0; c < 3; c++) { const o = adj[t * 3 + c]; if (o >= 0 && cut[o] !== 0) n++ }
        if (n >= 2) add.push(t)
      }
      for (const t of add) { cut[t] = 1; more++ }
      if (more === 0) break
    }
    const rest = cut.map(c => 1 - c)
    let area = 0; let cutArea = 0
    for (let t = 0; t < s.triCount; t++) { area += s.triArea[t]; if (cut[t] !== 0) cutArea += s.triArea[t] }
    for (const piece of s.pieces(rest)) {
      const a = piece.reduce((x, t) => x + s.triArea[t], 0)
      if (a > Math.min(area * 0.01, cutArea * 0.25)) continue
      if (piece.some(t => [0, 1, 2].some(c => { const o = adj[t * 3 + c]; return o >= 0 && cut[o] !== 0 }))) for (const t of piece) cut[t] = 1
    }
  }

  /** Adds a patch's vertices and triangles to `e`, and paints a place for it in the texture. */
  private addPatch (cap: Cap, pi: number, cut: Uint8Array, points: Float32Array, trisAt: Map<number, number[]>, e: { mixes: Mix[], world: number[], tris: number[] }): void {
    const s = this.surface
    const part = s.parts[pi]
    const n = cap.loop.length
    // A vertex of this mesh at each edge point (or at the closest one that has one).
    const own = cap.loop.map(p => {
      for (const t of trisAt.get(p) ?? []) if (s.triPart[t] === pi) for (let c = 0; c < 3; c++) if (s.point(t, c) === p) return s.index[t * 3 + c] - part.vertStart
      return -1
    })
    const source = own.map((v, i) => { for (let d = 0; v < 0; d++) v = Math.max(own[(i + d) % n], own[(i - d % n + n) % n]); return v })
    const base = e.mixes.length
    const count = cap.disc.length / 2
    for (let i = 0; i < count; i++) {
      if (i < n) { e.mixes.push([[source[i], 1]]); e.world.push(points[cap.loop[i] * 3], points[cap.loop[i] * 3 + 1], points[cap.loop[i] * 3 + 2]); continue }
      const w = edgeWeights(n, cap.disc[i * 2], cap.disc[i * 2 + 1])
      const mix = new Map<number, number>()
      w.forEach((x, k) => mix.set(source[k], (mix.get(source[k]) ?? 0) + x))
      e.mixes.push([...mix])
      e.world.push(cap.inner[(i - n) * 3], cap.inner[(i - n) * 3 + 1], cap.inner[(i - n) * 3 + 2])
    }
    for (const c of cap.triangles) e.tris.push(base + c)
    this.patchTexture(cap, pi, cut, points, trisAt, base)
  }

  /** Texture coordinates of new vertices, set once their geometry exists: part -> [first vertex, channel, u v …]. */
  private pendingUv: Array<{ mesh: Mesh, first: number, channel: string, uv: number[] }> = []

  /**
   * The patch gets its own free square in the texture, filled with the colours along the hole's edge.
   * Without a free square it takes the colour of one edge point.
   */
  private patchTexture (cap: Cap, pi: number, cut: Uint8Array, points: Float32Array, trisAt: Map<number, number[]>, first: number): void {
    const s = this.surface
    const mesh = s.parts[pi].mesh
    const material = s.parts[pi].material as any
    const layers = new Map<TextureLayer, string>()
    for (const key of MAP_KEYS) { const l = this.layerOf(material, key); if (l !== null) layers.set(l, key) }
    const main = [...layers.keys()][0]
    if (main === undefined) return
    const channel = channelOf(main.texture)
    if (mesh.geometry.getAttribute(channel) === undefined) return

    // Where to read the colours: just inside the triangles that stay, next to each edge point.
    const n = cap.loop.length
    const readAt = (l: TextureLayer): number[][] => {
      const out: Array<number[] | null> = cap.loop.map(p => {
        const sum = [0, 0, 0]; let k = 0
        for (const t of trisAt.get(p) ?? []) {
          if (s.triPart[t] !== pi) continue
          const c = [0, 1, 2].find(i => s.point(t, i) === p)!
          const b = [0.2, 0.2, 0.2]; b[c] = 0.6
          const [x, y] = this.uvPixel(l, t, b)
          const q = l.sample(x, y, [0, 0, 0])
          for (let i = 0; i < 3; i++) sum[i] += q[i]
          k++
        }
        return k > 0 ? sum.map(v => v / k) : null
      })
      const known = out.find(o => o !== null) ?? [128, 128, 128]
      return out.map((o, i) => { for (let d = 0; o === null && d < n; d++) o = out[(i + d) % n]; return o ?? known })
    }
    const area = (() => { // texture pixels per scene unit around the hole
      let px = 0; let world = 0
      for (const p of cap.loop) for (const t of trisAt.get(p) ?? []) if (s.triPart[t] === pi) { px += this.pixelArea(main, t); world += s.triArea[t] }
      return world > 0 ? Math.sqrt(px / world) : 0
    })()
    const mid = new Vector3()
    for (const p of cap.loop) mid.x += points[p * 3] / n, mid.y += points[p * 3 + 1] / n, mid.z += points[p * 3 + 2] / n
    let radius = 0
    for (const p of cap.loop) radius += Math.hypot(points[p * 3] - mid.x, points[p * 3 + 1] - mid.y, points[p * 3 + 2] - mid.z) / n
    const want = Math.max(16, Math.min(main.width / 4, Math.ceil(radius * area * 2.4)))
    const square = this.freeSquare(main, cut, want + 8)
    const uv: number[] = []
    const count = cap.disc.length / 2
    if (square === null || square.size < 14) {
      const t = (trisAt.get(cap.loop[0]) ?? []).find(x => s.triPart[x] === pi)
      const [x, y] = t !== undefined ? this.uvPixel(main, t, [1 / 3, 1 / 3, 1 / 3]) : [0, 0]
      for (let i = 0; i < count; i++) uv.push(...main.toUv(x, y))
    } else {
      const r = (square.size - 1) / 2 - 3
      const cx = square.x + (square.size - 1) / 2; const cy = square.y + (square.size - 1) / 2
      for (let i = 0; i < count; i++) uv.push(...main.toUv(cx + cap.disc[i * 2] * r, cy + cap.disc[i * 2 + 1] * r))
      for (const [l, key] of layers) {
        if (channelOf(l.texture) !== channel) continue
        const colors = key === 'normalMap' ? null : readAt(l)
        const kx = l.width / main.width; const ky = l.height / main.height
        for (let y = Math.floor(square.y * ky); y < Math.ceil((square.y + square.size) * ky) && y < l.height; y++) {
          for (let x = Math.floor(square.x * kx); x < Math.ceil((square.x + square.size) * kx) && x < l.width; x++) {
            if (colors === null) { l.set(x, y, 128, 128, 255, 255); continue }
            const w = edgeWeights(n, ((x + 0.5) / kx - 0.5 - cx) / r, ((y + 0.5) / ky - 0.5 - cy) / r)
            let R = 0; let G = 0; let B = 0
            for (let i = 0; i < n; i++) { R += colors[i][0] * w[i]; G += colors[i][1] * w[i]; B += colors[i][2] * w[i] }
            l.set(x, y, R, G, B, 255)
          }
        }
      }
    }
    this.pendingUv.push({ mesh, first, channel, uv })
  }

  /** The best-fitting unused square of a texture: `want` pixels, or the largest there is. */
  private freeSquare (l: TextureLayer, cut: Uint8Array, want: number): { x: number, y: number, size: number } | null {
    const CELL = 4
    const own = this.owner(l, cut)
    const w = Math.floor(l.width / CELL); const h = Math.floor(l.height / CELL)
    const free = new Uint8Array(w * h).fill(1)
    for (let y = 0; y < h * CELL; y++) for (let x = 0; x < w * CELL; x++) if (own[y * l.width + x] !== 0) free[Math.floor(y / CELL) * w + Math.floor(x / CELL)] = 0
    for (const r of this.takenSquares) if (r.layer === l) for (let y = Math.floor(r.y / CELL); y <= (r.y + r.size) / CELL && y < h; y++) for (let x = Math.floor(r.x / CELL); x <= (r.x + r.size) / CELL && x < w; x++) free[y * w + x] = 0
    const need = Math.ceil(want / CELL)
    const size = new Uint16Array(w * h)
    let best = 0; let bx = 0; let by = 0
    for (let y = 0; y < h && best < need; y++) {
      for (let x = 0; x < w; x++) {
        const i = y * w + x
        if (free[i] === 0) continue
        size[i] = x === 0 || y === 0 ? 1 : 1 + Math.min(size[i - 1], size[i - w], size[i - w - 1])
        if (size[i] > best) { best = size[i]; bx = x; by = y; if (best >= need) break }
      }
    }
    if (best === 0) return null
    const out = { x: (bx - best + 1) * CELL, y: (by - best + 1) * CELL, size: best * CELL }
    this.takenSquares.push({ layer: l, ...out })
    return out
  }

  private takenSquares: Array<{ layer: TextureLayer, x: number, y: number, size: number }> = []

  /** Puts moved and new vertices in place, in the mesh's own coordinates. */
  private place (mesh: Mesh, g: BufferGeometry, welds: number[], points: Float32Array, moved: Set<number>, world: number[]): void {
    const old = mesh.geometry
    mesh.geometry = g // vertexMatrix reads the new vertices' bones
    const pos = g.getAttribute('position') as BufferAttribute
    const m = new Matrix4()
    const v = new Vector3()
    const put = (i: number): void => { v.applyMatrix4(vertexMatrix(mesh, i, m).invert()).toArray(pos.array, i * 3) }
    welds.forEach((p, i) => { if (moved.has(p)) { v.fromArray(points, p * 3); put(i) } })
    for (let i = 0; i < world.length / 3; i++) { v.fromArray(world, i * 3); put(welds.length + i) }
    for (const u of this.pendingUv) {
      if (u.mesh !== mesh) continue
      ;(g.getAttribute(u.channel) as BufferAttribute).array.set(u.uv, (welds.length + u.first) * 2)
    }
    this.pendingUv = this.pendingUv.filter(u => u.mesh !== mesh)
    this.fresh.push({ mesh, from: welds.length })
    mesh.geometry = old
  }

  private fresh: Array<{ mesh: Mesh, from: number }> = []

  /** Smooth shading across the patch and its edge (only for models that have normals). */
  private finishNormals (moved: Set<number>): void {
    this.root.updateWorldMatrix(true, true)
    const s = new Surface(this.meshes)
    const first = new Map(this.fresh.map(f => [f.mesh, f.from]))
    this.fresh = []; this.takenSquares = []
    // Points to redo: those with a new vertex (the edge has both old and new ones).
    const redo = new Set<number>()
    for (const part of s.parts) { const f = first.get(part.mesh); if (f !== undefined) for (let i = f; i < part.vertCount; i++) redo.add(s.weld[part.vertStart + i]) }
    if (redo.size === 0 || moved.size === 0) return
    const sum = new Map<number, Vector3>()
    const n = new Vector3()
    for (let t = 0; t < s.triCount; t++) {
      for (let c = 0; c < 3; c++) {
        const p = s.point(t, c)
        if (!redo.has(p)) continue
        const v = sum.get(p) ?? new Vector3()
        sum.set(p, v.addScaledVector(s.normal(t, n), s.triArea[t]))
      }
    }
    const m = new Matrix4()
    for (const part of s.parts) {
      const nor = part.mesh.geometry.getAttribute('normal') as BufferAttribute | undefined
      if (nor === undefined) continue
      for (let i = 0; i < part.vertCount; i++) {
        const w = sum.get(s.weld[part.vertStart + i])
        if (w === undefined || w.lengthSq() === 0) continue
        // Normals go back through the transposed matrix.
        n.copy(w).applyMatrix3(new Matrix3().setFromMatrix4(vertexMatrix(part.mesh, i, m)).transpose()).normalize().toArray(nor.array, i * 3)
      }
      nor.needsUpdate = true
    }
  }

  // ------------------------------------------------------------------ texture

  /** The picture behind a material's map, ready to change; null when there is none. */
  layerOf (material: Material, key: typeof MAP_KEYS[number] = 'map'): TextureLayer | null {
    const tex = (material as any)[key] as Texture | null | undefined
    if (tex === null || tex === undefined) return null
    const known = this.layers.get(tex.source)
    if (known !== undefined) return known?.layer ?? null
    const pixels = this.io.read(tex)
    if (pixels === null) { this.layers.set(tex.source, null); return null }
    const slots: Array<{ mat: any, key: string, tex: Texture }> = []
    for (const mat of new Set(this.meshes.map(m => m.material as any))) for (const k of MAP_KEYS) if (mat[k]?.source === tex.source) slots.push({ mat, key: k, tex: mat[k] })
    const next = this.io.adopt(pixels, slots.map(s => s.tex))
    slots.forEach((s, i) => { s.mat[s.key] = next[i]; s.mat.needsUpdate = true })
    const mine = next[slots.findIndex(s => s.mat === material && s.key === key)]
    const entry = { layer: new TextureLayer(pixels, mine), textures: next }
    for (const t of next) this.layers.set(t.source, entry)
    return entry.layer
  }

  /** Every picture that can be painted (after this, painting reaches all of them). */
  paintable (): boolean { return this.surface.parts.some(p => this.partLayer(p) !== null) }

  /** True when many triangles use the same pixels (a colour palette, mirrored halves): paint then shows in several places. */
  sharedTexture (): boolean {
    const s = this.surface
    let bad = 0; let total = 0
    for (const part of s.parts) {
      const l = this.partLayer(part)
      if (l === null) continue
      const own = this.owner(l)
      for (let t = part.triStart; t < part.triStart + part.triCount; t++) {
        total += s.triArea[t]
        const [x, y] = this.uvPixel(l, t, [1 / 3, 1 / 3, 1 / 3])
        const o = own[mod(Math.round(y), l.height) * l.width + mod(Math.round(x), l.width)] - 1
        // Its middle shows another triangle that is somewhere else on the model.
        if (o >= 0 && o !== t && s.centroid(t, this.v0).distanceTo(s.centroid(o, this.v1)) > s.diag * 0.05) bad += s.triArea[t]
      }
    }
    return total > 0 && bad / total > 0.1
  }

  private partLayer (p: { mesh: Mesh, material: Material }): TextureLayer | null {
    const l = this.layerOf(p.material)
    return l !== null && p.mesh.geometry.getAttribute(channelOf(l.texture)) !== undefined ? l : null
  }

  private layerAt (tri: number): TextureLayer | null { return this.partLayer(this.surface.parts[this.surface.triPart[tri]]) }

  /** Pixel positions of a triangle's corners: x0 y0 x1 y1 x2 y2. */
  private trianglePixels (l: TextureLayer, t: number, out: Float64Array): Float64Array {
    const s = this.surface
    const part = s.parts[s.triPart[t]]
    const uv = part.mesh.geometry.getAttribute(channelOf(l.texture)).array
    for (let c = 0; c < 3; c++) {
      const v = s.index[t * 3 + c] - part.vertStart
      const [x, y] = l.toPixel(uv[v * 2], uv[v * 2 + 1])
      out[c * 2] = x; out[c * 2 + 1] = y
    }
    return out
  }

  private uvPixel (l: TextureLayer, t: number, b: number[]): [number, number] {
    const p = this.trianglePixels(l, t, this.tp2)
    return [b[0] * p[0] + b[1] * p[2] + b[2] * p[4], b[0] * p[1] + b[1] * p[3] + b[2] * p[5]]
  }

  private pixelArea (l: TextureLayer, t: number): number {
    const p = this.trianglePixels(l, t, this.tp2)
    return Math.abs((p[2] - p[0]) * (p[5] - p[1]) - (p[4] - p[0]) * (p[3] - p[1])) / 2
  }

  private readonly tp = new Float64Array(6)
  private readonly tp2 = new Float64Array(6)

  /** Which triangle (+1) each pixel shows, a few pixels around the painted areas included; 0 = unused. */
  private owner (l: TextureLayer, skip?: Uint8Array): Int32Array {
    const known = skip === undefined ? this.owners.get(l) : undefined
    if (known !== undefined) return known
    const W = l.width; const H = l.height
    const own = new Int32Array(W * H)
    const s = this.surface
    for (const part of s.parts) {
      if (!MAP_KEYS.some(k => { const t = (part.material as any)[k] as Texture | null; return t != null && t.source === l.texture.source })) continue
      if (part.mesh.geometry.getAttribute(channelOf(l.texture)) === undefined) continue
      for (let t = part.triStart; t < part.triStart + part.triCount; t++) {
        if (skip !== undefined && skip[t] !== 0) continue
        eachPixel(this.trianglePixels(l, t, this.tp), 0, (x, y, b0, b1, b2) => {
          if (b0 >= -1e-6 && b1 >= -1e-6 && b2 >= -1e-6) own[mod(y, H) * W + mod(x, W)] = t + 1
        })
      }
    }
    for (let g = 0; g < GUTTER; g++) {
      const from = own.slice()
      for (let y = 0; y < H; y++) {
        for (let x = 0; x < W; x++) {
          const i = y * W + x
          if (from[i] !== 0) continue
          own[i] = (x > 0 ? from[i - 1] : 0) || (x < W - 1 ? from[i + 1] : 0) || (y > 0 ? from[i - W] : 0) || (y < H - 1 ? from[i + W] : 0)
        }
      }
    }
    if (skip === undefined) this.owners.set(l, own)
    return own
  }

  /** The texture's colour at a point of the model. */
  pickColor (hit: SurfaceHit): [number, number, number] | null {
    const l = this.layerAt(hit.tri)
    if (l === null) return null
    const [x, y] = this.uvPixel(l, hit.tri, this.bary(hit.tri, hit.point))
    return l.sample(x, y, [0, 0, 0]).map(Math.round) as [number, number, number]
  }

  private readonly v0 = new Vector3(); private readonly v1 = new Vector3(); private readonly v2 = new Vector3()

  private bary (t: number, p: Vector3): number[] {
    const s = this.surface
    const a = s.corner(t, 0, this.v0); const b = s.corner(t, 1, this.v1).sub(a); const c = s.corner(t, 2, this.v2).sub(a)
    const x = p.x - a.x; const y = p.y - a.y; const z = p.z - a.z
    const bb = b.dot(b); const bc = b.dot(c); const cc = c.dot(c)
    const xb = x * b.x + y * b.y + z * b.z; const xc = x * c.x + y * c.y + z * c.z
    const d = bb * cc - bc * bc
    if (d <= 0) return [1, 0, 0]
    const u = Math.max(0, Math.min(1, (cc * xb - bc * xc) / d)); const w = Math.max(0, Math.min(1 - u, (bb * xc - bc * xb) / d))
    return [1 - u - w, u, w]
  }

  get mirror (): { axis: 0 | 2, at: number, share: number } { return (this.plane ??= this.surface.mirrorPlane()) }

  /** Starts a brush stroke at `hit`. `frame`: the camera's right and up, which way round a picture goes on. */
  beginStroke (brush: Brush, hit: SurfaceHit, frame?: { right: Vector3, up: Vector3 }): void {
    this.endStroke()
    let map: ((p: Vector3) => Vector3) | null = null
    if (brush.tool === 'mirror') {
      const { axis, at } = this.mirror
      map = p => p.clone().setComponent(axis, 2 * at - p.getComponent(axis))
    } else if (brush.tool === 'clone') {
      if (this.cloneFrom === null) throw new Error('First pick the place to copy from.')
      const { point, normal } = this.cloneFrom
      const start = hit.point.clone()
      const turn = turnBetween(hit.normal, normal)
      map = p => p.clone().sub(start).applyMatrix3(turn).add(point)
    }
    this.stroke = { brush, map, missed: 0, painted: 0, frame }
    this.dab(hit)
  }

  /** Paints around `hit` (part of a stroke). */
  dab (hit: SurfaceHit): void {
    const st = this.stroke
    if (st === null) return
    const { brush, map } = st
    const s = this.surface
    const C = hit.point; const R = brush.radius
    const col = [0, 0, 0]
    const p = new Vector3()
    // A picture lies flat on the surface at the point clicked, the way up the camera sees it.
    let right: Vector3 | null = null; let up: Vector3 | null = null
    if (brush.tool === 'picture' && st.frame !== undefined) {
      right = st.frame.right.clone().addScaledVector(hit.normal, -st.frame.right.dot(hit.normal)).normalize()
      up = hit.normal.clone().cross(right).normalize()
      if (up.dot(st.frame.up) < 0) up.negate()
    }
    const near = s.trianglesInSphere(C, R).filter(t => (s.triNormal[t * 3] * hit.normal.x + s.triNormal[t * 3 + 1] * hit.normal.y + s.triNormal[t * 3 + 2] * hit.normal.z) > 0.15)
    const each = (fn: (l: TextureLayer, x: number, y: number, alpha: number) => void): void => {
      for (const t of near) {
        const l = this.layerAt(t)
        if (l === null) continue
        const own = this.owner(l)
        const a = s.corner(t, 0, new Vector3()); const b = s.corner(t, 1, new Vector3()); const c = s.corner(t, 2, new Vector3())
        eachPixel(this.trianglePixels(l, t, this.tp), GUTTER, (px, py, b0, b1, b2) => {
          const x = mod(px, l.width); const y = mod(py, l.height)
          if (b0 < -1e-6 || b1 < -1e-6 || b2 < -1e-6) {
            if (own[y * l.width + x] !== t + 1) return
            b0 = Math.max(0, b0); b1 = Math.max(0, b1); b2 = Math.max(0, b2)
            const sum = b0 + b1 + b2; b0 /= sum; b1 /= sum; b2 /= sum
          }
          p.set(a.x * b0 + b.x * b1 + c.x * b2, a.y * b0 + b.y * b1 + c.y * b2, a.z * b0 + b.z * b1 + c.z * b2)
          const d = p.distanceTo(C) / R
          if (d >= 1) return
          const edge = Math.min(0.98, brush.hardness)
          const f = d <= edge ? 1 : (1 - (d - edge) / (1 - edge))
          fn(l, x, y, f * f * (3 - 2 * f) * brush.strength)
        })
      }
    }

    if (brush.tool === 'soften') {
      // Towards the average colour under the brush.
      const mean = [0, 0, 0]; let w = 0
      each((l, x, y, a) => { const o = (y * l.width + x) * 4; for (let i = 0; i < 3; i++) mean[i] += l.data[o + i] * a; w += a })
      if (w === 0) return
      each((l, x, y, a) => {
        const o = (y * l.width + x) * 4; const k = a * 0.25
        l.set(x, y, l.data[o] + (mean[0] / w - l.data[o]) * k, l.data[o + 1] + (mean[1] / w - l.data[o + 1]) * k, l.data[o + 2] + (mean[2] / w - l.data[o + 2]) * k)
        st.painted++
      })
      return
    }

    each((l, x, y, alpha) => {
      const tile = l.touch(x, y)
      const i = (y - tile.y) * tile.w + x - tile.x
      if (alpha <= tile.amount[i]) return
      if (brush.tool === 'paint') { col[0] = brush.color[0]; col[1] = brush.color[1]; col[2] = brush.color[2] } else if (brush.tool === 'picture') {
        const pic = brush.picture
        if (pic === undefined || right === null || up === null) return
        p.sub(C)
        const u = p.dot(right) / R * (pic.flip ? -1 : 1); const v = -p.dot(up) / R
        const a = readPicture(pic, pic.cx + u * pic.r, pic.cy + v * pic.r, col)
        if (a === 0) return
        alpha *= a
        if (alpha <= tile.amount[i]) return
      } else if (map !== null) {
        tile.source ??= new Uint8ClampedArray(tile.w * tile.h * 4)
        const src = tile.source
        if (src[i * 4 + 3] === 0) {
          const q = s.closest(map(p))
          const from = q !== null && q.distance < Math.max(R * 0.5, s.diag * 0.02) ? this.layerAt(q.tri) : null
          if (q === null || from === null) { src[i * 4 + 3] = 1 } else {
            const [sx, sy] = this.uvPixel(from, q.tri, this.bary(q.tri, q.point))
            const c = from.sample(sx, sy, col, true)
            src[i * 4] = c[0]; src[i * 4 + 1] = c[1]; src[i * 4 + 2] = c[2]; src[i * 4 + 3] = 255
          }
        }
        if (src[i * 4 + 3] !== 255) { st.missed++; return }
        col[0] = src[i * 4]; col[1] = src[i * 4 + 1]; col[2] = src[i * 4 + 2]
      }
      tile.amount[i] = alpha
      const b = tile.before
      l.set(x, y, b[i * 4] + (col[0] - b[i * 4]) * alpha, b[i * 4 + 1] + (col[1] - b[i * 4 + 1]) * alpha, b[i * 4 + 2] + (col[2] - b[i * 4 + 2]) * alpha)
      st.painted++
    })
  }

  /** Ends the stroke. `missed` is the share of the brushed pixels with nothing to copy from. */
  endStroke (): { painted: number, missed: number } {
    const st = this.stroke
    this.stroke = null
    if (st === null) return { painted: 0, missed: 0 }
    const pictures = this.takePictures()
    if (pictures.length > 0) this.push({ label: 'Paint', shapes: [], pictures })
    return { painted: st.painted, missed: st.missed / Math.max(1, st.missed + st.painted) }
  }

  /** Sends changed pixels to the screen. */
  show (): void {
    for (const e of new Set(this.layers.values())) {
      if (e === null || e.layer.dirty === null) continue
      this.io.show(e.layer, e.layer.texture)
      e.textures.forEach(t => { t.needsUpdate = true })
      e.layer.dirty = null
    }
  }

  // ------------------------------------------------------------------ undo

  private takePictures (): Step['pictures'] {
    return [...new Set(this.layers.values())].flatMap(e => {
      if (e === null) return []
      const tiles = e.layer.takeChanges()
      return tiles.length > 0 ? [{ layer: e.layer, tiles }] : []
    })
  }

  private push (step: Step): void {
    this.undoSteps.push(step)
    if (this.undoSteps.length > MAX_STEPS) this.undoSteps.shift()
    this.redoSteps = []
  }

  undo (): boolean {
    this.endStroke()
    const step = this.undoSteps.pop()
    if (step === undefined) return false
    this.redoSteps.push(step)
    this.apply(step, 'before')
    return true
  }

  redo (): boolean {
    const step = this.redoSteps.pop()
    if (step === undefined) return false
    this.undoSteps.push(step)
    this.apply(step, 'after')
    return true
  }

  private apply (step: Step, which: 'before' | 'after'): void {
    for (const p of step.pictures) for (const t of p.tiles) p.layer.put(t, which)
    if (step.shapes.length > 0) {
      for (const s of step.shapes) this.swap(s.mesh, s[which])
      this.selected = new Uint8Array(0)
      this.refresh()
    }
  }

  private swap (mesh: Mesh, g: BufferGeometry): void {
    mesh.geometry.dispose() // frees graphics memory only; the data stays for undo
    mesh.geometry = g
    const s = mesh as SkinnedMesh
    if (s.isSkinnedMesh) { s.boundingBox = null as any; s.boundingSphere = null as any }
  }

  hitTest (ray: Ray): SurfaceHit | null { return this.surface.raycast(ray) }

  // ------------------------------------------------------------------ saving

  /** The edited model as a GLB file: skeleton, weights and animations included. Checked before it is returned. */
  async exportGlb (): Promise<Uint8Array> {
    this.endStroke()
    this.show()
    const empty = this.meshes.filter(m => m.geometry.index!.count === 0)
    const parents = empty.map(m => m.parent)
    empty.forEach(m => m.removeFromParent())
    let data: unknown
    try {
      data = await new GLTFExporter().parseAsync(this.root, { binary: true, onlyVisible: false, animations: this.clips })
    } finally { empty.forEach((m, i) => parents[i]?.add(m)) }
    if (!(data instanceof ArrayBuffer)) throw new Error('The GLB writer did not produce binary data.')
    const parts = readGlb(data)
    parts.json.asset = { ...parts.json.asset, generator: 'Creature Auto Rigger (three.js GLTFExporter)' }
    const out = writeGlb(parts.json, parts.bin !== null ? new Uint8Array(parts.bin) : null)
    const back = readGlb(out)
    let corners = 0
    for (const p of (back.json.meshes as any[]).flatMap(m => m.primitives)) {
      if (!readAccessor(back, p.attributes.POSITION).values.every(Number.isFinite)) throw new Error('The edited model has broken points.')
      corners += back.json.accessors[p.indices ?? p.attributes.POSITION].count
    }
    if (corners < this.surface.triCount * 3) throw new Error('The edited model lost triangles while it was written.')
    this.savedAt = this.undoSteps[this.undoSteps.length - 1] ?? null
    return new Uint8Array(out)
  }
}

function channelOf (t: Texture): string { return t.channel === 0 ? 'uv' : `uv${t.channel}` }
function mod (a: number, n: number): number { return a >= 0 && a < n ? a : ((a % n) + n) % n }

/** Calls `fn` for the pixels in and up to `margin` pixels around a triangle, with the place in the triangle (three shares; negative = outside). */
function eachPixel (p: Float64Array, margin: number, fn: (x: number, y: number, b0: number, b1: number, b2: number) => void): void {
  const x0 = p[0]; const y0 = p[1]; const x1 = p[2] - x0; const y1 = p[3] - y0; const x2 = p[4] - x0; const y2 = p[5] - y0
  const d = x1 * y2 - x2 * y1
  if (d === 0 || !Number.isFinite(d)) return
  const loX = Math.ceil(Math.min(p[0], p[2], p[4]) - margin); const hiX = Math.floor(Math.max(p[0], p[2], p[4]) + margin)
  const loY = Math.ceil(Math.min(p[1], p[3], p[5]) - margin); const hiY = Math.floor(Math.max(p[1], p[3], p[5]) + margin)
  for (let y = loY; y <= hiY; y++) {
    for (let x = loX; x <= hiX; x++) {
      const b1 = ((x - x0) * y2 - x2 * (y - y0)) / d
      const b2 = (x1 * (y - y0) - (x - x0) * y1) / d
      const b0 = 1 - b1 - b2
      if (margin === 0 && (b0 < -1e-6 || b1 < -1e-6 || b2 < -1e-6)) continue
      fn(x, y, b0, b1, b2)
    }
  }
}

function readPicture (pic: Pixels, x: number, y: number, out: number[]): number {
  const x0 = Math.floor(x); const y0 = Math.floor(y); const fx = x - x0; const fy = y - y0
  let A = 0
  out[0] = out[1] = out[2] = 0
  for (let j = 0; j < 2; j++) {
    for (let i = 0; i < 2; i++) {
      const px = x0 + i; const py = y0 + j
      if (px < 0 || py < 0 || px >= pic.width || py >= pic.height) continue
      const o = (py * pic.width + px) * 4
      const w = (i === 0 ? 1 - fx : fx) * (j === 0 ? 1 - fy : fy) * pic.data[o + 3] / 255
      A += w
      for (let c = 0; c < 3; c++) out[c] += pic.data[o + c] * w
    }
  }
  if (A > 0) for (let c = 0; c < 3; c++) out[c] /= A
  return A
}

/** The smallest turn from direction a to direction b. */
function turnBetween (a: Vector3, b: Vector3): Matrix3 {
  const v = a.clone().cross(b); const c = a.dot(b)
  if (c < -0.9999) { // opposite: half a turn about an upright axis where possible
    const up = Math.abs(a.y) < 0.9 ? new Vector3(0, 1, 0) : new Vector3(1, 0, 0)
    const k = up.addScaledVector(a, -up.dot(a)).normalize()
    return new Matrix3().set(2 * k.x * k.x - 1, 2 * k.x * k.y, 2 * k.x * k.z, 2 * k.x * k.y, 2 * k.y * k.y - 1, 2 * k.y * k.z, 2 * k.x * k.z, 2 * k.y * k.z, 2 * k.z * k.z - 1)
  }
  const h = 1 / (1 + c)
  return new Matrix3().set(
    c + h * v.x * v.x, h * v.x * v.y - v.z, h * v.x * v.z + v.y,
    h * v.x * v.y + v.z, c + h * v.y * v.y, h * v.y * v.z - v.x,
    h * v.x * v.z - v.y, h * v.y * v.z + v.x, c + h * v.z * v.z)
}

function inPolygon (x: number, y: number, line: Array<[number, number]>): boolean {
  let inside = false
  for (let i = 0, j = line.length - 1; i < line.length; j = i++) {
    const [ax, ay] = line[i]; const [bx, by] = line[j]
    if ((ay > y) !== (by > y) && x < (bx - ax) * (y - ay) / (by - ay) + ax) inside = !inside
  }
  return inside
}

/** Straightens the zigzag of a hole's edge. */
function smoothLoop (points: Float32Array, loop: number[]): void {
  const n = loop.length
  if (n < 5) return
  for (let round = 0; round < 3; round++) {
    const now = loop.map(p => [points[p * 3], points[p * 3 + 1], points[p * 3 + 2]])
    loop.forEach((p, i) => { for (let c = 0; c < 3; c++) points[p * 3 + c] = now[i][c] * 0.5 + (now[(i + n - 1) % n][c] + now[(i + 1) % n][c]) * 0.25 })
  }
}
