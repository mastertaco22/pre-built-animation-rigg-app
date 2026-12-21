import { LoadingManager, type Object3D, type AnimationClip } from 'three'
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js'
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
  const manager = new LoadingManager()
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
        const loader = new GLTFLoader(manager)
        const data = main.format === 'glb' ? mainSource.data : new TextDecoder().decode(mainSource.data)
        if (main.format === 'glb') checkGlbHeader(mainSource.data)
        const gltf = await withTimeout(loader.parseAsync(data as any, ''), 60000, 'Timed out while reading the glTF file.')
        root = gltf.scene ?? gltf.scenes?.[0]
        if (root === undefined) throw new ImportError('The glTF file contains no scene.')
        clips = gltf.animations ?? []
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
    const prepared = prepareModel(root)
    if (missing.length > 0) {
      warnings.push(`Missing companion files (textures may be absent): ${[...new Set(missing)].join(', ')}. Tip: drop the model together with its texture files, or use GLB.`)
    }
    prepared.warnings.unshift(...warnings)
    return {
      ...prepared,
      name: stripExtension(main.name),
      format: main.format,
      sources,
      originalClips: clips
    }
  } catch (err) {
    if (err instanceof ImportError) throw err
    const msg = err instanceof Error ? err.message : String(err)
    throw new ImportError(`Could not read "${main.name}". The file may be broken or use unsupported features.`, msg)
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
