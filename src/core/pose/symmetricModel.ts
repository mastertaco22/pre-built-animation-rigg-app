import { type Mesh, type MeshStandardMaterial } from 'three'
import { GLTFExporter } from 'three/examples/jsm/exporters/GLTFExporter.js'
import { detectAndOrient, initialTransform, placeStraightened, type ProgressFn } from '../autorig/pipeline'
import { importModelFromSources } from '../import/ModelImporter'
import { bakeTransform, groupMeshes, sanitizeName } from '../import/prepareModel'
import { readAccessor, readGlb, writeGlb } from '../export/glb'
import type { BodyTypeId } from '../rig/types'
import { evenShape } from './evenShape'

/**
 * Puts a finished (unrigged, textured) model into a symmetric pose and returns it as a GLB again:
 *  1. the limbs are straightened along a first rig where that is safe (T-pose for a humanoid,
 *     left and right limbs evened out; pose/straighten.ts),
 *  2. then the whole shape is made left-right symmetric (pose/evenShape.ts), which also works on
 *     bodies without a usable rig (a mushroom, arms grown into the body).
 * The texture is not touched: it moves with the surface.
 */
export interface SymmetricPose {
  /** The arms were raised to a T-pose. */
  tpose: boolean
  /** The limbs were straightened along the rig. */
  straightened: boolean
  /** Why the limbs were not straightened (shape evened out only). */
  reason?: string
  /** The model already stood symmetrically, so its shape was kept. */
  shapeKept: boolean
  bodyType: BodyTypeId
  /** Share of the surface that mirrors onto itself (within 1 % of the size), before and after. */
  before: number
  after: number
}

export async function symmetricModel (glb: Uint8Array, name: string, camera?: [number, number, number], onProgress?: ProgressFn): Promise<{ glb: Uint8Array, pose: SymmetricPose }> {
  const model = await importModelFromSources([{ name: 'model.glb', data: glb.slice().buffer }])
  // A lopsided pose can fool the facing detection. The generator builds models facing (nearly) +Z, so
  // that is tried too, and the facing in which the model mirrors onto itself clearly better wins.
  const start = initialTransform(model.meshes)
  let { transform, detection } = detectAndOrient(model.meshes, start, true, camera)
  let oriented = bakeTransform(model.meshes, transform)
  let seen = evenShape(oriented, false)
  if (Math.abs(transform.forwardYaw - start.forwardYaw) > 1e-6) {
    const ahead = detectAndOrient(model.meshes, start, false, camera)
    const meshes = bakeTransform(model.meshes, ahead.transform)
    const straight = evenShape(meshes, false)
    if (straight.upright > seen.upright + 0.02) { ({ transform, detection } = ahead); oriented = meshes; seen = straight }
  }
  const sp = await placeStraightened(model.meshes, transform, detection.bodyType, (f, label) => onProgress?.(f * 0.8, label))
  onProgress?.(0.8, 'Evening out left and right…')
  await new Promise(resolve => setTimeout(resolve, 0))
  const even = evenShape(sp.straight ?? oriented)
  onProgress?.(0.95, 'Writing the model…')
  // A file without normals is shown with flat facets: it stays that way.
  const source = readGlb(glb.slice().buffer).json
  if (!(source.meshes as any[]).some(m => m.primitives.some((p: any) => p.attributes.NORMAL !== undefined))) {
    for (const m of even.meshes) m.geometry.deleteAttribute('normal')
  }
  const out = await writeModel(even.meshes, name)
  onProgress?.(1, 'Done')
  return {
    glb: out,
    pose: {
      tpose: sp.straight !== null && sp.result?.tpose === true,
      straightened: sp.straight !== null,
      reason: sp.reason,
      bodyType: detection.bodyType,
      before: seen.before,
      after: even.after,
      shapeKept: even.kept
    }
  }
}

async function writeModel (meshes: Mesh[], name: string): Promise<Uint8Array> {
  const vertices = meshes.reduce((a, m) => a + m.geometry.getAttribute('position').count, 0)
  const textured = meshes.some(m => (m.material as MeshStandardMaterial).map != null)
  const data = await new GLTFExporter().parseAsync(groupMeshes(meshes, sanitizeName(name)), { binary: true, onlyVisible: false, trs: true })
  if (!(data instanceof ArrayBuffer)) throw new Error('The GLB writer did not produce binary data.')
  const parts = readGlb(data)
  parts.json.asset = { ...parts.json.asset, generator: 'Creature Auto Rigger (three.js GLTFExporter)' }
  const out = writeGlb(parts.json, parts.bin !== null ? new Uint8Array(parts.bin) : null)
  // The file is read back and checked before it replaces the original.
  const back = readGlb(out)
  let written = 0
  for (const p of (back.json.meshes as any[]).flatMap(m => m.primitives)) {
    const { count, values } = readAccessor(back, p.attributes.POSITION)
    if (!values.every(Number.isFinite)) throw new Error('The model has broken points.')
    if (textured && p.attributes.TEXCOORD_0 === undefined) throw new Error('The model lost its texture coordinates.')
    written += count
  }
  if (written !== vertices) throw new Error(`The model lost vertices (${written} of ${vertices}).`)
  if (textured && (back.json.images ?? []).length === 0) throw new Error('The model lost its texture.')
  return new Uint8Array(out)
}
