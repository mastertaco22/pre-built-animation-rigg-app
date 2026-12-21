/** Minimal GLB container reader/writer (glTF 2.0 binary). */

export interface GlbParts {
  json: any
  bin: Uint8Array | null
}

const MAGIC = 0x46546C67
const CHUNK_JSON = 0x4E4F534A
const CHUNK_BIN = 0x004E4942

export function readGlb (data: ArrayBuffer): GlbParts {
  const dv = new DataView(data)
  if (data.byteLength < 20 || dv.getUint32(0, true) !== MAGIC) throw new Error('Not a GLB file (bad magic).')
  if (dv.getUint32(4, true) !== 2) throw new Error('Unsupported GLB version.')
  const total = dv.getUint32(8, true)
  if (total > data.byteLength) throw new Error('GLB is truncated.')
  let offset = 12
  let json: any = null
  let bin: Uint8Array | null = null
  while (offset + 8 <= total) {
    const len = dv.getUint32(offset, true)
    const type = dv.getUint32(offset + 4, true)
    const start = offset + 8
    if (start + len > total) throw new Error('GLB chunk exceeds file length.')
    if (type === CHUNK_JSON) json = JSON.parse(new TextDecoder().decode(new Uint8Array(data, start, len)))
    else if (type === CHUNK_BIN) bin = new Uint8Array(data, start, len)
    offset = start + len
  }
  if (json === null) throw new Error('GLB has no JSON chunk.')
  return { json, bin }
}

export function writeGlb (json: any, bin: Uint8Array | null): ArrayBuffer {
  let text = JSON.stringify(json)
  const enc = new TextEncoder()
  let jsonBytes = enc.encode(text)
  while (jsonBytes.length % 4 !== 0) { text += ' '; jsonBytes = enc.encode(text) }
  const binPadded = bin !== null ? bin.length + ((4 - (bin.length % 4)) % 4) : 0
  const total = 12 + 8 + jsonBytes.length + (bin !== null ? 8 + binPadded : 0)
  const out = new Uint8Array(total)
  const dv = new DataView(out.buffer)
  dv.setUint32(0, MAGIC, true); dv.setUint32(4, 2, true); dv.setUint32(8, total, true)
  dv.setUint32(12, jsonBytes.length, true); dv.setUint32(16, CHUNK_JSON, true)
  out.set(jsonBytes, 20)
  if (bin !== null) {
    const o = 20 + jsonBytes.length
    dv.setUint32(o, binPadded, true); dv.setUint32(o + 4, CHUNK_BIN, true)
    out.set(bin, o + 8)
  }
  return out.buffer
}

const COMPONENT_SIZE: Record<number, number> = { 5120: 1, 5121: 1, 5122: 2, 5123: 2, 5125: 4, 5126: 4 }
const TYPE_COUNT: Record<string, number> = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT2: 4, MAT3: 9, MAT4: 16 }

/** Reads an accessor as plain numbers (normalized integer types are converted to 0..1). */
export function readAccessor (parts: GlbParts, index: number): { count: number, size: number, values: Float64Array } {
  const acc = parts.json.accessors[index]
  const size = TYPE_COUNT[acc.type]
  const out = new Float64Array(acc.count * size)
  if (acc.bufferView === undefined) return { count: acc.count, size, values: out }
  const view = parts.json.bufferViews[acc.bufferView]
  if (parts.bin === null) throw new Error('GLB has no binary chunk.')
  const compSize = COMPONENT_SIZE[acc.componentType]
  const stride = view.byteStride ?? compSize * size
  const base = (view.byteOffset ?? 0) + (acc.byteOffset ?? 0)
  const dv = new DataView(parts.bin.buffer, parts.bin.byteOffset, parts.bin.byteLength)
  for (let i = 0; i < acc.count; i++) {
    for (let c = 0; c < size; c++) {
      const o = base + i * stride + c * compSize
      let v: number
      switch (acc.componentType) {
        case 5126: v = dv.getFloat32(o, true); break
        case 5125: v = dv.getUint32(o, true); break
        case 5123: v = dv.getUint16(o, true); if (acc.normalized === true) v /= 65535; break
        case 5122: v = dv.getInt16(o, true); if (acc.normalized === true) v = Math.max(v / 32767, -1); break
        case 5121: v = dv.getUint8(o); if (acc.normalized === true) v /= 255; break
        default: v = dv.getInt8(o); if (acc.normalized === true) v = Math.max(v / 127, -1)
      }
      out[i * size + c] = v
    }
  }
  return { count: acc.count, size, values: out }
}
