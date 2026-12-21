import {
  AnimationClip, Quaternion, QuaternionKeyframeTrack, Vector3, VectorKeyframeTrack, type KeyframeTrack
} from 'three'
import { PoseFrame } from './pose'
import { vecOf, type RigInfo } from './rigInfo'

export interface ClipSpec {
  /** Duration in seconds at speed 1. */
  duration: number
  loop: boolean
  fps?: number
  /** Writes the pose for time t (0..duration). Looping clips must be periodic: frame(0) == frame(duration). */
  frame: (f: PoseFrame, t: number) => void
}

export interface BuildClipOptions {
  /** Playback speed multiplier baked into the clip (2 = twice as fast). */
  speed?: number
}

/**
 * Samples a procedural clip spec and converts the creature-space pose deltas into
 * bone-local keyframes:  q_local = P_rest⁻¹ · D · W_rest
 * where W_rest is the bone's rest world rotation and P_rest its parent's. This applies the
 * creature-space rotation D at the joint while keeping it attached to the animated parent.
 *
 * Every clip contains a rotation track for EVERY bone (constant tracks compress to two keys)
 * and position tracks for the root and pelvis, so switching animations in Godot or three.js
 * never leaves bones stuck in a previous clip's pose.
 */
export function buildClip (info: RigInfo, spec: ClipSpec, name: string, opts: BuildClipOptions = {}): AnimationClip {
  const speed = opts.speed !== undefined && opts.speed > 0 ? opts.speed : 1
  const fps = spec.fps ?? 30
  const bones = info.rig.bones
  const n = bones.length
  const frames = Math.max(2, Math.round(spec.duration * fps) + 1)

  const parentInv: Quaternion[] = bones.map(b => (b.parent >= 0 ? info.restWorld[b.parent].clone().invert() : new Quaternion()))
  const restLocalPos: Vector3[] = bones.map((b, i) => {
    if (b.parent < 0) return vecOf(b.head)
    return vecOf(b.head).sub(vecOf(bones[b.parent].head)).applyQuaternion(parentInv[i])
  })
  const restLocalRot: Quaternion[] = bones.map((_b, i) => parentInv[i].clone().multiply(info.restWorld[i]))
  const scaleBones = new Set(info.body)
  const posBones = new Set<number>([info.root])
  if (info.pelvis !== null) posBones.add(info.pelvis)

  const times = new Float32Array(frames)
  const quat: Float32Array[] = bones.map(() => new Float32Array(frames * 4))
  const pos = new Map<number, Float32Array>()
  posBones.forEach(i => pos.set(i, new Float32Array(frames * 3)))
  const scl = new Map<number, Float32Array>()
  scaleBones.forEach(i => scl.set(i, new Float32Array(frames * 3)))

  const f = new PoseFrame(info)
  const q = new Quaternion()
  const prev: Quaternion[] = restLocalRot.map(r => r.clone())
  const off = new Vector3()
  for (let k = 0; k < frames; k++) {
    const t = Math.min(spec.duration, (k / (frames - 1)) * spec.duration)
    times[k] = t / speed
    f.reset()
    spec.frame(f, t)
    for (let i = 0; i < n; i++) {
      const d = f.rot[i]
      if (d === null) q.copy(restLocalRot[i])
      else q.copy(parentInv[i]).multiply(d).multiply(info.restWorld[i])
      q.normalize()
      // Keep quaternions in the same hemisphere as the previous key (no interpolation flips).
      if (q.dot(prev[i]) < 0) q.set(-q.x, -q.y, -q.z, -q.w)
      prev[i].copy(q)
      quat[i].set([q.x, q.y, q.z, q.w], k * 4)
      const pArr = pos.get(i)
      if (pArr !== undefined) {
        const o = f.pos[i]
        off.copy(restLocalPos[i])
        if (o !== null) off.add(o.clone().applyQuaternion(parentInv[i]))
        pArr.set([off.x, off.y, off.z], k * 3)
      }
      const sArr = scl.get(i)
      if (sArr !== undefined) {
        const s = f.scl[i]
        sArr.set(s !== null ? [s.x, s.y, s.z] : [1, 1, 1], k * 3)
      }
    }
  }

  const tracks: KeyframeTrack[] = []
  for (let i = 0; i < n; i++) {
    tracks.push(compactTrack(new QuaternionKeyframeTrack(`${bones[i].name}.quaternion`, times, quat[i]), 4))
    const pArr = pos.get(i)
    if (pArr !== undefined) tracks.push(compactTrack(new VectorKeyframeTrack(`${bones[i].name}.position`, times, pArr), 3))
    const sArr = scl.get(i)
    if (sArr !== undefined) tracks.push(compactTrack(new VectorKeyframeTrack(`${bones[i].name}.scale`, times, sArr), 3))
  }
  const clip = new AnimationClip(name, spec.duration / speed, tracks)
  clip.userData = { loop: spec.loop }
  return clip
}

/** Collapses a constant track to two keys (start and end) to keep files small. */
function compactTrack<T extends KeyframeTrack> (track: T, stride: number): T {
  const v = track.values
  const k = track.times.length
  let constant = true
  for (let i = 1; i < k && constant; i++) {
    for (let c = 0; c < stride; c++) {
      if (Math.abs(v[i * stride + c] - v[c]) > 1e-6) { constant = false; break }
    }
  }
  if (!constant || k <= 2) return track
  const Ctor = track.constructor as new (name: string, times: ArrayLike<number>, values: ArrayLike<number>) => T
  const values = new Float32Array(stride * 2)
  for (let c = 0; c < stride; c++) { values[c] = v[c]; values[stride + c] = v[c] }
  return new Ctor(track.name, [track.times[0], track.times[k - 1]], values)
}
