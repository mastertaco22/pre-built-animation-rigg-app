/** Plain serializable 3-vector (used in project files and rig data). */
export type Vec3 = [number, number, number]

export type Side = 'L' | 'R' | 'C'

/**
 * Creature space conventions used everywhere in the app:
 *  +Y is up, +Z is the creature's forward (front / face) direction,
 *  +X is the creature's LEFT side (glTF / Godot "model front = +Z").
 *  The ground is the plane y = 0.
 */
export const CREATURE_FORWARD: Vec3 = [0, 0, 1]
export const CREATURE_UP: Vec3 = [0, 1, 0]

export interface ModelTransform {
  /** Euler rotation in degrees (applied X, then Y, then Z), used for upright fixes. */
  rotation: Vec3
  /** Extra yaw (degrees) so the creature faces +Z. */
  forwardYaw: number
  /** Uniform scale factor. */
  scale: number
  /** Translation applied after rotation/scale. */
  offset: Vec3
}

export const IDENTITY_TRANSFORM: ModelTransform = {
  rotation: [0, 0, 0],
  forwardYaw: 0,
  scale: 1,
  offset: [0, 0, 0]
}
