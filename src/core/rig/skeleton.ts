import { Bone, Matrix4, Quaternion, Skeleton, Vector3 } from 'three'
import type { RigData } from './types'
import type { Vec3 } from '../types'

const WORLD_X = new Vector3(1, 0, 0)
const WORLD_Z = new Vector3(0, 0, 1)

/**
 * Rest orientation of a bone in creature space: local +Y points from head to tail
 * (the Blender / Godot convention), local +X stays as close as possible to the
 * creature's lateral axis so bones look tidy in Godot and Blender.
 */
export function boneWorldRotation (head: Vec3, tail: Vec3, isRoot: boolean): Quaternion {
  if (isRoot) return new Quaternion()
  const y = new Vector3(tail[0] - head[0], tail[1] - head[1], tail[2] - head[2])
  if (y.lengthSq() < 1e-20) return new Quaternion()
  y.normalize()
  const ref = Math.abs(y.dot(WORLD_X)) > 0.9 ? WORLD_Z : WORLD_X
  const z = new Vector3().crossVectors(ref, y).normalize()
  const x = new Vector3().crossVectors(y, z).normalize()
  const m = new Matrix4().makeBasis(x, y, z)
  return new Quaternion().setFromRotationMatrix(m)
}

export interface BuiltSkeleton {
  bones: Bone[]
  root: Bone
  skeleton: Skeleton
  /** Rest world rotations (creature space) per bone, used by the animation system. */
  restWorldRotations: Quaternion[]
}

/** Creates a three.js bone hierarchy in rest pose from serializable rig data. */
export function createSkeleton (rig: RigData): BuiltSkeleton {
  const worldRot: Quaternion[] = []
  const bones: Bone[] = rig.bones.map((b, i) => {
    const bone = new Bone()
    bone.name = b.name
    worldRot[i] = boneWorldRotation(b.head, b.tail, b.parent < 0 || b.role === 'root')
    return bone
  })
  let root: Bone | null = null
  rig.bones.forEach((b, i) => {
    const bone = bones[i]
    const head = new Vector3(...b.head)
    if (b.parent < 0) {
      bone.position.copy(head)
      bone.quaternion.copy(worldRot[i])
      if (root !== null) throw new Error('Rig has more than one root bone.')
      root = bone
    } else {
      const p = rig.bones[b.parent]
      const pInv = worldRot[b.parent].clone().invert()
      bone.position.copy(head.sub(new Vector3(...p.head)).applyQuaternion(pInv))
      bone.quaternion.copy(pInv.multiply(worldRot[i]))
      bones[b.parent].add(bone)
    }
  })
  if (root === null) throw new Error('Rig has no root bone.')
  const rootBone = root as Bone
  rootBone.updateMatrixWorld(true)
  const skeleton = new Skeleton(bones)
  return { bones, root: rootBone, skeleton, restWorldRotations: worldRot }
}
