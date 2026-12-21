import JSZip from 'jszip'
import type { ImportSource } from '../import/ModelImporter'
import type { ModelTransform } from '../types'
import type { BodyTypeId, MarkerPositions, RigData } from '../rig/types'
import type { SkinData } from '../rig/creature'
import type { AnimSetting } from '../anim/settings'
import type { LoopNaming } from '../export/glbExport'
import { TEMPLATES } from '../rig/templates'

/**
 * Everything needed to reopen a creature exactly as it was left: the original model files,
 * orientation, body type, markers, the generated rig with its (possibly hand-painted) weights,
 * and the animation settings.
 */
export interface ProjectData {
  name: string
  bodyType: BodyTypeId
  transform: ModelTransform
  markers: MarkerPositions
  confirmed: Record<string, boolean>
  anims: AnimSetting[]
  loopNaming: LoopNaming
  rig: RigData | null
  /** One entry per mesh of the imported model, in import order. */
  skins: SkinData[] | null
  sources: ImportSource[]
}

export const PROJECT_EXTENSION = '.creature'
const FORMAT = 'creature-animation-studio-project'
const VERSION = 1

export class ProjectError extends Error {}

interface Manifest {
  format: string
  version: number
  savedAt: string
  project: Omit<ProjectData, 'sources' | 'skins'> & {
    sources: string[]
    skins: Array<{ vertices: number }> | null
  }
}

/** Packs a project into a .creature file (a ZIP archive: project.json, model files, weights). */
export async function saveProjectFile (p: ProjectData): Promise<Uint8Array> {
  const zip = new JSZip()
  const manifest: Manifest = {
    format: FORMAT,
    version: VERSION,
    savedAt: new Date().toISOString(),
    project: {
      ...p,
      sources: p.sources.map(s => s.name),
      skins: p.skins?.map(s => ({ vertices: s.indices.length / 4 })) ?? null
    }
  }
  zip.file('project.json', JSON.stringify(manifest, null, 1))
  for (const s of p.sources) zip.file(`model/${s.name}`, s.data)
  p.skins?.forEach((s, i) => {
    zip.file(`weights/${i}.indices.bin`, new Uint8Array(s.indices.buffer, s.indices.byteOffset, s.indices.byteLength).slice())
    zip.file(`weights/${i}.weights.bin`, new Uint8Array(s.weights.buffer, s.weights.byteOffset, s.weights.byteLength).slice())
  })
  zip.file('README.txt', 'Creature Animation Studio project. Open it with "Open project" in the studio.\nThe original model files are in model/.\n')
  return await zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE', compressionOptions: { level: 6 } })
}

/** Reads a .creature file. Throws ProjectError with a readable message when it is not valid. */
export async function loadProjectFile (data: ArrayBuffer | Uint8Array): Promise<ProjectData> {
  let zip: JSZip
  try { zip = await JSZip.loadAsync(data) } catch { throw new ProjectError('This is not a Creature Animation Studio project file.') }
  const mf = zip.file('project.json')
  if (mf === null) throw new ProjectError('The project file has no project.json.')
  let manifest: Manifest
  try { manifest = JSON.parse(await mf.async('string')) } catch { throw new ProjectError('project.json is damaged.') }
  if (manifest.format !== FORMAT) throw new ProjectError('This is not a Creature Animation Studio project file.')
  if (manifest.version > VERSION) throw new ProjectError('This project was saved by a newer version of the studio.')
  const p = manifest.project
  if (!TEMPLATES.some(t => t.id === p.bodyType)) throw new ProjectError(`Unknown body type "${p.bodyType}".`)

  const sources: ImportSource[] = []
  for (const name of p.sources) {
    const f = zip.file(`model/${name}`)
    if (f === null) throw new ProjectError(`The model file "${name}" is missing from the project.`)
    const bytes = await f.async('uint8array')
    sources.push({ name, data: bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer })
  }
  let skins: SkinData[] | null = null
  if (p.skins !== null && p.rig !== null) {
    skins = []
    for (let i = 0; i < p.skins.length; i++) {
      const fi = zip.file(`weights/${i}.indices.bin`)
      const fw = zip.file(`weights/${i}.weights.bin`)
      if (fi === null || fw === null) { skins = null; break }
      const ib = await fi.async('uint8array'); const wb = await fw.async('uint8array')
      const indices = new Uint16Array(ib.buffer.slice(ib.byteOffset, ib.byteOffset + ib.byteLength))
      const weights = new Float32Array(wb.buffer.slice(wb.byteOffset, wb.byteOffset + wb.byteLength))
      if (indices.length !== p.skins[i].vertices * 4 || weights.length !== indices.length) { skins = null; break }
      skins.push({ indices, weights })
    }
  }
  return { ...p, sources, skins, rig: skins === null ? null : p.rig }
}
