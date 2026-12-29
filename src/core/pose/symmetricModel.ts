import { Box3, type Mesh, type MeshStandardMaterial } from 'three'
import { GLTFExporter } from 'three/examples/jsm/exporters/GLTFExporter.js'
import { detectAndOrient, initialTransform, placeStraightened, type ProgressFn } from '../autorig/pipeline'
import { importModelFromSources } from '../import/ModelImporter'
import { bakeTransform, groupMeshes, sanitizeName } from '../import/prepareModel'
import { readAccessor, readGlb, writeGlb } from '../export/glb'
import type { BodyTypeId } from '../rig/types'
import { evenShape } from './evenShape'
import { untwist } from './untwist'
import { centerTail } from './centerTail'
import { cloneSide, sidesSeen, type Side } from './cloneSide'

/**
 * Puts a finished (unrigged, textured) model into a symmetric pose and returns it as a GLB again:
 *  1. the limbs are straightened along a first rig where that is safe (T-pose for a humanoid,
 *     left and right limbs evened out; pose/straighten.ts),
 *  2. then the whole shape is made left-right symmetric (pose/evenShape.ts), which also works on
 *     bodies without a usable rig (a mushroom, arms grown into the body),
 *  3. then the side the photo shows best is cloned onto the other (pose/cloneSide.ts), so shape, eyes
 *     and markings are the same on both.
 * The texture is not touched: it moves with the surface, and the clone uses the same place in it.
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
  /** The side the photo shows best (the creature's own left or right). */
  best: Side
}

/** Body types that stand on two legs (or none): the head is on top, not in front. */
const UPRIGHT: BodyTypeId[] = ['humanoid', 'biped', 'bird', 'blob']

/** Which side is cloned onto the other; 'made': none, both stay as they were made. */
export type Sides = Side | 'made'

export interface Posed {
  /** The finished model, with `sides` done. */
  glb: Uint8Array
  sides: Sides
  triangles: number
  vertices: number
  /** Both sides as they were made. */
  plain: Uint8Array
  pose: SymmetricPose
}

/**
 * The model of `symmetricModel` with one side cloned onto the other. A head that looks aside is turned
 * straight and a tail that curls to one side is swung into the middle first: a cut through the middle
 * would give a face the wrong halves, and double or drop the tail.
 */
export async function withSides (posed: Pick<Posed, 'plain' | 'pose'>, name: string, sides: Sides): Promise<Posed> {
  const glb = sides === 'made' ? posed.plain : (await finishClone(posed.plain, name, sides, UPRIGHT.includes(posed.pose.bodyType))).glb
  let triangles = 0; let vertices = 0
  const { json } = readGlb(glb.slice().buffer)
  for (const p of (json.meshes as any[]).flatMap(m => m.primitives)) {
    const points = json.accessors[p.attributes.POSITION].count as number
    vertices += points
    triangles += (p.indices !== undefined ? json.accessors[p.indices].count : points) / 3
  }
  return { plain: posed.plain, pose: posed.pose, glb, sides, triangles, vertices }
}

/** The cloning itself. */
export async function finishClone (plain: Uint8Array, name: string, side: Side, upright: boolean): Promise<{ glb: Uint8Array, tail: boolean, head: number }> {
  const model = await importModelFromSources([{ name: 'model.glb', data: plain.slice().buffer }])
  const head = untwist(model.meshes, upright)
  const tail = centerTail(head.meshes)
  const meshes = cloneSide(tail.meshes, side)
  if (meshes.length === 0) throw new Error(`There is nothing on the ${side} side to clone.`)
  dropNormals(plain, meshes)
  return { glb: await writeModel(meshes, name), tail: tail.moved, head: head.degrees }
}

/** A file without normals is shown with flat facets: it stays that way. */
function dropNormals (glb: Uint8Array, meshes: Mesh[]): void {
  const source = readGlb(glb.slice().buffer).json
  if (!(source.meshes as any[]).some(m => m.primitives.some((p: any) => p.attributes.NORMAL !== undefined))) {
    for (const m of meshes) m.geometry.deleteAttribute('normal')
  }
}

export async function symmetricModel (glb: Uint8Array, name: string, camera?: [number, number, number], onProgress?: ProgressFn, clone = true): Promise<Posed> {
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
  // The head decides (eyes, face): it is at the top, and on animals at the front.
  const box = new Box3(); for (const m of even.meshes) box.union(m.geometry.boundingBox!)
  const upright = UPRIGHT.includes(detection.bodyType)
  const shown = sidesSeen(model.meshes, even.meshes, camera ?? [0, 0, 1], (y, z) => {
    const up = (y - box.min.y) / (box.max.y - box.min.y); const ahead = (z - box.min.z) / (box.max.z - box.min.z)
    return (upright ? up > 0.6 : ahead > 0.65) ? 3 : 1
  })
  const best: Side = shown.left >= shown.right ? 'left' : 'right'
  dropNormals(glb, even.meshes)
  const plain = await writeModel(even.meshes, name)
  if (clone) onProgress?.(0.97, 'Cloning the best side…')
  const out = await withSides({
    plain,
    pose: {
      tpose: sp.straight !== null && sp.result?.tpose === true,
      straightened: sp.straight !== null,
      reason: sp.reason,
      bodyType: detection.bodyType,
      before: seen.before,
      after: even.after,
      shapeKept: even.kept,
      best
    }
  }, name, clone ? best : 'made')
  onProgress?.(1, 'Done')
  return out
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
