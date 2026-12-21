import type { BodyTemplate } from '../types'
import { C, center, limbBones, pair } from './helpers'

/** Bipedal creature: dinosaurs, kaiju, raptors, big birds without wings — two legs, a tail and small arms. */
export const biped: BodyTemplate = {
  id: 'biped',
  name: 'Biped creature',
  description: 'Two-legged creatures with a tail: dinosaurs, kaiju, lizard-folk, raptors.',
  icon: '🦖',
  ready: true,
  locomotion: 'biped',
  sample: 'kaiju.glb',
  markers: [
    center('snout', 'Snout tip', 'Head', C.head, 'Front tip of the nose / muzzle.', [0, 0.92, 1.0]),
    center('head', 'Head', 'Head', C.head, 'Middle of the skull.', [0, 0.95, 0.82]),
    center('neck', 'Neck', 'Body', C.spine, 'Base of the neck.', [0, 0.82, 0.6]),
    center('chest', 'Chest', 'Body', C.spine, 'Middle of the chest / upper back.', [0, 0.7, 0.35]),
    center('pelvis', 'Pelvis', 'Body', C.spine, 'Hips, above the legs.', [0, 0.55, 0.05]),
    ...pair('l_shoulder', 'r_shoulder', 'Left shoulder', 'Arms', 'Where the arm joins the body.', [0.35, 0.68, 0.42], []),
    ...pair('l_elbow', 'r_elbow', 'Left elbow', 'Arms', 'The elbow.', [0.45, 0.55, 0.5], []),
    ...pair('l_hand', 'r_hand', 'Left hand', 'Arms', 'The hand / claws.', [0.45, 0.5, 0.68], []),
    ...pair('l_hip', 'r_hip', 'Left hip', 'Legs', 'Top of the leg.', [0.35, 0.5, 0.05], []),
    ...pair('l_knee', 'r_knee', 'Left knee', 'Legs', 'The knee.', [0.38, 0.3, 0.2], ['x', 'z']),
    ...pair('l_ankle', 'r_ankle', 'Left ankle', 'Legs', 'The ankle / heel.', [0.38, 0.08, 0.0], ['x', 'z']),
    ...pair('l_toe', 'r_toe', 'Left toes', 'Legs', 'Tip of the foot.', [0.38, 0.015, 0.25], ['x']),
    center('tail_base', 'Tail base', 'Tail', C.tail, 'Where the tail leaves the body.', [0, 0.5, -0.15]),
    center('tail_tip', 'Tail tip', 'Tail', C.tail, 'End of the tail.', [0, 0.15, -1.0])
  ],
  bones: [
    { name: 'root', parent: null, head: '@origin', tail: '@up', role: 'root', side: 'C', deform: false },
    { name: 'hips', parent: 'root', head: 'pelvis', tail: { lerp: ['pelvis', 'chest', 0.5] }, role: 'pelvis', side: 'C' },
    { name: 'spine', parent: 'hips', head: { lerp: ['pelvis', 'chest', 0.5] }, tail: 'chest', role: 'spine', side: 'C' },
    { name: 'chest', parent: 'spine', head: 'chest', tail: 'neck', role: 'chest', side: 'C' },
    { name: 'neck', parent: 'chest', head: 'neck', tail: 'head', role: 'neck', side: 'C', segments: 2, centerSegments: true },
    { name: 'head', parent: 'neck', head: 'head', tail: 'snout', role: 'head', side: 'C' },
    ...limbBones('arm_l', 'L', 'chest', ['l_shoulder', 'l_elbow', 'l_hand'], ['upper', 'lower'], { kind: 'arm', group: 'arm', order: 0 }, { name: 'hand', dir: 'continue', scale: 0.4 }),
    ...limbBones('arm_r', 'R', 'chest', ['r_shoulder', 'r_elbow', 'r_hand'], ['upper', 'lower'], { kind: 'arm', group: 'arm', order: 0 }, { name: 'hand', dir: 'continue', scale: 0.4 }),
    ...limbBones('leg_l', 'L', 'hips', ['l_hip', 'l_knee', 'l_ankle', 'l_toe'], ['upper', 'lower', 'foot'], { kind: 'leg', group: 'rear', order: 0 }),
    ...limbBones('leg_r', 'R', 'hips', ['r_hip', 'r_knee', 'r_ankle', 'r_toe'], ['upper', 'lower', 'foot'], { kind: 'leg', group: 'rear', order: 0 }),
    { name: 'tail', parent: 'hips', head: 'tail_base', tail: 'tail_tip', role: 'tail', side: 'C', segments: 5, centerSegments: true }
  ]
}
