import { Box3, type Mesh, type MeshStandardMaterial } from 'three'
import { GLTFExporter } from 'three/examples/jsm/exporters/GLTFExporter.js'
import { detectAndOrient, initialTransform, placeStraightened, type ProgressFn } from '../autorig/pipeline'
import { importModelFromSources } from '../import/ModelImporter'
import { bakeTransform, groupMeshes, sanitizeName } from '../import/prepareModel'
import { readAccessor, readGlb, writeGlb } from '../export/glb'
import type { BodyTypeId } from '../rig/types'
import { evenShape } from './evenShape'
import { untwist, type Untwisted } from './untwist'
import { centerTail } from './centerTail'
import { judgeSide, judgeClone } from './checkClone'
import { cloneSide, sidesSeen, type Side } from './cloneSide'

/**
 * Makes a finished (unrigged, textured) model symmetric and returns it as a GLB again. Normally the side
 * the photo shows best is cloned onto the other (pose/cloneSide.ts), so shape, eyes and markings are the
 * same on both. This knows no particular creatures: facings and cuts are tried, each clone is compared
 * with the uncut model (pose/checkClone.ts), and the one without lost, doubled or hanging parts is used.
 * If none is good enough, the model stays as it was made.
 *
 * Without cloning, the limbs are straightened along a first rig where that is safe (T-pose for a humanoid;
 * pose/straighten.ts), and then the whole shape is evened out (pose/evenShape.ts).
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
  /** How far the clone is from the uncut model (0: flawless); `broken`: too far, so it was not used. */
  flaws?: number
  broken?: boolean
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
  return { plain: posed.plain, pose: posed.pose, glb, sides, ...countOf(glb) }
}

function countOf (glb: Uint8Array): { triangles: number, vertices: number } {
  let triangles = 0; let vertices = 0
  const { json } = readGlb(glb.slice().buffer)
  for (const p of (json.meshes as any[]).flatMap(m => m.primitives)) {
    const points = json.accessors[p.attributes.POSITION].count as number
    vertices += points
    triangles += (p.indices !== undefined ? json.accessors[p.indices].count : points) / 3
  }
  return { triangles, vertices }
}

/** The cloning itself, onto the finished file: with one side, or the better of both. */
export async function finishClone (plain: Uint8Array, name: string, side: Side, upright: boolean): Promise<{ glb: Uint8Array, tail: boolean, head: number, flaws: number }> {
  const model = await importModelFromSources([{ name: 'model.glb', data: plain.slice().buffer }])
  const best = bestClone(model.meshes, [side], upright)
  if (best === null) throw new Error(`There is nothing on the ${side} side to clone.`)
  dropNormals(plain, best.meshes)
  return { glb: await writeModel(best.meshes, name), tail: best.tail, head: best.head, flaws: best.flaws }
}

/** Below this (see judgeClone's cost), a clone has no lost, doubled or hanging part worth looking for something better. */
const CLEAN = 0.1
/** Above this, facings in between (neither along nor across the generator's own) are tried too. */
const UNCLEAR = 0.2
/** Above this, a clone is broken: the model stays as it was made. */
export const BROKEN = 0.3
/** How much cleaner the side that the photo shows less, or another facing, must come out to be used. */
const OTHER_SIDE = 0.08
const OTHER_FACING = 0.02
const BETWEEN = 0.05
/** ... and leaving the head as it is turned. */
const OTHER_WAY = 0.01

interface Clone { meshes: Mesh[], side: Side, flaws: number, cost: number, tail: boolean, head: number }

/**
 * Clones in different ways (the slices of the body turned straight from the feet up, from tail to nose, one
 * after the other, or not at all; from one side or the other) until one comes out clean, or takes the best.
 * The first of `sides` is preferred. `quick`: the simple ways only.
 */
function bestClone (meshes: Mesh[], sides: Side[], upright: boolean, quick = false): Clone | null {
  let best: Clone | null = null; let least = Infinity
  const as = { meshes, turned: false, degrees: 0 }
  const once = (way: () => Untwisted): (() => Untwisted) => { let done: Untwisted | null = null; return () => (done ??= way()) }
  const along = once(() => untwist(meshes, upright)); const across = once(() => untwist(meshes, !upright))
  const ways: Array<() => Untwisted> = [
    along,
    across,
    // Then once more the other way: horns lean aside with a tilted head, for one.
    () => { const a = along(); const b = untwist(a.meshes, !upright); return { ...b, degrees: Math.max(a.degrees, b.degrees) } },
    () => as
  ]
  for (const [i, way] of ways.entries()) {
    if (quick && i > 1) break
    const head = way()
    if (i > 0 && !head.turned && i < 3) continue // the same as before
    const tail = centerTail(head.meshes, m => judgeSide(m, sides[0]), upright)
    for (const side of sides) {
      const cloned = cloneSide(tail.meshes, side)
      if (cloned.length === 0) continue
      const { flaws, cost: own } = judgeClone(tail.meshes, cloned)
      const cost = own + (side === sides[0] ? 0 : OTHER_SIDE) + (i === 0 ? 0 : OTHER_WAY)
      if (cost < least) { least = cost; best = { meshes: cloned, side, flaws, cost: own, tail: tail.moved, head: head.degrees } }
      if (cost < CLEAN) return best
    }
  }
  return best
}

/** A file without normals is shown with flat facets: it stays that way. */
function dropNormals (glb: Uint8Array, meshes: Mesh[]): void {
  const source = readGlb(glb.slice().buffer).json
  if (!(source.meshes as any[]).some(m => m.primitives.some((p: any) => p.attributes.NORMAL !== undefined))) {
    for (const m of meshes) m.geometry.deleteAttribute('normal')
  }
}

export async function symmetricModel (glb: Uint8Array, name: string, camera?: [number, number, number], onProgress?: ProgressFn, clone = true, shown = camera): Promise<Posed> {
  const model = await importModelFromSources([{ name: 'model.glb', data: glb.slice().buffer }])
  const start = initialTransform(model.meshes)
  const found = detectAndOrient(model.meshes, start, true, camera)
  onProgress?.(0.05, 'Finding the middle…')
  if (!clone) {
    // The facing in which the model mirrors onto itself clearly better wins.
    let { transform, detection } = found
    let oriented = bakeTransform(model.meshes, transform)
    let seen = evenShape(oriented, false)
    if (Math.abs(transform.forwardYaw - start.forwardYaw) > 1e-6) {
      const ahead = detectAndOrient(model.meshes, start, false, camera)
      const meshes = bakeTransform(model.meshes, ahead.transform)
      const straight = evenShape(meshes, false)
      if (straight.upright > seen.upright + 0.02) { ({ transform, detection } = ahead); oriented = meshes; seen = straight }
    }
    const sp = await placeStraightened(model.meshes, transform, detection.bodyType, (f, label) => onProgress?.(0.05 + f * 0.75, label))
    onProgress?.(0.8, 'Evening out left and right…')
    await new Promise(resolve => setTimeout(resolve, 0))
    const even = evenShape(sp.straight ?? oriented)
    onProgress?.(0.95, 'Writing the model…')
    const best = bestSide(model.meshes, even.meshes, shown, UPRIGHT.includes(detection.bodyType))
    dropNormals(glb, even.meshes)
    const out = await withSides({
      plain: await writeModel(even.meshes, name),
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
    }, name, 'made')
    onProgress?.(1, 'Done')
    return out
  }

  // To clone, the model is only turned and centred: cloning makes both sides alike by itself, and bending
  // limbs and neck first can tear them (a head off its neck, twisted feet), which would then be cloned.
  // Creatures on two legs come out of the generator facing forward (their wide stance looks like a walk
  // from the side, so their shape cannot tell). Long ones may stand at any angle: the facings are tried,
  // and the one that clones cleanest wins.
  const yaw0 = start.forwardYaw
  const view = camera ?? [0, 0, 1]
  const turn = (by: number): number => (yaw0 + by + 360) % 360
  const facings = (UPRIGHT.includes(found.detection.bodyType)
    ? [yaw0]
    // Sideways: toward the camera, which saw its face.
    : [found.transform.forwardYaw, yaw0, view[0] > 0 ? turn(-90) : turn(90), turn(45), turn(-45)])
    .filter((y, i, all) => all.findIndex(z => Math.abs(z - y) < 1e-6) === i)
  type Try = { base: ReturnType<typeof evenShape>, bodyType: BodyTypeId, best: Side, cloned: Clone }
  let won: Try | null = null; let least = Infinity
  const order = (best: Side): Side[] => best === 'left' ? ['left', 'right'] : ['right', 'left']
  for (const [i, forwardYaw] of facings.entries()) {
    const off = Math.abs(((forwardYaw - yaw0 + 540) % 360) - 180) % 180 // 0: along the generator's own facing, 90: across
    // In between only when no straight facing works: most creatures face forward or sideways.
    if (won !== null && (least < CLEAN || (least < UNCLEAR && off % 90 > 1))) continue
    onProgress?.(0.1 + 0.7 * i / facings.length, 'Finding the middle…')
    await new Promise(resolve => setTimeout(resolve, 0))
    const { transform, detection } = forwardYaw === found.transform.forwardYaw ? found : detectAndOrient(model.meshes, { ...start, forwardYaw }, false, camera)
    const base = evenShape(bakeTransform(model.meshes, transform), false)
    const upright = UPRIGHT.includes(detection.bodyType)
    const best = bestSide(model.meshes, base.meshes, shown, upright)
    const cloned = bestClone(base.meshes, order(best), upright, true)
    if (cloned === null) continue
    const cost = cloned.cost + (cloned.side === best ? 0 : OTHER_SIDE) + (i === 0 ? 0 : off % 90 > 1 ? BETWEEN : OTHER_FACING)
    if (cost < least) { least = cost; won = { base, bodyType: detection.bodyType, best, cloned } }
  }
  if (won === null) throw new Error('The model has no surface.')
  if (least >= CLEAN) {
    onProgress?.(0.8, 'Finding the middle…')
    await new Promise(resolve => setTimeout(resolve, 0))
    won.cloned = bestClone(won.base.meshes, order(won.best), UPRIGHT.includes(won.bodyType)) ?? won.cloned
  }
  onProgress?.(0.92, 'Writing the model…')
  const { base, bodyType, best, cloned } = won
  const broken = cloned.flaws > BROKEN
  dropNormals(glb, base.meshes); dropNormals(glb, cloned.meshes)
  const plain = await writeModel(base.meshes, name)
  const pose: SymmetricPose = { tpose: false, straightened: false, bodyType, before: base.before, after: base.after, shapeKept: true, best, flaws: cloned.flaws, broken }
  const made = broken ? plain : await writeModel(cloned.meshes, name)
  onProgress?.(1, 'Done')
  return { plain, pose, glb: made, sides: broken ? 'made' : cloned.side, ...countOf(made) }
}

/** The side the photo shows best. The head decides (eyes, face): it is at the top, and on animals at the front. */
function bestSide (made: Mesh[], posed: Mesh[], camera: [number, number, number] | undefined, upright: boolean): Side {
  const box = new Box3(); for (const m of posed) box.union(m.geometry.boundingBox!)
  const shown = sidesSeen(made, posed, camera ?? [0, 0, 1], (y, z) => {
    const up = (y - box.min.y) / (box.max.y - box.min.y); const ahead = (z - box.min.z) / (box.max.z - box.min.z)
    return (upright ? up > 0.6 : ahead > 0.65) ? 3 : 1
  })
  return shown.left >= shown.right ? 'left' : 'right'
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
