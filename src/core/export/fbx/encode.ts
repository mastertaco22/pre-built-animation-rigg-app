/**
 * Binary FBX (version 7400) encoder: a tree of named nodes, each with typed properties.
 * Layout follows the file format as written by Autodesk's SDK and Blender's exporter
 * (io_scene_fbx/encode_bin.py), which every major importer reads.
 */

export type FbxProp =
  | { t: 'C', v: boolean } // bool stored as a char
  | { t: 'Y', v: number } // int16
  | { t: 'I', v: number } // int32
  | { t: 'L', v: bigint | number } // int64
  | { t: 'F', v: number } // float32
  | { t: 'D', v: number } // float64
  | { t: 'S', v: string | Uint8Array } // string (may contain \x00\x01 name/class separators)
  | { t: 'R', v: Uint8Array } // raw bytes
  | { t: 'd', v: ArrayLike<number> } // float64 array
  | { t: 'f', v: ArrayLike<number> } // float32 array
  | { t: 'i', v: ArrayLike<number> } // int32 array
  | { t: 'l', v: ArrayLike<number | bigint> } // int64 array

export interface FbxNode {
  name: string
  props: FbxProp[]
  children: FbxNode[]
}

export function node (name: string, props: FbxProp[] = [], children: FbxNode[] = []): FbxNode {
  return { name, props, children }
}

// Property helpers.
export const I = (v: number): FbxProp => ({ t: 'I', v })
export const L = (v: bigint | number): FbxProp => ({ t: 'L', v })
export const D = (v: number): FbxProp => ({ t: 'D', v })
export const S = (v: string | Uint8Array): FbxProp => ({ t: 'S', v })
export const R = (v: Uint8Array): FbxProp => ({ t: 'R', v })
export const C = (v: boolean): FbxProp => ({ t: 'C', v })
export const Ad = (v: ArrayLike<number>): FbxProp => ({ t: 'd', v })
export const Ai = (v: ArrayLike<number>): FbxProp => ({ t: 'i', v })

/** "Name\x00\x01Class": how FBX stores an object's name together with its class. */
export function nameClass (name: string, cls: string): Uint8Array {
  const a = utf8(name); const b = utf8(cls)
  const out = new Uint8Array(a.length + 2 + b.length)
  out.set(a, 0); out[a.length] = 0; out[a.length + 1] = 1; out.set(b, a.length + 2)
  return out
}

const enc = new TextEncoder()
function utf8 (s: string): Uint8Array { return enc.encode(s) }

const HEAD_MAGIC = new Uint8Array([...utf8('Kaydara FBX Binary  '), 0x00, 0x1a, 0x00])
/** Fixed FileId / CreationTime / footer values (as Blender writes them; Autodesk tools accept these). */
export const FILE_ID = new Uint8Array([0x28, 0xb3, 0x2a, 0xeb, 0xb6, 0x24, 0xcc, 0xc2, 0xbf, 0xc8, 0xb0, 0x2a, 0xa9, 0x2b, 0xfc, 0xf1])
export const CREATION_TIME = '1970-01-01 10:00:00:000'
const FOOT_ID = new Uint8Array([0xfa, 0xbc, 0xab, 0x09, 0xd0, 0xc8, 0xd4, 0x66, 0xb1, 0x76, 0xfb, 0x83, 0x1c, 0xf7, 0x26, 0x7e])
const FOOT_MAGIC = new Uint8Array([0xf8, 0x5a, 0x8c, 0x6a, 0xde, 0xf5, 0xd9, 0x7e, 0xec, 0xe9, 0x0c, 0xe3, 0x75, 0x8f, 0x29, 0x0b])
const VERSION = 7400
const SENTINEL = 13 // uint32 x3 + 1 byte, all zero (FBX < 7500)

/** Optional zlib compressor for large arrays (FBX array encoding 1). */
export type Deflate = (data: Uint8Array) => Promise<Uint8Array>

/** zlib (RFC 1950) compression with the platform's CompressionStream, when available. */
export async function platformDeflate (data: Uint8Array): Promise<Uint8Array> {
  const CS = (globalThis as any).CompressionStream
  const stream = new Blob([data as BlobPart]).stream().pipeThrough(new CS('deflate'))
  return new Uint8Array(await new Response(stream).arrayBuffer())
}

export function canDeflate (): boolean { return typeof (globalThis as any).CompressionStream === 'function' }

/** Serialized property bytes (type code + payload). */
async function encodeProp (p: FbxProp, deflate: Deflate | null): Promise<Uint8Array> {
  const scalar = (size: number, write: (dv: DataView) => void): Uint8Array => {
    const out = new Uint8Array(1 + size)
    out[0] = p.t.charCodeAt(0)
    write(new DataView(out.buffer, 1))
    return out
  }
  switch (p.t) {
    case 'C': return scalar(1, dv => dv.setUint8(0, p.v ? 1 : 0))
    case 'Y': return scalar(2, dv => dv.setInt16(0, p.v, true))
    case 'I': return scalar(4, dv => dv.setInt32(0, p.v, true))
    case 'L': return scalar(8, dv => dv.setBigInt64(0, BigInt(p.v), true))
    case 'F': return scalar(4, dv => dv.setFloat32(0, p.v, true))
    case 'D': return scalar(8, dv => dv.setFloat64(0, p.v, true))
    case 'S':
    case 'R': {
      const bytes = typeof p.v === 'string' ? utf8(p.v) : p.v
      const out = new Uint8Array(5 + bytes.length)
      out[0] = p.t.charCodeAt(0)
      new DataView(out.buffer).setUint32(1, bytes.length, true)
      out.set(bytes, 5)
      return out
    }
    default: {
      const n = p.v.length
      const elem = p.t === 'd' || p.t === 'l' ? 8 : 4
      const raw = new Uint8Array(n * elem)
      const dv = new DataView(raw.buffer)
      for (let i = 0; i < n; i++) {
        const x = p.v[i]
        if (p.t === 'd') dv.setFloat64(i * 8, x as number, true)
        else if (p.t === 'f') dv.setFloat32(i * 4, x as number, true)
        else if (p.t === 'i') dv.setInt32(i * 4, x as number, true)
        else dv.setBigInt64(i * 8, BigInt(x), true)
      }
      let payload: Uint8Array = raw; let encoding = 0
      if (deflate !== null && raw.length > 256) {
        const z = await deflate(raw)
        if (z.length < raw.length) { payload = z; encoding = 1 }
      }
      const out = new Uint8Array(13 + payload.length)
      out[0] = p.t.charCodeAt(0)
      const h = new DataView(out.buffer)
      h.setUint32(1, n, true); h.setUint32(5, encoding, true); h.setUint32(9, payload.length, true)
      out.set(payload, 13)
      return out
    }
  }
}

interface Prepared { name: Uint8Array, props: Uint8Array[], propLen: number, children: Prepared[], size: number }

async function prepare (n: FbxNode, isLast: boolean, deflate: Deflate | null): Promise<Prepared> {
  const name = utf8(n.name)
  if (name.length > 255) throw new Error(`FBX node name too long: ${n.name}`)
  const props = await Promise.all(n.props.map(async p => await encodeProp(p, deflate)))
  const propLen = props.reduce((a, b) => a + b.length, 0)
  const children: Prepared[] = []
  for (let i = 0; i < n.children.length; i++) children.push(await prepare(n.children[i], i === n.children.length - 1, deflate))
  let size = 12 + 1 + name.length + propLen + children.reduce((a, c) => a + c.size, 0)
  // Nodes with children end with a null record; so do empty nodes (Blender's convention).
  if (children.length > 0 || (props.length === 0 && !isLast)) size += SENTINEL
  return { name, props, propLen, children, size }
}

function writeNode (p: Prepared, out: Uint8Array, dv: DataView, offset: number, isLast: boolean): number {
  const end = offset + p.size
  dv.setUint32(offset, end, true)
  dv.setUint32(offset + 4, p.props.length, true)
  dv.setUint32(offset + 8, p.propLen, true)
  out[offset + 12] = p.name.length
  out.set(p.name, offset + 13)
  let o = offset + 13 + p.name.length
  for (const b of p.props) { out.set(b, o); o += b.length }
  for (let i = 0; i < p.children.length; i++) o = writeNode(p.children[i], out, dv, o, i === p.children.length - 1)
  if (p.children.length > 0 || (p.props.length === 0 && !isLast)) o += SENTINEL // zeros
  if (o !== end) throw new Error(`FBX encoder size mismatch in ${new TextDecoder().decode(p.name)}`)
  return o
}

/** Encodes top-level nodes into a complete binary FBX file. */
export async function encodeFbx (top: FbxNode[], deflate: Deflate | null = canDeflate() ? platformDeflate : null): Promise<Uint8Array> {
  const prepared: Prepared[] = []
  for (let i = 0; i < top.length; i++) prepared.push(await prepare(top[i], i === top.length - 1, deflate))
  const header = HEAD_MAGIC.length + 4
  let bodyEnd = header + prepared.reduce((a, p) => a + p.size, 0) + SENTINEL
  // Footer: id, 4 zero bytes, padding to 16, version, 120 zeros, magic.
  let footer = FOOT_ID.length + 4
  let pad = ((bodyEnd + footer + 15) & ~15) - (bodyEnd + footer)
  if (pad === 0) pad = 16
  footer += pad + 4 + 120 + FOOT_MAGIC.length
  const out = new Uint8Array(bodyEnd + footer)
  const dv = new DataView(out.buffer)
  out.set(HEAD_MAGIC, 0)
  dv.setUint32(HEAD_MAGIC.length, VERSION, true)
  let o = header
  for (let i = 0; i < prepared.length; i++) o = writeNode(prepared[i], out, dv, o, i === prepared.length - 1)
  o += SENTINEL
  if (o !== bodyEnd) throw new Error('FBX encoder: body size mismatch')
  out.set(FOOT_ID, o); o += FOOT_ID.length + 4 + pad
  dv.setUint32(o, VERSION, true); o += 4 + 120
  out.set(FOOT_MAGIC, o)
  bodyEnd = o + FOOT_MAGIC.length
  if (bodyEnd !== out.length) throw new Error('FBX encoder: footer size mismatch')
  return out
}
