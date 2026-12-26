import { describe, it, expect } from 'vitest'
import { Vector3 } from 'three'
import { loadSample } from './helpers'
import { IDENTITY_TRANSFORM } from '../../src/core/types'
import { bakeTransform, centeringOffset } from '../../src/core/import/prepareModel'
import { placeJoints, placeStraightened, rigAndSkin } from '../../src/core/autorig/pipeline'
import { COARSE, mirrorSymmetry, readPose, straightenMeshes, straightenSafely, tears } from '../../src/core/pose/straighten'
import type { RigData } from '../../src/core/rig/types'

async function human () {
  const m = await loadSample('human.glb')
  const t = { ...IDENTITY_TRANSFORM, offset: centeringOffset(m.meshes, IDENTITY_TRANSFORM) }
  const placed = placeJoints(m.meshes, t, 'humanoid')
  const rigged = await rigAndSkin(placed.baked, placed.collision, 'humanoid', placed.markers)
  return { placed, rigged }
}

const positionsOf = (meshes: Array<{ geometry: { getAttribute: (n: string) => { array: ArrayLike<number> } } }>): number[] =>
  meshes.flatMap(m => Array.from(m.geometry.getAttribute('position').array))

/** The rig with its left arm bones turned `deg` degrees up about the shoulder (z axis). */
function raisedLeftArm (rig: RigData, deg: number): RigData {
  const arm = rig.bones.filter(b => b.limb?.kind === 'arm' && b.side === 'L')
  const pivot = new Vector3(...arm.find(b => b.limbSegment === 0)!.head)
  const a = deg * Math.PI / 180
  const turn = (p: [number, number, number]): [number, number, number] => {
    const v = new Vector3(...p).sub(pivot)
    return [pivot.x + v.x * Math.cos(a) - v.y * Math.sin(a), pivot.y + v.x * Math.sin(a) + v.y * Math.cos(a), pivot.z + v.z]
  }
  return { ...rig, bones: rig.bones.map(b => (arm.includes(b) ? { ...b, head: turn(b.head), tail: turn(b.tail) } : b)) }
}

describe('pose straightening', () => {
  it('measures mirror symmetry: 1 for the symmetric sample, less when one side moves', async () => {
    const { placed } = await human()
    const pos = placed.collision.welded.positions
    expect(mirrorSymmetry(pos, COARSE)).toBeGreaterThan(0.99)
    const lopsided = Float32Array.from(pos)
    for (let i = 0; i < lopsided.length; i += 3) if (lopsided[i] > 0.05) lopsided[i + 1] += 0.15
    expect(mirrorSymmetry(lopsided, COARSE)).toBeLessThan(0.8)
  }, 120000)

  it('leaves a model that is already symmetric and in a T-pose alone', async () => {
    const { placed, rigged } = await human()
    const r = straightenSafely(placed.baked, rigged.rig, rigged.skins)
    expect(r.meshes).toBeNull()
    expect(r.reason).toMatch(/already symmetric/)
  }, 120000)

  it('straightens a lowered arm back into a T-pose without tearing the model', async () => {
    const { placed, rigged } = await human()
    // Bend the model: the rig claims the left arm is raised 50 degrees, so "straightening" it to
    // a T-pose lowers the real (horizontal) arm by 50 degrees. That is the lopsided test model.
    const fake = raisedLeftArm(rigged.rig, 50)
    const bent = straightenMeshes(placed.baked, fake, rigged.skins, new Set(), true, false).meshes
    expect(tears(placed.baked, bent, fake, rigged.skins).share).toBeLessThan(0.01)
    const symBefore = mirrorSymmetry(positionsOf(bent), COARSE)
    expect(symBefore).toBeLessThan(0.97)

    const t = { ...IDENTITY_TRANSFORM, offset: centeringOffset(bent, IDENTITY_TRANSFORM) }
    const sp = await placeStraightened(bakeTransform(bent, t), IDENTITY_TRANSFORM, 'humanoid')
    expect(sp.reason ?? 'ok').toBe('ok')
    expect(sp.straight).not.toBeNull()
    expect(sp.result?.tpose).toBe(true)
    const again = await rigAndSkin(sp.placed.baked, sp.placed.collision, 'humanoid', sp.placed.markers)
    const pose = readPose(again.rig)
    expect(pose.armsFromT).not.toBeNull()
    expect(pose.armsFromT!).toBeLessThan(15)
    expect(mirrorSymmetry(positionsOf(sp.straight!), COARSE)).toBeGreaterThan(symBefore)
  }, 300000)
})
