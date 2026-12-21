import type { BodyTemplate } from '../types'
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
    ...limbBones('arm_l', 'L', 'chest', ['l_shoulder', 'l_elbow', 'l_wrist'], ['upper', 'lower'], { kind: 'arm', group: 'arm', order: 0 }, { name: 'hand', dir: 'continue', scale: 0.55 }),
    ...limbBones('arm_r', 'R', 'chest', ['r_shoulder', 'r_elbow', 'r_wrist'], ['upper', 'lower'], { kind: 'arm', group: 'arm', order: 0 }, { name: 'hand', dir: 'continue', scale: 0.55 }),
    ...limbBones('leg_l', 'L', 'hips', ['l_hip', 'l_knee', 'l_ankle', 'l_toe'], ['upper', 'lower', 'foot'], { kind: 'leg', group: 'rear', order: 0 }),
    ...limbBones('leg_r', 'R', 'hips', ['r_hip', 'r_knee', 'r_ankle', 'r_toe'], ['upper', 'lower', 'foot'], { kind: 'leg', group: 'rear', order: 0 })
  ]
}
