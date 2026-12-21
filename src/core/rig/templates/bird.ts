import type { BodyTemplate } from '../types'
import { C, center, limbBones, pair } from './helpers'
import { wingMarkers } from './dragon'

/** Bird: two legs, two wings, a beak and tail feathers. */
export const bird: BodyTemplate = {
  id: 'bird',
  name: 'Bird',
  description: 'Birds and other two-legged flyers: eagles, parrots, chickens, phoenixes, bats with legs.',
  icon: '🐦',
  ready: true,
  locomotion: 'flyer',
  sample: 'bird.glb',
  markers: [
    center('beak', 'Beak tip', 'Head', C.head, 'Tip of the beak.', [0, 0.7, 1.0]),
    center('head', 'Head', 'Head', C.head, 'Middle of the head.', [0, 0.75, 0.75]),
    center('neck', 'Neck', 'Body', C.spine, 'Base of the neck.', [0, 0.65, 0.5]),
    center('chest', 'Chest', 'Body', C.spine, 'Middle of the chest / breast.', [0, 0.58, 0.2]),
    center('pelvis', 'Pelvis', 'Body', C.spine, 'Hips, above the legs.', [0, 0.55, -0.25]),
    ...wingMarkers([[0.07, 0.68, 0.25], [0.3, 0.7, 0.25], [0.6, 0.7, 0.2], [1.0, 0.68, -0.15]]),
    ...pair('l_hip', 'r_hip', 'Left hip', 'Legs', 'Top of the leg, inside the body.', [0.06, 0.45, -0.15], []),
    ...pair('l_knee', 'r_knee', 'Left ankle', 'Legs', 'The visible backward-bending joint.', [0.06, 0.22, -0.2], ['x']),
    ...pair('l_foot', 'r_foot', 'Left foot', 'Legs', 'Where the toes start, on the ground.', [0.06, 0.02, -0.12], ['x']),
    center('tail_base', 'Tail base', 'Tail', C.tail, 'Where the tail feathers start.', [0, 0.55, -0.55]),
    center('tail_tip', 'Tail tip', 'Tail', C.tail, 'End of the tail feathers.', [0, 0.55, -1.0])
  ],
  bones: [
    { name: 'root', parent: null, head: '@origin', tail: '@up', role: 'root', side: 'C', deform: false },
    { name: 'hips', parent: 'root', head: 'pelvis', tail: { lerp: ['pelvis', 'chest', 0.5] }, role: 'pelvis', side: 'C' },
    { name: 'chest', parent: 'hips', head: { lerp: ['pelvis', 'chest', 0.5] }, tail: 'neck', role: 'chest', side: 'C' },
    { name: 'neck', parent: 'chest', head: 'neck', tail: 'head', role: 'neck', side: 'C', segments: 2, centerSegments: true },
    { name: 'head', parent: 'neck', head: 'head', tail: 'beak', role: 'head', side: 'C' },
    ...limbBones('wing_l', 'L', 'chest', ['lw_shoulder', 'lw_elbow', 'lw_wrist', 'lw_tip'], ['upper', 'fore', 'hand'], { kind: 'wing', group: 'wing', order: 0 }),
    ...limbBones('wing_r', 'R', 'chest', ['rw_shoulder', 'rw_elbow', 'rw_wrist', 'rw_tip'], ['upper', 'fore', 'hand'], { kind: 'wing', group: 'wing', order: 0 }),
    ...limbBones('leg_l', 'L', 'hips', ['l_hip', 'l_knee', 'l_foot'], ['upper', 'lower'], { kind: 'leg', group: 'rear', order: 0 }, { name: 'foot', dir: [0, 0, 1], scale: 0.4 }),
    ...limbBones('leg_r', 'R', 'hips', ['r_hip', 'r_knee', 'r_foot'], ['upper', 'lower'], { kind: 'leg', group: 'rear', order: 0 }, { name: 'foot', dir: [0, 0, 1], scale: 0.4 }),
    { name: 'tail', parent: 'hips', head: 'tail_base', tail: 'tail_tip', role: 'tail', side: 'C', segments: 2 }
  ]
}
