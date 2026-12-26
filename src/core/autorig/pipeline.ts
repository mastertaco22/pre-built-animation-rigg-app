import { Vector3, type Mesh } from 'three'
import { bakeTransform, centeringOffset, computeBounds, fitScale } from '../import/prepareModel'
import { IDENTITY_TRANSFORM, type ModelTransform } from '../types'
import { CollisionMesh } from '../util/CollisionMesh'
import { getTemplate } from '../rig/templates'
import type { BodyTypeId, MarkerPositions, RigData } from '../rig/types'
import { suggestMarkers } from '../rig/suggest'
import type { BodyHints } from '../rig/anatomy'
import { buildRig } from '../rig/RigBuilder'
import type { SkinData } from '../rig/creature'
import { computeSkinAsync, skinRequestFromMeshes } from '../skin/skinClient'
import { detectCharacter, type Detection } from '../detect/detect'

/**
 * The one-click auto-rig pipeline:
 *   1. normalize units and stand the model on the ground,
 *   2. detect the kind of character and turn it to face forward (+Z),
 *   3. place the joints from the body shape,
 *   4. build the skeleton,
 *   5. compute skin weights (bone heat, in a Web Worker).
 */

export type ProgressFn = (fraction: number, label: string) => void

/** Starting orientation for a freshly imported model: sensible units, centered, on the ground. */
export function initialTransform (meshes: Mesh[]): ModelTransform {
  const t: ModelTransform = { ...IDENTITY_TRANSFORM }
  const diag = computeBounds(meshes).getSize(new Vector3()).length()
  // Files authored in centimeters (common for FBX) are converted to meters; anything still
  // absurd is fitted to a human-ish size so the detection and skinning tolerances work.
  if (diag > 100) t.scale = diag / 100 < 100 ? 0.01 : fitScale(meshes, 1.5)
  else if (diag < 0.01) t.scale = fitScale(meshes, 1.5)
  t.offset = centeringOffset(meshes, t)
  return t
}

export interface Oriented {
  transform: ModelTransform
  detection: Detection
}

/**
 * Detects the character. With `orient` the facing is also detected (the model's current
 * rotation must make it stand upright); without it, the given facing is kept.
 */
export function detectAndOrient (meshes: Mesh[], transform: ModelTransform, orient = true, camera?: [number, number, number]): Oriented {
  const detection = detectCharacter(meshes, transform, { orient, camera })
  const t: ModelTransform = { ...transform, forwardYaw: detection.forwardYaw }
  t.offset = centeringOffset(meshes, t)
  return { transform: t, detection }
}

export interface Placed {
  baked: Mesh[]
  collision: CollisionMesh
  markers: MarkerPositions
}

/** Bakes the orientation and places the joints for a body type. */
export function placeJoints (meshes: Mesh[], transform: ModelTransform, bodyType: BodyTypeId, hints: BodyHints = {}): Placed {
  const baked = bakeTransform(meshes, transform)
  const collision = new CollisionMesh(baked)
  const markers = suggestMarkers(getTemplate(bodyType), collision, hints)
  return { baked, collision, markers }
}

export interface Rigged {
  rig: RigData
  skins: SkinData[]
  stats: { bones: number, vertices: number, ms: number, invisible: number }
}

/** Builds the skeleton from joint positions and skins the (already oriented) meshes to it. */
export async function rigAndSkin (baked: Mesh[], collision: CollisionMesh, bodyType: BodyTypeId, markers: MarkerPositions, onProgress?: ProgressFn): Promise<Rigged> {
  const t0 = performance.now()
  const rig = buildRig(getTemplate(bodyType), markers, { size: collision.diag, collision })
  onProgress?.(0.05, 'Skeleton built')
  const res = await computeSkinAsync(skinRequestFromMeshes(baked, rig), (f, label) => onProgress?.(0.05 + f * 0.95, label))
  const vertices = baked.reduce((a, m) => a + m.geometry.getAttribute('position').count, 0)
  return { rig, skins: res.perMesh, stats: { bones: rig.bones.length, vertices, ms: performance.now() - t0, invisible: res.stats.invisibleVertices } }
}
