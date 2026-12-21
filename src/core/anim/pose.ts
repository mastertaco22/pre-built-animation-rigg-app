import { Quaternion, Vector3 } from 'three'
import type { LimbChain, RigInfo } from './rigInfo'

const AX = new Vector3(1, 0, 0)
const AY = new Vector3(0, 1, 0)
const AZ = new Vector3(0, 0, 1)
const tmpQ = new Quaternion()

/**
 * One frame of a procedural pose, expressed as deltas in CREATURE space:
 * rotations are about creature axes at rest (pitch = about +X, yaw = about +Y, roll = about +Z),
 * offsets are in creature units. The clip builder converts them to bone-local keyframes.
 *
 * Sign conventions (creature faces +Z, +X is its left):
 *   +pitch: nose goes down / a downward leg swings backward
 *   +yaw:   turns toward the creature's left
 *   +roll:  leans to the creature's right (right side down)
 */
export class PoseFrame {
  readonly rot: Array<Quaternion | null>
  readonly pos: Array<Vector3 | null>
  readonly scl: Array<Vector3 | null>
  constructor (readonly info: RigInfo) {
    const n = info.rig.bones.length
    this.rot = new Array(n).fill(null)
    this.pos = new Array(n).fill(null)
    this.scl = new Array(n).fill(null)
    this.applyBase()
  }

  reset (): void {
    this.rot.fill(null); this.pos.fill(null); this.scl.fill(null)
    this.applyBase()
  }

  /** Base pose shared by every animation (e.g. T-pose arms lowered); later rotations apply on top. */
  private applyBase (): void {
    for (const l of this.info.limbs) if (l.relax !== undefined) this.rot[l.bones[0]] = l.relax.clone()
  }

  rotate (bone: number | null | undefined, axis: Vector3, angle: number): this {
    if (bone === null || bone === undefined || bone < 0 || angle === 0 || !Number.isFinite(angle)) return this
    tmpQ.setFromAxisAngle(axis, angle)
    const q = this.rot[bone]
    if (q === null) this.rot[bone] = tmpQ.clone()
    else q.premultiply(tmpQ)
    return this
  }

  pitch (bone: number | null | undefined, a: number): this { return this.rotate(bone, AX, a) }
  yaw (bone: number | null | undefined, a: number): this { return this.rotate(bone, AY, a) }
  roll (bone: number | null | undefined, a: number): this { return this.rotate(bone, AZ, a) }

  /** Offset (creature units). Only honoured on the root and pelvis bones. */
  move (bone: number | null | undefined, x: number, y: number, z: number): this {
    if (bone === null || bone === undefined || bone < 0) return this
    const p = this.pos[bone]
    if (p === null) this.pos[bone] = new Vector3(x, y, z)
    else p.add(new Vector3(x, y, z))
    return this
  }

  scale (bone: number | null | undefined, x: number, y: number, z: number): this {
    if (bone === null || bone === undefined || bone < 0) return this
    const s = this.scl[bone]
    if (s === null) this.scl[bone] = new Vector3(x, y, z)
    else s.multiply(new Vector3(x, y, z))
    return this
  }

  // ---- Limb helpers (orientation independent) ----
  swing (limb: LimbChain, a: number): this { return this.rotate(limb.bones[0], limb.swingAxis, a) }
  raise (limb: LimbChain, a: number): this { return this.rotate(limb.bones[0], limb.raiseAxis, a) }
  fold (limb: LimbChain, a: number): this { return this.rotate(limb.bones[0], limb.foldAxis, a) }
  /** Bends joint `j` (1 = first joint, between segment 0 and 1) along its natural bend direction. */
  flex (limb: LimbChain, j: number, a: number): this {
    if (j < 1 || j >= limb.bones.length) return this
    return this.rotate(limb.bones[j], limb.flexAxes[j], a)
  }

  /** Rotates every bone of a chain about an axis; `angle` may depend on the bone's position in the chain. */
  chain (bones: number[], axis: Vector3, angle: number | ((i: number, n: number) => number)): this {
    bones.forEach((b, i) => this.rotate(b, axis, typeof angle === 'number' ? angle : angle(i, bones.length)))
    return this
  }
}

export const AXES = { X: AX, Y: AY, Z: AZ }
