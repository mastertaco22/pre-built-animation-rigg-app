import { describe, it, expect } from 'vitest'
import { BoxGeometry, BufferAttribute, CatmullRomCurve3, Mesh, MeshStandardMaterial, TubeGeometry, Vector3 } from 'three'
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js'
import { loadSample, stripGlbTextures } from './helpers'
import { IDENTITY_TRANSFORM } from '../../src/core/types'
import { bakeTransform, centeringOffset } from '../../src/core/import/prepareModel'
import { importModelFromSources } from '../../src/core/import/ModelImporter'
import { cloneSide, sidesSeen } from '../../src/core/pose/cloneSide'
import { judgeSide } from '../../src/core/pose/checkClone'
import { centerTail } from '../../src/core/pose/centerTail'
import { untwist } from '../../src/core/pose/untwist'
import { weldMeshes } from '../../src/core/util/weld'
import { readGlb, writeGlb } from '../../src/core/export/glb'
import { withSides, type SymmetricPose } from '../../src/core/pose/symmetricModel'
import { readFileSync } from 'node:fs'

async function human (): Promise<Mesh[]> {
  const m = await loadSample('human.glb')
  return bakeTransform(m.meshes, { ...IDENTITY_TRANSFORM, offset: centeringOffset(m.meshes, IDENTITY_TRANSFORM) })
}
type Point = [number, number, number]
const points = (ms: Mesh[]): Point[] => ms.flatMap(m => {
  const p = m.geometry.getAttribute('position')
  return Array.from({ length: p.count }, (_, i): Point => [p.getX(i), p.getY(i), p.getZ(i)])
})
function bend (meshes: Mesh[], f: (x: number, y: number, z: number) => Point): Mesh[] {
  return meshes.map(m => {
    const c = m.clone(); c.geometry = m.geometry.clone()
    const p = c.geometry.getAttribute('position') as BufferAttribute
    for (let i = 0; i < p.count; i++) p.setXYZ(i, ...f(p.getX(i), p.getY(i), p.getZ(i)))
    return c
  })
}
/** Edges that belong to one triangle only, once vertices split at texture seams are joined. */
function openEdges (ms: Mesh[]): number {
  const { triangles: t } = weldMeshes(ms.map(m => ({ positions: m.geometry.getAttribute('position').array as Float32Array, index: m.geometry.index!.array as Uint32Array })))
  const seen = new Map<string, number>()
  for (let i = 0; i < t.length; i += 3) {
    for (let k = 0; k < 3; k++) { const a = t[i + k]; const b = t[i + (k + 1) % 3]; if (a !== b) { const key = a < b ? `${a}/${b}` : `${b}/${a}`; seen.set(key, (seen.get(key) ?? 0) + 1) } }
  }
  return [...seen.values()].filter(n => n === 1).length
}

describe('cloning one side onto the other', () => {
  it('gives an exact mirror image that uses the same place in the texture', async () => {
    const model = bend(await human(), (x, y, z) => [x, y, z + (x > 0 ? 0.1 * x : 0)])
    for (const side of ['left', 'right'] as const) {
      const out = cloneSide(model, side)
      const key = (p: Point): string => p.map(v => (Math.round(v * 1e5) / 1e5 + 0).toFixed(5)).join(',')
      const all = new Map<string, Set<string>>()
      for (const m of out) {
        const uv = m.geometry.getAttribute('uv'); points([m]).forEach((p, i) => {
          const k = key(p); if (!all.has(k)) all.set(k, new Set())
          all.get(k)!.add(`${uv?.getX(i).toFixed(4)},${uv?.getY(i).toFixed(4)}`)
        })
      }
      let wrong = 0
      for (const [k, uvs] of all) {
        const [x, y, z] = k.split(',').map(Number)
        const twin = all.get(key([-x, y, z]))
        if (twin === undefined || [...uvs].some(u => !twin.has(u))) wrong++
      }
      expect(wrong).toBe(0)
      // The kept half is the original, untouched.
      const s = side === 'left' ? 1 : -1
      const was = new Set(points(model).map(key))
      const kept = points(out).filter(p => p[0] * s > 0.02)
      expect(kept.filter(p => was.has(key(p))).length / kept.length).toBeGreaterThan(0.98)
    }
  }, 60000)

  it('leaves no gap down the middle', async () => {
    const model = await human()
    expect(openEdges(cloneSide(model, 'left'))).toBeLessThanOrEqual(openEdges(model) * 2)
  }, 60000)

  it('drops what only reaches across from the other side', () => {
    const body = new BoxGeometry(1, 2, 1, 4, 4, 4); const hand = new BoxGeometry(0.6, 0.1, 0.1); hand.translate(-0.25, 0.3, 0.9)
    const model = [new Mesh(mergeGeometries([body, hand]), new MeshStandardMaterial())]
    expect(Math.max(...points(cloneSide(model, 'left')).map(p => p[2]))).toBeCloseTo(0.5)
    expect(Math.max(...points(cloneSide(model, 'right')).map(p => p[2]))).toBeCloseTo(0.95)
  })

  it('picks the side the photo shows', async () => {
    const model = await human()
    const fromLeft = sidesSeen(model, model, [0.8, 0, 0.6], () => 1); const fromRight = sidesSeen(model, model, [-0.8, 0, 0.6], () => 1)
    expect(fromLeft.left).toBeGreaterThan(fromLeft.right)
    expect(fromRight.right).toBeGreaterThan(fromRight.left)
  }, 60000)

  it('can be switched to the other side or off, always from the model as it was made', async () => {
    const plain = new Uint8Array(stripGlbTextures(new Uint8Array(readFileSync('public/samples/human.glb'))))
    const pose = { bodyType: 'humanoid', best: 'left' } as unknown as SymmetricPose
    const left = await withSides({ plain, pose }, 'x', 'left'); const right = await withSides(left, 'x', 'right'); const made = await withSides(right, 'x', 'made')
    expect(left.sides).toBe('left'); expect(right.sides).toBe('right')
    expect(made.glb).toBe(plain)
    expect(left.triangles).toBeGreaterThan(0.8 * made.triangles)
    const read = await importModelFromSources([{ name: 'm.glb', data: left.glb.slice().buffer }])
    expect(read.stats.triangles).toBe(left.triangles)
    expect(read.stats.vertices).toBe(left.vertices)
  }, 60000)
})

describe('getting ready for the cut', () => {
  it('swings a tail that curls to one side into the middle, so that it is neither doubled nor lost', () => {
    const body = new BoxGeometry(0.8, 0.8, 1.6, 16, 16, 32).toNonIndexed()
    const line = new CatmullRomCurve3([new Vector3(0, 0, -0.7), new Vector3(0.05, 0, -1), new Vector3(0.4, 0.05, -1.35), new Vector3(1, 0.1, -1.5)])
    const tail = new TubeGeometry(line, 60, 0.09, 12).toNonIndexed()
    // One surface: the tail's first ring is joined to the body's back.
    const g = mergeGeometries([body, tail]); const p = g.getAttribute('position') as BufferAttribute
    const back: number[] = []
    for (let i = 0; i < p.count; i++) if (Math.abs(p.getZ(i) + 0.8) < 1e-6 && Math.hypot(p.getX(i), p.getY(i)) < 0.12) back.push(i)
    const n = body.getAttribute('position').count
    for (let i = n; i < p.count; i++) {
      if (p.getZ(i) < -0.72) continue
      const b = back.reduce((m, j) => Math.hypot(p.getX(j) - p.getX(i), p.getY(j) - p.getY(i)) < Math.hypot(p.getX(m) - p.getX(i), p.getY(m) - p.getY(i)) ? j : m)
      p.setXYZ(i, p.getX(b), p.getY(b), p.getZ(b))
    }
    const model = [new Mesh(g, new MeshStandardMaterial())]
    const r = centerTail(model, m => judgeSide(m, 'left'))
    expect(r.moved).toBe(true)
    const behind = points(r.meshes).filter(q => q[2] < -1)
    expect(Math.max(...behind.map(q => Math.abs(q[0])))).toBeLessThan(0.25)
    expect(Math.min(...behind.map(q => q[2]))).toBeLessThan(-1.5) // still as long
    // The body itself stays where it was.
    expect(Math.max(...points(r.meshes).filter(q => q[2] > 0).map(q => q[0]))).toBeCloseTo(0.4)
    expect(centerTail([new Mesh(body, new MeshStandardMaterial())], m => judgeSide(m, 'left')).moved).toBe(false)
  })

  it('turns a head that looks aside straight ahead, and leaves a straight one alone', async () => {
    const model = await human()
    const h = Math.max(...points(model).map(p => p[1]))
    expect(untwist(model, true).turned).toBe(false)
    const turn = (x: number, y: number, z: number): Point => {
      const a = 30 * Math.PI / 180 * Math.min(1, Math.max(0, (y / h - 0.8) / 0.06))
      return [x * Math.cos(a) + z * Math.sin(a) + 0.04 * h * (a > 0 ? a / 0.52 : 0), y, -x * Math.sin(a) + z * Math.cos(a)]
    }
    const looksAside = bend(model, turn)
    const r = untwist(looksAside, true)
    expect(r.turned).toBe(true)
    // Mean distance of the head's points from where they were before it was turned.
    const off = (ms: Mesh[]): number => { const a = points(ms); const b = points(model); const head = b.map((_q, i) => i).filter(i => b[i][1] > 0.88 * h); return head.reduce((s, i) => s + Math.abs(a[i][0] - b[i][0]), 0) / head.length }
    expect(off(r.meshes)).toBeLessThan(0.5 * off(looksAside))
  }, 60000)
})

describe('models made by earlier versions', () => {
  it('are no longer read as solid metal, other files keep theirs', async () => {
    const sample = readGlb(stripGlbTextures(new Uint8Array(readFileSync('public/samples/human.glb'))))
    const read = async (generator: string, roughnessFactor: number): Promise<number> => {
      const json = structuredClone(sample.json)
      json.asset.generator = generator
      for (const m of json.materials) m.pbrMetallicRoughness = { roughnessFactor }
      const m = await importModelFromSources([{ name: 'm.glb', data: writeGlb(json, new Uint8Array(sample.bin!)).slice(0) as ArrayBuffer }])
      return (m.meshes[0].material as MeshStandardMaterial).metalness
    }
    expect(await read('Creature Auto Rigger (three.js GLTFExporter)', 0.9036020036098448)).toBe(0)
    expect(await read('Blender', 0.9036020036098448)).toBe(1)
    expect(await read('Creature Auto Rigger (three.js GLTFExporter)', 0.4)).toBe(1)
  })
})
