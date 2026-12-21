import { bakeTransform, centeringOffset } from '../../src/core/import/prepareModel'
import { IDENTITY_TRANSFORM, type ModelTransform } from '../../src/core/types'
import { CollisionMesh } from '../../src/core/util/CollisionMesh'
import { suggestMarkers } from '../../src/core/rig/suggest'
import { buildRig } from '../../src/core/rig/RigBuilder'
import { computeSkin } from '../../src/core/skin/autoSkin'
import { skinRequestFromMeshes } from '../../src/core/skin/skinClient'
import type { BodyTemplate } from '../../src/core/rig/types'
import { loadSample } from './helpers'

/** Runs the full single-creature pipeline headless (what the UI does, minus the clicking). */
export async function rigSample (file: string, template: BodyTemplate, transform: Partial<ModelTransform> = {}) {
  const model = await loadSample(file)
  const t: ModelTransform = { ...IDENTITY_TRANSFORM, ...transform }
  t.offset = centeringOffset(model.meshes, t)
  const meshes = bakeTransform(model.meshes, t)
  const collision = new CollisionMesh(meshes)
  const markers = suggestMarkers(template, collision)
  const rig = buildRig(template, markers, { size: collision.diag, collision })
  const skin = computeSkin(skinRequestFromMeshes(meshes, rig))
  return { model, meshes, collision, markers, rig, skin }
}
