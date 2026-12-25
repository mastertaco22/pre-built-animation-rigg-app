import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { importModelFromSources, requiredGltfExtensions } from '../../src/core/import/ModelImporter'
import { computeBounds } from '../../src/core/import/prepareModel'
import { Vector3 } from 'three'
import { stripGlbTextures, loadSample } from './helpers'
import { initialTransform, detectAndOrient } from '../../src/core/autorig/pipeline'

const FIXTURES = resolve(__dirname, '../fixtures')

describe('compressed glTF files', () => {
  it('reads a meshopt-compressed, quantized GLB (as written by glTF-Transform) like the original', async () => {
    // fox-meshopt.glb = public/samples/fox.glb after `gltf-transform meshopt`.
    const buf = new Uint8Array(readFileSync(resolve(FIXTURES, 'fox-meshopt.glb')))
    expect(requiredGltfExtensions(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength), true))
      .toEqual(expect.arrayContaining(['EXT_meshopt_compression', 'KHR_mesh_quantization']))
    const packed = await importModelFromSources([{ name: 'fox-meshopt.glb', data: stripGlbTextures(buf) }])
    const plain = await loadSample('fox.glb')

    // Vertices are plain floats in real coordinates, not quantized integers.
    for (const m of packed.meshes) {
      const pos = m.geometry.getAttribute('position')
      expect(pos.array).toBeInstanceOf(Float32Array)
      expect(pos.normalized).toBe(false)
    }
    const a = computeBounds(packed.meshes).getSize(new Vector3())
    const b = computeBounds(plain.meshes).getSize(new Vector3())
    expect(a.distanceTo(b) / b.length()).toBeLessThan(0.01)

    const { detection, transform } = detectAndOrient(packed.meshes, initialTransform(packed.meshes))
    expect(detection.bodyType).toBe('quadruped')
    expect(transform.forwardYaw % 360).toBe(0)
  })

  it('names the compression it cannot decode instead of failing vaguely', async () => {
    const json = { asset: { version: '2.0' }, extensionsUsed: ['KHR_texture_basisu'], extensionsRequired: ['KHR_texture_basisu'], scenes: [{ nodes: [] }], scene: 0 }
    const data = new TextEncoder().encode(JSON.stringify(json)).buffer
    await expect(importModelFromSources([{ name: 'x.gltf', data }])).rejects.toThrow(/KTX2 \/ Basis compressed textures/)
  })
})
