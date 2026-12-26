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
import { proxySkin } from '../skin/proxySkin'
import { detectCharacter, type Detection } from '../detect/detect'
import { COARSE, mirrorSymmetry, straightenSafely, type StraightenResult } from '../pose/straighten'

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
  /** The limbs were traced along the model's curve skeleton (not only guessed from its shape). */
  traced: boolean
}

/** Bakes the orientation and places the joints for a body type. */
export function placeJoints (meshes: Mesh[], transform: ModelTransform, bodyType: BodyTypeId, hints: BodyHints = {}): Placed {
  const baked = bakeTransform(meshes, transform)
  const collision = new CollisionMesh(baked)
  const info: { traced?: boolean } = {}
  const markers = suggestMarkers(getTemplate(bodyType), collision, hints, info)
  return { baked, collision, markers, traced: info.traced === true }
}

export interface Rigged {
  rig: RigData
  skins: SkinData[]
  stats: { bones: number, vertices: number, ms: number, invisible: number }
}

/** Builds the skeleton from joint positions and skins the (already oriented) meshes to it. */
export async function rigAndSkin (baked: Mesh[], collision: CollisionMesh, bodyType: BodyTypeId, markers: MarkerPositions, onProgress?: ProgressFn, quick = false): Promise<Rigged> {
  const t0 = performance.now()
  const rig = buildRig(getTemplate(bodyType), markers, { size: collision.diag, collision })
  onProgress?.(0.05, 'Skeleton built')
  const progress = (f: number, label: string): void => onProgress?.(0.05 + f * 0.95, label)
  const req = skinRequestFromMeshes(baked, rig)
  // Quick: big meshes are skinned through a simplified copy (only for reading the pose).
  const res = quick ? await proxySkin(req, async r => await computeSkinAsync(r, progress)) : await computeSkinAsync(req, progress)
  const vertices = baked.reduce((a, m) => a + m.geometry.getAttribute('position').count, 0)
  return { rig, skins: res.perMesh, stats: { bones: rig.bones.length, vertices, ms: performance.now() - t0, invisible: res.stats.invisibleVertices } }
}

/** Body types whose limbs are traced well enough to straighten them. */
export const STRAIGHTENABLE: BodyTypeId[] = ['humanoid', 'biped', 'quadruped', 'dragon']

export interface StraightPlaced {
  /** Joints on the model that will be rigged (the straightened one when straightened). */
  placed: Placed
  /** The straightened model (creature space, on the ground), or null when kept as it was. */
  straight: Mesh[] | null
  result: StraightenResult | null
  /** Why the model was kept as it was (when straight is null). */
  reason?: string
  /** Mirror symmetry (0..1) before and after each straightening round. */
  symmetry?: number[]
}

/**
 * Places the joints, and first straightens the model into a symmetric pose where that is safe
 * (pose/straighten.ts): a first rig finds the limbs, the mesh is bent into the symmetric pose
 * with that rig's skin weights, and the joints are then placed again on the straightened model.
 * The original is kept when the limbs could not be traced on it, or not on the straightened one.
 */
export async function placeStraightened (meshes: Mesh[], transform: ModelTransform, bodyType: BodyTypeId, onProgress?: ProgressFn): Promise<StraightPlaced> {
  const original = placeJoints(meshes, transform, bodyType)
  if (!STRAIGHTENABLE.includes(bodyType)) return { placed: original, straight: null, result: null, reason: 'not done for this body type' }
  if (!original.traced) return { placed: original, straight: null, result: null, reason: 'the limbs could not be traced' }
  let placed = original
  let straight: Mesh[] | null = null
  let first: StraightenResult | null = null
  const symmetry: number[] = []
  // Twice: parts fused to the body (stubby legs) follow their bones only partly the first time.
  for (let pass = 0; pass < STRAIGHTEN_PASSES; pass++) {
    const label = pass === 0 ? 'Reading the pose…' : 'Checking the pose…'
    onProgress?.(pass / STRAIGHTEN_PASSES, label)
    const rigged = await rigAndSkin(placed.baked, placed.collision, bodyType, placed.markers, (f) => onProgress?.((pass + f * 0.9) / STRAIGHTEN_PASSES, label), true)
    let allowEven = true
    let accepted: { mesh: Mesh[], placed: Placed } | null = null
    let result: StraightenResult
    for (;;) {
      result = straightenSafely(placed.baked, rigged.rig, rigged.skins, allowEven)
      if (pass === 0 && (first === null || result.meshes !== null)) first = result
      if (result.meshes === null) break
      const centered = { ...IDENTITY_TRANSFORM, offset: centeringOffset(result.meshes, IDENTITY_TRANSFORM) }
      const next = bakeTransform(result.meshes, centered)
      const again = placeJoints(next, IDENTITY_TRANSFORM, bodyType)
      // Evening out is kept only when the model really became more symmetric; a T-pose without it.
      const before = mirrorSymmetry(placed.collision.welded.positions, COARSE)
      const after = mirrorSymmetry(again.collision.welded.positions, COARSE)
      symmetry.push(before, after)
      if (result.evened && after < before + 0.005) {
        if (allowEven && result.tpose) { allowEven = false; continue }
        if (pass === 0) first = { ...result, meshes: null, reason: 'straightening did not make the model more symmetric' }
        break
      }
      if (!again.traced) {
        if (pass === 0) first = { ...result, meshes: null, reason: 'the limbs could not be traced on the straightened model' }
        break
      }
      accepted = { mesh: next, placed: again }
      break
    }
    if (accepted === null) break
    placed = accepted.placed; straight = accepted.mesh
  }
  onProgress?.(1, straight !== null ? 'Straightened' : 'Pose kept')
  return { placed, straight, result: first, reason: straight === null ? first?.reason : undefined, symmetry }
}

/** Straightening rounds (each one rigs the model once more). */
export const STRAIGHTEN_PASSES = 2
