import { describe, it, expect } from 'vitest'
import { BoxGeometry, type BufferGeometry, CatmullRomCurve3, Mesh, MeshStandardMaterial, TubeGeometry, Vector3 } from 'three'
import { GLTFExporter } from 'three/examples/jsm/exporters/GLTFExporter.js'
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js'
import { checkClone, judgeClone } from '../../src/core/pose/checkClone'
import { cloneSide } from '../../src/core/pose/cloneSide'
import { BROKEN, symmetricModel } from '../../src/core/pose/symmetricModel'

const mesh = (...parts: BufferGeometry[]): Mesh[] => [new Mesh(mergeGeometries(parts), new MeshStandardMaterial())]
/** A box from corner to corner, in small pieces. */
function box (x0: number, x1: number, y0: number, y1: number, z0: number, z1: number): BufferGeometry {
  const n = (d: number): number => Math.max(2, Math.round(d / 0.08))
  const g = new BoxGeometry(x1 - x0, y1 - y0, z1 - z0, n(x1 - x0), n(y1 - y0), n(z1 - z0))
  g.translate((x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2)
  return g
}
const legs = (z: number): BufferGeometry[] => [box(-0.4, -0.2, 0, 0.6, z, z + 0.2), box(0.2, 0.4, 0, 0.6, z, z + 0.2)]
const animal = (): BufferGeometry[] => [box(-0.4, 0.4, 0.55, 1.2, -1, 1), ...legs(0.7), ...legs(-0.9), box(-0.25, 0.25, 1, 1.6, 0.9, 1.5), box(-0.08, 0.08, 1, 1.12, -1.8, -0.95)]

describe('checking a clone', () => {
  it('finds nothing wrong with a cut through the middle', () => {
    const model = mesh(...animal())
    const c = checkClone(model, cloneSide(model, 'left'))
    expect(Math.abs(c.grown)).toBeLessThan(0.02)
    expect(c.strange + c.lost + c.floating).toBeLessThan(0.02)
    expect(c.apart).toBeLessThan(0.05)
  })

  it('sees a doubled tail, a lost head and a piece left hanging', () => {
    // The tail and the head beside the cut: one side doubles them, the other loses them.
    const beside = (): BufferGeometry[] => [box(-0.4, 0.4, 0.55, 1.2, -1, 1), box(0.2, 0.36, 0.9, 1.06, -2, -0.95), box(0.1, 0.4, 1.1, 1.7, 0.6, 1.2)]
    const model = mesh(...beside())
    const doubled = checkClone(model, cloneSide(model, 'left')); const lost = checkClone(model, cloneSide(model, 'right'))
    expect(doubled.grown).toBeGreaterThan(0.1); expect(doubled.strange).toBeGreaterThan(0.1)
    expect(lost.grown).toBeLessThan(-0.1); expect(lost.lost).toBeGreaterThan(0.1)
    // A trunk that grows out of the right side and hangs over to the left: cut from its root, its end floats.
    const tube = new TubeGeometry(new CatmullRomCurve3([new Vector3(-0.3, 0.9, 0), new Vector3(-0.3, 1.6, 0), new Vector3(0.1, 2, 0), new Vector3(0.6, 1.7, 0)]), 60, 0.1, 12)
    const body = box(-0.4, 0.4, 0, 1, -0.4, 0.4)
    // One surface: the tube's first ring is joined to a point of the body.
    const g = mergeGeometries([body, tube]); const p = g.getAttribute('position'); const n = body.getAttribute('position').count
    for (let i = n; i < n + 13; i++) {
      let near = 0; const d = (j: number): number => Math.hypot(p.getX(j) - p.getX(i), p.getY(j) - 1, p.getZ(j) - p.getZ(i))
      for (let j = 1; j < n; j++) if (d(j) < d(near)) near = j
      p.setXYZ(i, p.getX(near), p.getY(near), p.getZ(near))
    }
    const hanging = [new Mesh(g, new MeshStandardMaterial())]
    expect(checkClone(hanging, cloneSide(hanging, 'left')).floating).toBeGreaterThan(0.03)
    expect(checkClone(hanging, cloneSide(hanging, 'right')).floating).toBe(0)
  })

  it('counts a clean cut far better than one beside the middle', () => {
    const model = mesh(...animal())
    const shifted = [new Mesh(model[0].geometry.clone().translate(0.12, 0, 0), model[0].material)]
    expect(judgeClone(model, cloneSide(model, 'left')).cost + 0.1).toBeLessThan(judgeClone(shifted, cloneSide(shifted, 'left')).cost)
  })
})

describe('a symmetric model of any creature', () => {
  const glb = async (ms: Mesh[]): Promise<Uint8Array> => new Uint8Array(await new GLTFExporter().parseAsync(ms[0], { binary: true }) as ArrayBuffer)

  it('finds the middle of an animal that stands at an angle', async () => {
    for (const degrees of [0, 45, 90]) {
      const model = mesh(...animal()); model[0].geometry.rotateY(degrees * Math.PI / 180)
      const r = await symmetricModel(await glb(model), 'x', [0.6, 0, 0.8])
      expect(r.pose.broken).toBe(false)
      expect(r.pose.flaws).toBeLessThan(0.05)
      expect(r.sides).not.toBe('made')
    }
  }, 120000)

  it('leaves a model as it was made when no cut works', async () => {
    // A corkscrew mirrors onto nothing, whichever way it is turned.
    const turns = Array.from({ length: 40 }, (_, i) => new Vector3(Math.cos(i / 4), i * 0.06, Math.sin(i / 4)))
    const r = await symmetricModel(await glb(mesh(new TubeGeometry(new CatmullRomCurve3(turns), 200, 0.12, 10))), 'x')
    expect(r.pose.flaws).toBeGreaterThan(BROKEN)
    expect(r.pose.broken).toBe(true)
    expect(r.sides).toBe('made')
    expect(r.glb).toBe(r.plain)
  }, 120000)
})
