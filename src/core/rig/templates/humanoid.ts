import type { BodyTemplate, BoneDef } from '../types'
import { C, center, limbBones, pair } from './helpers'

/**
 * Humanoid: people, elves, orcs, robots... Works with T-pose and A-pose models.
 * Arms modelled sideways are lowered to hang beside the body in every animation.
 */
export const humanoid: BodyTemplate = {
  id: 'humanoid',
  name: 'Humanoid',
  description: 'Upright two-legged characters with arms: people, elves, orcs, robots. T-pose or A-pose works best.',
  icon: '🧍',
  ready: true,
  locomotion: 'biped',
  sample: 'human.glb',
  markers: [
    center('head_top', 'Top of head', 'Head', C.head, 'Very top of the head.', [0, 0.995, 0], ['z']),
    center('head', 'Head', 'Head', C.head, 'Middle of the head, level with the ears.', [0, 0.92, 0], ['z']),
    center('neck', 'Neck', 'Body', C.spine, 'Base of the neck, between the shoulders.', [0, 0.83, 0], ['z']),
    center('chest', 'Chest', 'Body', C.spine, 'Middle of the chest.', [0, 0.72, 0], ['z']),
    center('pelvis', 'Pelvis', 'Body', C.spine, 'Hips, at the top of the legs.', [0, 0.53, 0], ['z']),
    ...pair('l_shoulder', 'r_shoulder', 'Left shoulder', 'Arms', 'The shoulder joint, where the arm meets the body.', [0.18, 0.81, 0], ['z']),
    ...pair('l_elbow', 'r_elbow', 'Left elbow', 'Arms', 'The elbow, in the middle of the arm.', [0.47, 0.81, 0], ['z']),
    ...pair('l_wrist', 'r_wrist', 'Left wrist', 'Arms', 'The wrist, where the hand starts.', [0.76, 0.81, 0], ['z']),
    ...pair('l_hip', 'r_hip', 'Left hip', 'Legs', 'Top of the leg.', [0.1, 0.5, 0], ['z']),
    ...pair('l_knee', 'r_knee', 'Left knee', 'Legs', 'The knee.', [0.1, 0.28, 0], ['x', 'z']),
    ...pair('l_ankle', 'r_ankle', 'Left ankle', 'Legs', 'The ankle, just above the heel.', [0.1, 0.045, -0.2], ['x']),
    ...pair('l_toe', 'r_toe', 'Left toes', 'Legs', 'Front of the foot (toes).', [0.1, 0.015, 0.6], ['x'])
  ],
  bones: [
    { name: 'root', parent: null, head: '@origin', tail: '@up', role: 'root', side: 'C', deform: false },
    { name: 'hips', parent: 'root', head: 'pelvis', tail: { lerp: ['pelvis', 'chest', 0.5] }, role: 'pelvis', side: 'C' },
    { name: 'spine', parent: 'hips', head: { lerp: ['pelvis', 'chest', 0.5] }, tail: 'chest', role: 'spine', side: 'C' },
    { name: 'chest', parent: 'spine', head: 'chest', tail: 'neck', role: 'chest', side: 'C' },
    { name: 'neck', parent: 'chest', head: 'neck', tail: { lerp: ['neck', 'head', 0.6] }, role: 'neck', side: 'C' },
    { name: 'head', parent: 'neck', head: { lerp: ['neck', 'head', 0.6] }, tail: 'head_top', role: 'head', side: 'C' },
    // Clavicles: from the base of the neck out to the shoulder joint.
    { name: 'shoulder_l', parent: 'chest', head: { lerp: ['neck', 'l_shoulder', 0.22] }, tail: 'l_shoulder', role: 'chest', side: 'L' },
    { name: 'shoulder_r', parent: 'chest', head: { lerp: ['neck', 'r_shoulder', 0.22] }, tail: 'r_shoulder', role: 'chest', side: 'R' },
    ...limbBones('arm_l', 'L', 'shoulder_l', ['l_shoulder', 'l_elbow', 'l_wrist'], ['upper', 'lower'], { kind: 'arm', group: 'arm', order: 0 }, { name: 'hand', dir: 'continue', scale: 0.55 }),
    ...limbBones('arm_r', 'R', 'shoulder_r', ['r_shoulder', 'r_elbow', 'r_wrist'], ['upper', 'lower'], { kind: 'arm', group: 'arm', order: 0 }, { name: 'hand', dir: 'continue', scale: 0.55 }),
    ...legWithToes('l'),
    ...legWithToes('r')
  ]
}

/** Thigh, shin, foot (ankle to the ball of the foot) and toes. */
function legWithToes (side: 'l' | 'r'): BoneDef[] {
  const S = side === 'l' ? 'L' : 'R'
  const leg = limbBones(`leg_${side}`, S, 'hips', [`${side}_hip`, `${side}_knee`, `${side}_ankle`], ['upper', 'lower'], { kind: 'leg', group: 'rear', order: 0 })
  const info = leg[0].limb!
  const ball = { lerp: [`${side}_ankle`, `${side}_toe`, 0.62] as [string, string, number] }
  return [
    ...leg,
    { name: `leg_${side}_foot`, parent: `leg_${side}_lower`, head: `${side}_ankle`, tail: ball, role: 'limb', side: S, limb: info },
    { name: `leg_${side}_toes`, parent: `leg_${side}_foot`, head: ball, tail: `${side}_toe`, role: 'limb', side: S, limb: info }
  ]
}
