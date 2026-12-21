import type { BodyTemplate } from '../types'
import { legMarkers, C, center, limbBones, pair } from './helpers'

/** Dragon: a quadruped with a long neck and tail and a pair of wings. */
export const dragon: BodyTemplate = {
  id: 'dragon',
  name: 'Dragon',
  description: 'Four legs, two wings, long neck and tail: dragons, wyverns with front legs, griffins.',
  icon: '🐉',
  ready: true,
  locomotion: 'quadruped',
  sample: 'dragon.glb',
  markers: [
    center('snout', 'Snout tip', 'Head', C.head, 'Front tip of the snout.', [0, 0.75, 1.0]),
    center('head', 'Head', 'Head', C.head, 'Middle of the skull.', [0, 0.8, 0.85]),
    center('neck', 'Neck', 'Body', C.spine, 'Base of the neck, in front of the shoulders.', [0, 0.65, 0.45]),
    center('spine', 'Spine', 'Body', C.spine, 'Middle of the back.', [0, 0.6, 0.15]),
    center('pelvis', 'Pelvis', 'Body', C.spine, 'Hips, above the back legs.', [0, 0.6, -0.12]),
    ...legMarkers('fl', 'Front-left', 'Front legs', 'L', ['shoulder', 'elbow', 'foot'], ['Shoulder', 'Elbow', 'Foot'],
      [[0.07, 0.5, 0.3], [0.09, 0.28, 0.32], [0.09, 0.04, 0.33]], C.left),
    ...legMarkers('fr', 'Front-right', 'Front legs', 'R', ['shoulder', 'elbow', 'foot'], ['Shoulder', 'Elbow', 'Foot'],
      [[-0.07, 0.5, 0.3], [-0.09, 0.28, 0.32], [-0.09, 0.04, 0.33]], C.right),
    ...legMarkers('rl', 'Rear-left', 'Back legs', 'L', ['hip', 'knee', 'foot'], ['Hip', 'Knee', 'Foot'],
      [[0.07, 0.5, -0.12], [0.09, 0.28, -0.08], [0.09, 0.04, -0.12]], C.left),
    ...legMarkers('rr', 'Rear-right', 'Back legs', 'R', ['hip', 'knee', 'foot'], ['Hip', 'Knee', 'Foot'],
      [[-0.07, 0.5, -0.12], [-0.09, 0.28, -0.08], [-0.09, 0.04, -0.12]], C.right),
    ...wingMarkers([[0.06, 0.8, 0.25], [0.3, 0.85, 0.2], [0.6, 0.85, 0.25], [1.0, 0.8, 0.0]]),
    center('tail_base', 'Tail base', 'Tail', C.tail, 'Where the tail leaves the body.', [0, 0.55, -0.25]),
    center('tail_tip', 'Tail tip', 'Tail', C.tail, 'End of the tail.', [0, 0.3, -1.0])
  ],
  bones: [
    { name: 'root', parent: null, head: '@origin', tail: '@up', role: 'root', side: 'C', deform: false },
    { name: 'hips', parent: 'root', head: 'pelvis', tail: 'spine', role: 'pelvis', side: 'C' },
    { name: 'spine', parent: 'hips', head: 'spine', tail: { lerp: ['spine', 'neck', 0.5] }, role: 'spine', side: 'C' },
    { name: 'chest', parent: 'spine', head: { lerp: ['spine', 'neck', 0.5] }, tail: 'neck', role: 'chest', side: 'C' },
    { name: 'neck', parent: 'chest', head: 'neck', tail: 'head', role: 'neck', side: 'C', segments: 3, centerSegments: true },
    { name: 'head', parent: 'neck', head: 'head', tail: 'snout', role: 'head', side: 'C' },
    ...limbBones('fl', 'L', 'chest', ['fl_shoulder', 'fl_elbow', 'fl_foot'], ['upper', 'lower'], { kind: 'leg', group: 'front', order: 0 }, { name: 'foot', dir: [0, 0, 1], scale: 0.3 }),
    ...limbBones('fr', 'R', 'chest', ['fr_shoulder', 'fr_elbow', 'fr_foot'], ['upper', 'lower'], { kind: 'leg', group: 'front', order: 0 }, { name: 'foot', dir: [0, 0, 1], scale: 0.3 }),
    ...limbBones('rl', 'L', 'hips', ['rl_hip', 'rl_knee', 'rl_foot'], ['upper', 'lower'], { kind: 'leg', group: 'rear', order: 0 }, { name: 'foot', dir: [0, 0, 1], scale: 0.3 }),
    ...limbBones('rr', 'R', 'hips', ['rr_hip', 'rr_knee', 'rr_foot'], ['upper', 'lower'], { kind: 'leg', group: 'rear', order: 0 }, { name: 'foot', dir: [0, 0, 1], scale: 0.3 }),
    ...limbBones('wing_l', 'L', 'chest', ['lw_shoulder', 'lw_elbow', 'lw_wrist', 'lw_tip'], ['upper', 'fore', 'hand'], { kind: 'wing', group: 'wing', order: 0 }),
    ...limbBones('wing_r', 'R', 'chest', ['rw_shoulder', 'rw_elbow', 'rw_wrist', 'rw_tip'], ['upper', 'fore', 'hand'], { kind: 'wing', group: 'wing', order: 0 }),
    { name: 'tail', parent: 'hips', head: 'tail_base', tail: 'tail_tip', role: 'tail', side: 'C', segments: 6, centerSegments: true }
  ]
}

/** Four markers per wing, left guesses given (right mirrored). */
export function wingMarkers (g: [[number, number, number], [number, number, number], [number, number, number], [number, number, number]]): BodyTemplate['markers'] {
  return [
    ...pair('lw_shoulder', 'rw_shoulder', 'Left wing root', 'Wings', 'Where the wing joins the back.', g[0], []),
    ...pair('lw_elbow', 'rw_elbow', 'Left wing elbow', 'Wings', 'First bend of the wing (leading edge).', g[1], ['y']),
    ...pair('lw_wrist', 'rw_wrist', 'Left wing wrist', 'Wings', 'Second bend of the wing (leading edge).', g[2], ['y']),
    ...pair('lw_tip', 'rw_tip', 'Left wing tip', 'Wings', 'Outermost tip of the wing.', g[3], ['y'])
  ].map(m => ({ ...m, color: m.side === 'L' ? C.wing : '#f97316' }))
}
