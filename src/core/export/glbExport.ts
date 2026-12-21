import type { AnimationClip, Mesh } from 'three'
import { GLTFExporter } from 'three/examples/jsm/exporters/GLTFExporter.js'
import type { RigData } from '../rig/types'
import { buildSkinnedCreature, type SkinData } from '../rig/creature'
import { readGlb, writeGlb } from './glb'
import { inspectGlb, type GlbReport } from './glbInspect'
import { sanitizeName } from '../import/prepareModel'

export interface ExportClip {
  clip: AnimationClip
  /** Final clip name in the file. */
  name: string
  loop: boolean
}

export type LoopNaming = 'suffix' | 'plain'

export interface ExportOptions {
  name: string
  meshes: Mesh[]
  rig: RigData
  skins: SkinData[]
  clips: ExportClip[]
  /**
   * 'suffix' (default): looping clips are named "Walk-loop"; Godot's importer recognizes the
   *  suffix, turns on looping and imports the clip as "Walk".
   * 'plain': clip names are kept exactly; set loop mode in Godot's import dock yourself.
   */
  loopNaming?: LoopNaming
}

export class ExportError extends Error {
  constructor (message: string, readonly report?: GlbReport) { super(message) }
}

export interface ExportResult {
  data: ArrayBuffer
  report: GlbReport
  fileName: string
}

/** Unique, engine-safe clip names. */
export function finalClipNames (clips: Array<{ name: string, loop: boolean }>, loopNaming: LoopNaming): string[] {
  const used = new Set<string>()
  return clips.map(c => {
    let base = sanitizeName(c.name)
    let n = 2
    let candidate = base
    while (used.has(candidate.toLowerCase())) candidate = `${base}_${n++}`
    base = candidate
    used.add(base.toLowerCase())
    return c.loop && loopNaming === 'suffix' ? `${base}-loop` : base
  })
}

/**
 * Exports a rigged, animated creature as a GLB (glTF 2.0 binary) for Godot 4.
 * The scene is rebuilt from data (never from the live viewport) so preview state such as
 * weight-visualization materials or the current animation pose can never leak into the file.
 * The written file is parsed back and structurally validated before it is returned.
 */
export async function exportCreatureGlb (o: ExportOptions): Promise<ExportResult> {
  if (o.clips.length === 0) throw new ExportError('Select at least one animation to export.')
  const creatureName = sanitizeName(o.name)
  const creature = buildSkinnedCreature(o.meshes, o.rig, o.skins, creatureName)
  creature.skeleton.skeleton.pose()

  const loopNaming = o.loopNaming ?? 'suffix'
  const names = finalClipNames(o.clips.map(c => ({ name: c.name, loop: c.loop })), loopNaming)
  const clips = o.clips.map((c, i) => {
    const clone = c.clip.clone()
    clone.name = names[i]
    return clone
  })

  const exporter = new GLTFExporter()
  let result: unknown
  try {
    result = await exporter.parseAsync(creature.root, {
      binary: true,
      animations: clips,
      onlyVisible: false,
      trs: true
    })
  } catch (e) {
    throw new ExportError(`The GLB writer failed: ${(e as Error).message}`)
  }
  if (!(result instanceof ArrayBuffer)) throw new ExportError('The GLB writer did not produce binary data.')

  // Annotate animations (loop flag, original name) and the asset generator.
  const parts = readGlb(result)
  parts.json.asset = { ...parts.json.asset, generator: 'Creature Animation Studio (three.js GLTFExporter)' }
  ;(parts.json.animations ?? []).forEach((a: any, i: number) => {
    a.extras = { ...(a.extras ?? {}), loop: o.clips[i].loop, displayName: sanitizeName(o.clips[i].name) }
  })
  const scene = parts.json.scenes?.[parts.json.scene ?? 0]
  if (scene !== undefined) scene.extras = { ...(scene.extras ?? {}), creatureRig: o.rig.templateId }
  const data = writeGlb(parts.json, parts.bin !== null ? new Uint8Array(parts.bin) : null)

  const report = inspectGlb(data)
  if (!report.ok) throw new ExportError(`The exported file failed validation: ${report.errors.join(' ')}`, report)
  if (report.animations.length !== clips.length) throw new ExportError(`Expected ${clips.length} animations in the file but found ${report.animations.length}.`, report)
  return { data, report, fileName: `${creatureName}.glb` }
}
