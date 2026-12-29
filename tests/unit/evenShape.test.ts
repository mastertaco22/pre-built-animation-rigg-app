import { describe, it, expect } from 'vitest'
import { BufferAttribute, type Mesh } from 'three'
import { loadSample } from './helpers'
import { IDENTITY_TRANSFORM } from '../../src/core/types'
import { bakeTransform, centeringOffset } from '../../src/core/import/prepareModel'
import { evenShape } from '../../src/core/pose/evenShape'
import { describePose, finishedModel, type CreateResult } from '../../src/state/create'

async function human (): Promise<Mesh[]> {
  const m = await loadSample('human.glb')
  return bakeTransform(m.meshes, { ...IDENTITY_TRANSFORM, offset: centeringOffset(m.meshes, IDENTITY_TRANSFORM) })
}

/** Moves every vertex of copies of the meshes. */
function bend (meshes: Mesh[], f: (x: number, y: number, z: number) => [number, number, number]): Mesh[] {
  return meshes.map(m => {
    const c = m.clone(); c.geometry = m.geometry.clone()
    const p = c.geometry.getAttribute('position') as BufferAttribute
    for (let i = 0; i < p.count; i++) p.setXYZ(i, ...f(p.getX(i), p.getY(i), p.getZ(i)))
    return c
  })
}
const heightOf = (ms: Mesh[]): number => { ms.forEach(m => m.geometry.computeBoundingBox()); return Math.max(...ms.map(m => m.geometry.boundingBox!.max.y)) }

describe('making a finished model symmetric without a rig', () => {
  it('evens out a leaning, lopsided model and keeps its texture mapping', async () => {
    const model = await human(); const h = heightOf(model)
    const lopsided = bend(model, (x, y, z) => [x + 0.2 * h * (y / h) ** 2, y, z + (x > 0 ? 0.1 * h * (1 - y / h) : 0)])
    const r = evenShape(lopsided)
    expect(r.before).toBeLessThan(0.7)
    expect(r.after).toBeGreaterThan(0.95)
    // The two legs stay two legs: near the floor both sides are there, with a gap between them.
    // (Pulling both onto the middle would mirror perfectly as well.)
    const gap = (ms: Mesh[]): number => {
      const x = ms.flatMap(m => {
        const p = m.geometry.getAttribute('position')
        return Array.from({ length: p.count }, (_, i) => [p.getX(i), p.getY(i)]).filter(q => q[1] < 0.12 * h).map(q => q[0])
      })
      const mean = (a: number[]): number => a.reduce((s, v) => s + v, 0) / a.length
      const left = x.filter(v => v > 0); const right = x.filter(v => v < 0)
      expect(Math.min(left.length, right.length) / x.length).toBeGreaterThan(0.4)
      return mean(left) - mean(right)
    }
    expect(gap(r.meshes)).toBeGreaterThan(0.5 * gap(model))
    expect(r.kept).toBe(false)
    r.meshes.forEach((m, i) => {
      const a = m.geometry; const b = lopsided[i].geometry
      expect(a.getAttribute('position').count).toBe(b.getAttribute('position').count)
      expect(Array.from(a.getAttribute('uv')?.array ?? [])).toEqual(Array.from(b.getAttribute('uv')?.array ?? []))
      expect(Array.from(a.index?.array ?? [])).toEqual(Array.from(b.index?.array ?? []))
      expect(Array.from(a.getAttribute('position').array).every(Number.isFinite)).toBe(true)
      expect(m.material).toBe(lopsided[i].material)
    })
  }, 60000)

  it('turns a model that looks a little to the side straight ahead, and barely changes a symmetric one', async () => {
    const model = await human(); const h = heightOf(model)
    const a = 8 * Math.PI / 180
    const turned = bend(model, (x, y, z) => [x * Math.cos(a) + z * Math.sin(a), y, -x * Math.sin(a) + z * Math.cos(a)])
    const r = evenShape(turned)
    expect(Math.abs(r.yaw)).toBeGreaterThan(6)
    expect(Math.abs(r.yaw)).toBeLessThan(10)
    let worst = 0
    r.meshes.forEach((m, i) => {
      const p = m.geometry.getAttribute('position'); const q = model[i].geometry.getAttribute('position')
      for (let k = 0; k < p.count; k++) worst = Math.max(worst, Math.hypot(p.getX(k) - q.getX(k), p.getY(k) - q.getY(k)))
    })
    expect(worst).toBeLessThan(0.03 * h)
    expect(evenShape(model).kept).toBe(true)
  }, 60000)
})

describe('the model that Create from photo hands over', () => {
  const stats = { vertices: 1, triangles: 1, highTriangles: 1, textured: true, seconds: 1, times: {}, peakMB: null, photo: { used: 'projected' as const, azimuth: 90 } }
  const original = new Uint8Array([1]); const glb = new Uint8Array([2])
  const made: CreateResult = { name: 'x', original, keepPose: false, stats, posed: { glb, plain: glb, sides: 'made', triangles: 2, vertices: 4, pose: { tpose: false, straightened: false, shapeKept: false, bodyType: 'blob', before: 0.7, after: 0.95, reason: 'not done for this body type', best: 'left' } } }

  it('is the symmetric one, facing straight ahead', () => {
    expect(finishedModel(made)).toEqual({ glb, camera: [0, 0, 1] })
    expect(describePose(made)).toMatch(/^symmetrical/)
  })
  it('is the generated one when the user wants the photo\'s pose or posing failed, and says so', () => {
    expect(finishedModel({ ...made, keepPose: true }).glb).toBe(original)
    expect(finishedModel({ ...made, posed: null }).camera[0]).toBeCloseTo(1)
    expect(describePose({ ...made, posed: null, poseError: 'broken' })).toMatch(/failed: broken/)
  })
  it('does not call a model symmetrical that is not', () => {
    expect(describePose({ ...made, posed: { ...made.posed!, pose: { ...made.posed!.pose, after: 0.6 } } })).toMatch(/^partly/)
    expect(describePose({ ...made, posed: { ...made.posed!, sides: 'left' } })).toMatch(/^symmetrical: its left side is cloned/)
  })
})
