import { describe, it, expect } from 'vitest'
import { PerspectiveCamera, Ray, Mesh, MeshStandardMaterial, SphereGeometry, Texture, Vector3 } from 'three'
import { loadSample } from './helpers'
import { groupMeshes } from '../../src/core/import/prepareModel'
import { closeHole, edgeLoops, edgeWeights } from '../../src/core/edit/cap'
import { EditSession, type TextureIO } from '../../src/core/edit/EditSession'
import { detectAndOrient, initialTransform, placeJoints, rigAndSkin } from '../../src/core/autorig/pipeline'
import { exportRig } from '../../src/core/export/rigExport'
import { inspectGlb } from '../../src/core/export/glbInspect'
import { readModel } from '../../src/core/import/ModelImporter'
import type { Surface, SurfaceHit } from '../../src/core/edit/Surface'
import type { Pixels } from '../../src/core/edit/TextureLayer'

const SIZE = 512
/** Pictures as plain pixels: Node has no canvas. */
const io: TextureIO = { read: t => t.image as Pixels, adopt: (_p, textures) => textures, show: () => {} }

/** A ball whose whole surface has its own place in the texture. */
function ball (): EditSession {
  const tex = new Texture({ data: new Uint8ClampedArray(SIZE * SIZE * 4).fill(255), width: SIZE, height: SIZE } as any)
  return new EditSession(groupMeshes([new Mesh(new SphereGeometry(1, 48, 32), new MeshStandardMaterial({ map: tex }))]), [], io)
}

/** The human sample with a white texture. */
async function human (): Promise<{ session: EditSession, camera: PerspectiveCamera }> {
  const m = await loadSample('human.glb')
  const tex = new Texture({ data: new Uint8ClampedArray(SIZE * SIZE * 4).fill(255), width: SIZE, height: SIZE } as any)
  tex.flipY = false
  m.meshes.forEach(x => { x.material = (x.material as MeshStandardMaterial).clone(); (x.material as MeshStandardMaterial).map = tex })
  const session = new EditSession(groupMeshes(m.meshes), [], io)
  const d = session.surface.diag
  const camera = new PerspectiveCamera(40, 1, d * 0.01, d * 100)
  camera.position.set(0, d * 0.45, d * 2)
  camera.lookAt(0, d * 0.45, 0)
  camera.updateMatrixWorld(true)
  return { session, camera }
}

/** Sides of triangles with nothing on the other side. */
function openSides (s: Surface): number { return s.adjacency().filter(t => t < 0).length }
function low (s: Surface, side: 1 | -1): number { // lowest point on one side of the body
  let y = Infinity
  for (let i = 0; i < s.points.length; i += 3) if (s.points[i] * side > 0.02 * s.diag) y = Math.min(y, s.points[i + 1])
  return y
}
/** A line on the screen around a box of the model. */
function around (camera: PerspectiveCamera, x0: number, x1: number, y0: number, y1: number): Array<[number, number]> {
  return ([[x0, y0], [x1, y0], [x1, y1], [x0, y1]] as const).map(([x, y]) => { const p = new Vector3(x, y, 0).project(camera); return [p.x, p.y] })
}
function hitAt (e: EditSession, x: number, y: number): SurfaceHit { // seen from the front
  const h = e.hitTest(new Ray(new Vector3(x, y, e.surface.diag * 2), new Vector3(0, 0, -1)))
  expect(h).not.toBeNull()
  return h!
}

describe('closing a hole', () => {
  it('joins edges into loops and splits a loop that touches itself', () => {
    expect(edgeLoops([[1, 2], [3, 1], [2, 3]]).loops.map(l => l.length)).toEqual([3])
    const eight = edgeLoops([[0, 1], [1, 2], [2, 0], [0, 3], [3, 4], [4, 0]])
    expect(eight.loops.map(l => l.length)).toEqual([3, 3])
    expect(eight.open).toBe(0)
    expect(edgeLoops([[0, 1], [1, 2]]).open).toBe(2)
  })

  it('carries on the curve around the hole', () => {
    // A ball with its top cut off, given as rings; the patch must bulge like the ball, not lie flat.
    const n = 24; const pts: number[] = []
    const ring = (h: number): void => { for (let i = 0; i < n; i++) { const a = 2 * Math.PI * i / n; const r = Math.sqrt(1 - h * h); pts.push(Math.cos(a) * r, h, -Math.sin(a) * r) } }
    ring(0.7); ring(0.55)
    const cap = closeHole(new Float32Array(pts), Array.from({ length: n }, (_, i) => i), p => [(p + 1) % n, (p + n - 1) % n, p + n])
    let top = -Infinity
    for (let i = 1; i < cap.inner.length; i += 3) top = Math.max(top, cap.inner[i])
    expect(top).toBeGreaterThan(0.8) // flat would be 0.7, the ball 1
    expect(top).toBeLessThan(1.1)
  })

  it('spreads the edge evenly over the patch', () => {
    for (const [x, y] of [[0, 0], [0.5, 0.2], [0.97, 0], [1, 0]]) expect(edgeWeights(20, x, y).reduce((a, b) => a + b, 0)).toBeCloseTo(1)
    expect(edgeWeights(20, 0, 0)[3]).toBeCloseTo(0.05)
    expect(edgeWeights(20, 1, 0)[0]).toBeCloseTo(1)
  })
})

describe('editing a model', () => {
  it('removes a leg, closes the body and can undo it', async () => {
    const { session: e, camera } = await human()
    const s = e.surface
    const h = s.points.reduce((m, v, i) => (i % 3 === 1 ? Math.max(m, v) : m), -Infinity)
    const before = { tris: s.triCount, open: openSides(s), low: low(s, 1) }
    expect(before.low).toBeLessThan(0.05 * h)
    expect(e.selectLasso(around(camera, 0.005 * h, 0.4 * h, -0.1 * h, 0.4 * h), camera, true)).toBeGreaterThan(200)
    const r = e.removeSelected()
    expect(r.closed).toBeGreaterThan(0)
    expect(r.leftOpen).toBe(0)
    const after = e.surface
    expect(low(after, 1)).toBeGreaterThan(0.3 * h)
    expect(low(after, -1)).toBeLessThan(0.05 * h) // the other leg is still there
    expect(openSides(after)).toBeLessThanOrEqual(before.open)
    // The patch is part of the texture: valid coordinates, on pixels of its own.
    for (const part of after.parts) expect(Array.from(part.mesh.geometry.getAttribute('uv').array).every(v => v >= 0 && v <= 1)).toBe(true)
    // Nothing sticks out: the patch stays within the body around the cut.
    expect(Math.min(...Array.from(after.points).filter((_, i) => i % 3 === 2))).toBeGreaterThanOrEqual(Math.min(...Array.from(s.points).filter((_, i) => i % 3 === 2)) - 0.01 * h)

    const glb = await e.exportGlb().catch(async (err: Error) => { // Node cannot write the picture: without it
      expect(err.message).not.toMatch(/broken|lost/)
      e.meshes.forEach(m => { (m.material as MeshStandardMaterial).map = null })
      return await e.exportGlb()
    })
    expect(glb.length).toBeGreaterThan(10000)
    expect(e.undo()).toBe(true)
    expect(e.surface.triCount).toBe(before.tris)
    expect(low(e.surface, 1)).toBeCloseTo(before.low)
    expect(e.redo()).toBe(true)
    expect(e.surface.triCount).toBe(after.triCount)
  })

  it('leaves a hidden part behind the selected one alone', async () => {
    const { session: e, camera } = await human()
    const d = e.surface.diag
    // From the side one leg is behind the other.
    camera.position.set(d * 2, d * 0.45, 0); camera.lookAt(0, d * 0.45, 0); camera.updateMatrixWorld(true)
    const line = ([[-0.3, 0.02], [0.3, 0.02], [0.3, 0.25], [-0.3, 0.25]] as const).map(([z, y]): [number, number] => { const p = new Vector3(0, y * d, z * d).project(camera); return [p.x, p.y] })
    e.selectLasso(line, camera, true)
    const c = new Vector3()
    let near = 0; let far = 0
    e.selected.forEach((on, t) => { if (on !== 0) { if (e.surface.centroid(t, c).x > 0) near++; else far++ } })
    expect(near).toBeGreaterThan(100)
    expect(far).toBeLessThan(near * 0.05)
  })

  it('takes hidden fingers along with a circled hand', async () => {
    const { session: e, camera } = await human()
    const d = e.surface.diag
    const reach = e.surface.points.reduce((m, v, i) => (i % 3 === 0 ? Math.max(m, v) : m), 0)
    e.selectLasso(around(camera, reach * 0.7, reach * 1.1, 0.4 * d, 0.65 * d), camera, true)
    const r = e.removeSelected()
    expect(r.removed).toBeGreaterThan(300)
    expect(e.surface.points.reduce((m, v, i) => (i % 3 === 0 ? Math.max(m, v) : m), 0)).toBeLessThan(reach * 0.8)
  })

  it('keeps the skeleton and the weights of a rigged model', async () => {
    const model = await loadSample('human.glb')
    const { transform, detection } = detectAndOrient(model.meshes, initialTransform(model.meshes))
    const { baked, collision, markers } = placeJoints(model.meshes, transform, detection.bodyType)
    const { rig, skins } = await rigAndSkin(baked, collision, detection.bodyType, markers)
    const file = await exportRig({ name: 'human', rig, meshes: baked, skins, format: 'glb' })
    const { root, clips } = await readModel([{ name: 'human.glb', data: file.data.slice().buffer }])
    const e = new EditSession(root, clips, io)
    const h = e.surface.points.reduce((m, v, i) => (i % 3 === 1 ? Math.max(m, v) : m), -Infinity)
    const camera = new PerspectiveCamera(40, 1, h * 0.01, h * 100)
    camera.position.set(0, h / 2, h * 3); camera.updateMatrixWorld(true)
    e.selectLasso(around(camera, 0.005 * h, 0.4 * h, -0.1 * h, 0.4 * h), camera, true)
    expect(e.removeSelected().closed).toBeGreaterThan(0)
    expect(low(e.surface, 1)).toBeGreaterThan(0.3 * h)
    const r = inspectGlb((await e.exportGlb()).slice().buffer as ArrayBuffer)
    expect(r.errors).toEqual([])
    expect(r.joints).toBe(rig.bones.length)
  })

  it('refuses to remove the whole model', async () => {
    const { session: e } = await human()
    e.selected.fill(1)
    expect(() => e.removeSelected()).toThrow(/whole model/)
  })

  it('paints, copies the mirrored side, clones and undoes', () => {
    const e = ball()
    const left = hitAt(e, 0.4, 0.2); const right = hitAt(e, -0.4, 0.2); const belly = hitAt(e, 0, -0.4)
    const brush = { tool: 'paint' as const, radius: 0.2, hardness: 0.8, strength: 1, color: [200, 30, 10] as [number, number, number] }
    e.beginStroke(brush, left)
    expect(e.endStroke().painted).toBeGreaterThan(20)
    expect(e.pickColor(left)).toEqual([200, 30, 10])
    expect(e.pickColor(right)).toEqual([255, 255, 255])

    expect(e.mirror.axis).toBe(0)
    expect(e.mirror.share).toBeGreaterThan(0.9)
    e.beginStroke({ ...brush, tool: 'mirror' }, right)
    expect(e.endStroke().missed).toBeLessThan(0.05)
    const copied = e.pickColor(right)!
    expect(copied[0]).toBeGreaterThan(190); expect(copied[1]).toBeLessThan(60)

    expect(() => e.beginStroke({ ...brush, tool: 'clone' }, belly)).toThrow(/copy from/)
    e.cloneFrom = left
    e.beginStroke({ ...brush, tool: 'clone' }, belly); e.endStroke()
    expect(e.pickColor(belly)![1]).toBeLessThan(60)

    e.undo(); expect(e.pickColor(belly)).toEqual([255, 255, 255])
    e.undo(); expect(e.pickColor(right)).toEqual([255, 255, 255])
    e.undo(); expect(e.pickColor(left)).toEqual([255, 255, 255])
    expect(e.changed).toBe(false)
  })

  it('knows when many parts share the same spots of a texture', async () => {
    expect(ball().sharedTexture()).toBe(false)
    expect((await human()).session.sharedTexture()).toBe(true) // a small colour palette
  })

  it('stamps a picture the right way up', () => {
    const e = ball()
    const at = hitAt(e, 0, 0)
    // Top half red, bottom half blue.
    const data = new Uint8ClampedArray(64 * 64 * 4)
    for (let i = 0; i < 64 * 64; i++) data.set(i < 64 * 32 ? [255, 0, 0, 255] : [0, 0, 255, 255], i * 4)
    e.beginStroke({ tool: 'picture', radius: 0.3, hardness: 0.9, strength: 1, color: [0, 0, 0], picture: { data, width: 64, height: 64, cx: 32, cy: 32, r: 30, flip: false } }, at, { right: new Vector3(1, 0, 0), up: new Vector3(0, 1, 0) })
    e.endStroke()
    const above = e.pickColor(hitAt(e, 0, 0.1))!; const below = e.pickColor(hitAt(e, 0, -0.1))!
    expect(above[0]).toBeGreaterThan(200); expect(above[2]).toBeLessThan(10)
    expect(below[2]).toBeGreaterThan(200); expect(below[0]).toBeLessThan(10)
  })
})
