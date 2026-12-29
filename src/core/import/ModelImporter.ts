import { LoadingManager, type AnimationClip, type Material, type Mesh, type MeshStandardMaterial, type Object3D } from 'three'
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js'
import { DRACOLoader } from 'three/examples/jsm/loaders/DRACOLoader.js'
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js'
import { FBXLoader } from 'three/examples/jsm/loaders/FBXLoader.js'
import { OBJLoader } from 'three/examples/jsm/loaders/OBJLoader.js'
import { MTLLoader } from 'three/examples/jsm/loaders/MTLLoader.js'
import { prepareModel, type PreparedModel } from './prepareModel'
import { ImportError } from './errors'

export type ImportFormat = 'glb' | 'gltf' | 'fbx' | 'obj'

export { ImportError }

export interface ImportSource {
  name: string
  data: ArrayBuffer
}

export interface ImportedModel extends PreparedModel {
  name: string
  format: ImportFormat
  /** The original bytes of the main file plus companions, so projects can be saved and reopened. */
  sources: ImportSource[]
  /** Animations that came with the file (informational only; the app creates its own). */
  originalClips: AnimationClip[]
}

const MAIN_PRIORITY: ImportFormat[] = ['glb', 'gltf', 'fbx', 'obj']
const SUPPORTED_COMPANIONS = ['bin', 'png', 'jpg', 'jpeg', 'webp', 'ktx2', 'tga', 'bmp', 'mtl', 'gif']

export function extensionOf (name: string): string {
  const i = name.lastIndexOf('.')
  return i < 0 ? '' : name.slice(i + 1).toLowerCase()
}

function baseName (path: string): string {
  const clean = decodeURIComponent(path.split('?')[0].split('#')[0])
  const parts = clean.split(/[\\/]/)
  return parts[parts.length - 1].toLowerCase()
}

/** glTF extensions a file may *require* that this importer can decode. */
const SUPPORTED_REQUIRED = new Set([
  'KHR_mesh_quantization', 'EXT_meshopt_compression', 'KHR_meshopt_compression', 'KHR_draco_mesh_compression',
  'KHR_texture_transform', 'KHR_materials_unlit', 'KHR_materials_emissive_strength'
])
const EXTENSION_HELP: Record<string, string> = {
  KHR_texture_basisu: 'KTX2 / Basis compressed textures',
  EXT_texture_webp: 'WebP textures',
  EXT_texture_avif: 'AVIF textures'
}

/** Reads the extensionsRequired list of a .glb or .gltf without loading the file. */
export function requiredGltfExtensions (data: ArrayBuffer, isGlb: boolean): string[] {
  try {
    let text: string
    if (isGlb) {
      const dv = new DataView(data)
      const len = dv.getUint32(12, true)
      text = new TextDecoder().decode(new Uint8Array(data, 20, len))
    } else {
      text = new TextDecoder().decode(data)
    }
    const json = JSON.parse(text)
    return Array.isArray(json.extensionsRequired) ? json.extensionsRequired.map(String) : []
  } catch {
    return []
  }
}

let draco: DRACOLoader | null = null
/** Draco decoding runs in a Web Worker with the decoder files bundled in /draco (browser and desktop app only). */
function dracoLoader (): DRACOLoader | null {
  if (typeof Worker === 'undefined' || typeof document === 'undefined') return null
  if (draco === null) {
    draco = new DRACOLoader()
    draco.setDecoderPath(new URL('./draco/', document.baseURI).href)
  }
  return draco
}

/** Picks the primary model file among a set of dropped files. */
export function pickMainFile (names: string[]): { name: string, format: ImportFormat } {
  for (const fmt of MAIN_PRIORITY) {
    const found = names.find(n => extensionOf(n) === fmt)
    if (found !== undefined) return { name: found, format: fmt }
  }
  const exts = names.map(n => '.' + extensionOf(n)).join(', ')
  throw new ImportError(
    'Unsupported file type.',
    `Got ${exts || 'no files'}. Please import a .glb, .gltf, .fbx or .obj file (GLB works best).`
  )
}

/**
 * Loads a model from raw file buffers. Companion files (a .gltf's .bin and textures,
 * an .obj's .mtl and textures) are resolved by file name.
 */
export async function importModelFromSources (sources: ImportSource[]): Promise<ImportedModel> {
  const read = await readModel(sources)
  try {
    const prepared = prepareModel(read.root)
    prepared.warnings.unshift(...read.warnings)
    return { ...prepared, name: read.name, format: read.format, sources, originalClips: read.clips }
  } catch (err) {
    throw readError(err, sources)
  }
}

export interface ReadModel {
  /** The scene as it is in the file: nodes, skeleton, materials. */
  root: Object3D
  clips: AnimationClip[]
  name: string
  format: ImportFormat
  warnings: string[]
}

function readError (err: unknown, sources: ImportSource[]): ImportError {
  if (err instanceof ImportError) return err
  const msg = err instanceof Error ? err.message : String(err)
  return new ImportError(`Could not read "${pickMainFile(sources.map(s => s.name)).name}". The file may be broken or use unsupported features.`, msg)
}

/** The roughness the photo-to-3D engine wrote before it said that its creatures are not metal. */
const ENGINE_ROUGHNESS = 0.9036

/**
 * Models made from a photo by earlier versions do not say how metallic they are, which glTF reads as
 * solid metal: dark creatures then look almost black. They are skin and scales, not metal.
 */
function notMetal (root: Object3D): void {
  root.traverse(o => {
    const material = (o as Mesh).material as Material | Material[] | undefined
    if (material === undefined) return
    for (const m of (Array.isArray(material) ? material : [material]) as MeshStandardMaterial[]) {
      if (m.metalness === 1 && m.metalnessMap === null && Math.abs(m.roughness - ENGINE_ROUGHNESS) < 1e-3) m.metalness = 0
    }
  })
}

/**
 * Reads a model file without changing it. `onTextures` is called when separate texture files have
 * finished loading (FBX and OBJ load them after the model).
 */
export async function readModel (sources: ImportSource[], onTextures?: () => void): Promise<ReadModel> {
  if (sources.length === 0) throw new ImportError('No file was provided.')
  const main = pickMainFile(sources.map(s => s.name))
  const mainSource = sources.find(s => s.name === main.name)!
  if (mainSource.data.byteLength === 0) throw new ImportError('The file is empty.', main.name)

  const unknown = sources.filter(s => s !== mainSource && !SUPPORTED_COMPANIONS.includes(extensionOf(s.name)) && !MAIN_PRIORITY.includes(extensionOf(s.name) as ImportFormat))
  const warnings: string[] = unknown.map(s => `Ignored unrecognized file "${s.name}".`)

  // Map companion file names -> object URLs so loaders can find textures / buffers.
  const urlMap = new Map<string, string>()
  const created: string[] = []
  const canCreateUrls = typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function' && typeof Blob !== 'undefined'
  if (canCreateUrls) {
    for (const s of sources) {
      if (s === mainSource) continue
      const url = URL.createObjectURL(new Blob([s.data]))
      created.push(url)
      urlMap.set(baseName(s.name), url)
    }
  }
  const missing: string[] = []
  const manager = new LoadingManager(onTextures)
  manager.setURLModifier((url: string) => {
    if (url.startsWith('data:') || url.startsWith('blob:')) return url
    const mapped = urlMap.get(baseName(url))
    if (mapped !== undefined) return mapped
    missing.push(baseName(url))
    return url
  })

  try {
    let root: Object3D
    let clips: AnimationClip[] = []
    switch (main.format) {
      case 'glb':
      case 'gltf': {
        if (main.format === 'glb') checkGlbHeader(mainSource.data)
        const required = requiredGltfExtensions(mainSource.data, main.format === 'glb')
        const dracoAvailable = dracoLoader() !== null
        const unsupported = required.filter(e => !SUPPORTED_REQUIRED.has(e) || (e === 'KHR_draco_mesh_compression' && !dracoAvailable))
        if (unsupported.length > 0) {
          throw new ImportError(
            `"${main.name}" uses ${unsupported.map(e => EXTENSION_HELP[e] ?? e).join(', ')}, which this app cannot decode.`,
            'Re-export the model without that compression (for example from Blender, or with glTF-Transform: `gltf-transform copy` keeps the mesh but drops the compression).'
          )
        }
        const loader = new GLTFLoader(manager)
        loader.setMeshoptDecoder(MeshoptDecoder)
        const dl = dracoLoader()
        if (dl !== null) loader.setDRACOLoader(dl)
        const data = main.format === 'glb' ? mainSource.data : new TextDecoder().decode(mainSource.data)
        const gltf = await withTimeout(loader.parseAsync(data as any, ''), 60000, 'Timed out while reading the glTF file.')
        root = gltf.scene ?? gltf.scenes?.[0]
        if (root === undefined) throw new ImportError('The glTF file contains no scene.')
        clips = gltf.animations ?? []
        if (/^Creature Auto Rigger|mikedh\/trimesh/.test(gltf.asset?.generator ?? '')) notMetal(root)
        break
      }
      case 'fbx': {
        const loader = new FBXLoader(manager)
        root = loader.parse(mainSource.data, '')
        clips = (root as any).animations ?? []
        break
      }
      case 'obj': {
        const text = new TextDecoder().decode(mainSource.data)
        const loader = new OBJLoader(manager)
        const mtlSource = sources.find(s => extensionOf(s.name) === 'mtl')
        if (mtlSource !== undefined) {
          const mtl = new MTLLoader(manager).parse(new TextDecoder().decode(mtlSource.data), '')
          mtl.preload()
          loader.setMaterials(mtl)
        }
        root = loader.parse(text)
        break
      }
    }
    if (missing.length > 0) {
      warnings.push(`Missing companion files (textures may be absent): ${[...new Set(missing)].join(', ')}. Tip: drop the model together with its texture files, or use GLB.`)
    }
    return { root, clips, name: stripExtension(main.name), format: main.format, warnings }
  } catch (err) {
    throw readError(err, sources)
  } finally {
    // Textures have been decoded by now; keep URLs alive briefly for async image decoding.
    setTimeout(() => created.forEach(u => URL.revokeObjectURL(u)), 30000)
  }
}

export async function importModelFiles (files: File[]): Promise<ImportedModel> {
  const sources = await Promise.all(files.map(async f => ({ name: f.name, data: await f.arrayBuffer() })))
  return await importModelFromSources(sources)
}

function stripExtension (name: string): string {
  const i = name.lastIndexOf('.')
  return i > 0 ? name.slice(0, i) : name
}

function checkGlbHeader (data: ArrayBuffer): void {
  if (data.byteLength < 20) throw new ImportError('This GLB file is too small to be valid.')
  const view = new DataView(data)
  const magic = view.getUint32(0, true)
  if (magic !== 0x46546C67) throw new ImportError('This is not a valid GLB file (bad header).', 'Expected the "glTF" magic bytes at the start of the file.')
  const version = view.getUint32(4, true)
  if (version !== 2) throw new ImportError(`Unsupported glTF version ${version}. Only glTF 2.0 is supported.`)
}

async function withTimeout<T> (p: Promise<T>, ms: number, message: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<never>((_resolve, reject) => { timer = setTimeout(() => reject(new ImportError(message)), ms) })
  try {
    return await Promise.race([p, timeout])
  } finally {
    if (timer !== undefined) clearTimeout(timer)
  }
}
