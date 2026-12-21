import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { importModelFromSources, type ImportedModel } from '../../src/core/import/ModelImporter'

export const SAMPLES = resolve(__dirname, '../../public/samples')

/**
 * Removes images/textures from a GLB (Node has no image decoder). Geometry, materials,
 * nodes and skins are left untouched.
 */
export function stripGlbTextures (buf: Uint8Array): ArrayBuffer {
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength)
  const jsonLen = dv.getUint32(12, true)
  const json = JSON.parse(new TextDecoder().decode(buf.subarray(20, 20 + jsonLen)))
  delete json.images; delete json.textures; delete json.samplers
  for (const m of json.materials ?? []) {
    if (m.pbrMetallicRoughness !== undefined) { delete m.pbrMetallicRoughness.baseColorTexture; delete m.pbrMetallicRoughness.metallicRoughnessTexture }
    delete m.normalTexture; delete m.occlusionTexture; delete m.emissiveTexture
  }
  let text = JSON.stringify(json)
  while (text.length % 4 !== 0) text += ' '
  const jsonBytes = new TextEncoder().encode(text)
  const rest = buf.subarray(20 + jsonLen)
  const out = new Uint8Array(20 + jsonBytes.length + rest.length)
  const odv = new DataView(out.buffer)
  odv.setUint32(0, 0x46546C67, true); odv.setUint32(4, 2, true); odv.setUint32(8, out.length, true)
  odv.setUint32(12, jsonBytes.length, true); odv.setUint32(16, 0x4E4F534A, true)
  out.set(jsonBytes, 20); out.set(rest, 20 + jsonBytes.length)
  return out.buffer
}

/** Loads a sample GLB through the real importer (textures are stripped in Node). */
export async function loadSample (name: string): Promise<ImportedModel> {
  const buf = readFileSync(resolve(SAMPLES, name))
  return await importModelFromSources([{ name, data: stripGlbTextures(new Uint8Array(buf)) }])
}
