import { Vector3, type AnimationClip, type Mesh } from 'three'
import { importModelFromSources, type ImportedModel, type ImportSource } from '../import/ModelImporter'
import { bakeTransform, centeringOffset, computeBounds, fitScale } from '../import/prepareModel'
import { IDENTITY_TRANSFORM, type ModelTransform } from '../types'
import { CollisionMesh } from '../util/CollisionMesh'
import { getTemplate } from '../rig/templates'
import type { BodyTypeId, RigData } from '../rig/types'
import { suggestMarkers } from '../rig/suggest'
import { applyLayout, type MarkerLayout } from '../rig/layout'
import { buildRig } from '../rig/RigBuilder'
import { computeSkinAsync, skinRequestFromMeshes } from '../skin/skinClient'
import { analyzeRig, type RigInfo } from '../anim/rigInfo'
import { buildClip } from '../anim/clipBuilder'
import { animAvailable, templateById } from '../anim/library/templates'
import type { AnimSetting } from '../anim/settings'
import { exportCreatureGlb, type ExportResult, type LoopNaming } from '../export/glbExport'
import type { ProjectData } from './projectFile'

/** Initial orientation for a freshly imported model: fixes absurd scales and stands it on the ground. */
export function defaultTransform (model: ImportedModel): ModelTransform {
  const t: ModelTransform = { ...IDENTITY_TRANSFORM }
  const maxDim = computeBounds(model.meshes).getSize(new Vector3()).length()
  if (maxDim > 100 || maxDim < 0.01) t.scale = fitScale(model.meshes, 1.5)
  t.offset = centeringOffset(model.meshes, t)
  return t
}

export interface PreparedProject {
  model: ImportedModel
  baked: Mesh[]
  collision: CollisionMesh
}

/** Re-imports a project's model files and applies its orientation. */
export async function prepareProject (p: Pick<ProjectData, 'sources' | 'transform'>): Promise<PreparedProject> {
  const model = await importModelFromSources(p.sources)
  const baked = bakeTransform(model.meshes, p.transform)
  return { model, baked, collision: new CollisionMesh(baked) }
}

/** Creates a new (not yet rigged) project from model files, with automatic marker suggestions. */
export async function newProject (sources: ImportSource[], bodyType: BodyTypeId, anims: AnimSetting[], loopNaming: LoopNaming): Promise<ProjectData> {
  const model = await importModelFromSources(sources)
  const transform = defaultTransform(model)
  const baked = bakeTransform(model.meshes, transform)
  const markers = suggestMarkers(getTemplate(bodyType), new CollisionMesh(baked))
  return { name: model.name, bodyType, transform, markers, confirmed: {}, anims: anims.map(a => ({ ...a })), loopNaming, rig: null, skins: null, sources: model.sources }
}

/** Rig half-width measurement used to keep lying poses above the floor. */
export function measureBodyHalfWidth (rig: RigData, collision: CollisionMesh, markers: ProjectData['markers']): void {
  const spine = markers.spine ?? markers.pelvis ?? markers.body ?? markers.thorax ?? markers.center ?? markers.body_2
  const halfWidth = spine !== undefined ? collision.thicknessAlong(spine, [1, 0, 0]) / 2 : 0
  rig.metrics = { bodyHalfWidth: halfWidth > 0 ? halfWidth : undefined }
}

export function rigInfoOf (rig: RigData): RigInfo {
  return analyzeRig(rig, rig.metrics?.bodyHalfWidth !== undefined ? { bodyHalfWidth: rig.metrics.bodyHalfWidth } : undefined)
}

/**
 * Places markers (from a saved layout, or automatic suggestions), builds the rig and computes
 * the skin weights. Returns the updated project.
 */
export async function autoRigProject (p: ProjectData, opts: { layout?: MarkerLayout | null, keepMarkers?: boolean } = {}): Promise<ProjectData> {
  const { baked, collision } = await prepareProject(p)
  const template = getTemplate(p.bodyType)
  const markers = opts.keepMarkers === true
    ? p.markers
    : opts.layout !== undefined && opts.layout !== null ? applyLayout(opts.layout, template, collision) : suggestMarkers(template, collision)
  const rig = buildRig(template, markers, { size: collision.diag, collision })
  measureBodyHalfWidth(rig, collision, markers)
  const res = await computeSkinAsync(skinRequestFromMeshes(baked, rig))
  return { ...p, markers, rig, skins: res.perMesh }
}

/** Builds the clips to export for a rig from the animation settings (unavailable ones skipped). */
export function buildExportClips (info: RigInfo, bodyType: BodyTypeId, anims: AnimSetting[]): Array<{ clip: AnimationClip, name: string, loop: boolean }> {
  const body = getTemplate(bodyType)
  const out: Array<{ clip: AnimationClip, name: string, loop: boolean }> = []
  for (const a of anims) {
    if (!a.selected) continue
    const t = templateById(a.id)
    if (t === undefined || !animAvailable(t, body)) continue
    const spec = t.create(info, { intensity: a.intensity })
    spec.loop = a.loop
    out.push({ clip: buildClip(info, spec, a.name, { speed: a.speed }), name: a.name, loop: a.loop })
  }
  return out
}

/** Exports a rigged project as a validated GLB, using the given animation settings. */
export async function exportProject (p: ProjectData, anims: AnimSetting[] = p.anims, loopNaming: LoopNaming = p.loopNaming): Promise<ExportResult> {
  if (p.rig === null || p.skins === null) throw new Error(`"${p.name}" has no rig yet.`)
  const { baked } = await prepareProject(p)
  if (baked.length !== p.skins.length) throw new Error(`"${p.name}": the model no longer matches its saved weights.`)
  const info = rigInfoOf(p.rig)
  return await exportCreatureGlb({ name: p.name, meshes: baked, rig: p.rig, skins: p.skins, clips: buildExportClips(info, p.bodyType, anims), loopNaming })
}
