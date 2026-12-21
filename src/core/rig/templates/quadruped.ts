import type { BodyTemplate } from '../types'
import { legMarkers, C } from './helpers'

/**
 * Quadruped (dogs, cats, foxes, horses, most four-legged creatures).
 * 19 markers: the 18 from the design brief plus a snout tip that gives the head its direction.
 */
export const quadruped: BodyTemplate = {
  id: 'quadruped',
  name: 'Quadruped',
  description: 'Four-legged creatures: dogs, cats, foxes, horses, lizards on all fours.',
  icon: '🐾',
  ready: true,
  locomotion: 'quadruped',
  sample: 'fox.glb',
  markers: [
    { id: 'snout', label: 'Snout tip', group: 'Head', side: 'C', color: C.head, hint: 'Front tip of the nose / muzzle.', guess: [0, 0.72, 1.0] },
    { id: 'head', label: 'Head', group: 'Head', side: 'C', color: C.head, hint: 'Middle of the skull, between the ears.', guess: [0, 0.8, 0.78] },
    { id: 'neck', label: 'Neck', group: 'Body', side: 'C', color: C.spine, hint: 'Base of the neck, where it meets the shoulders.', guess: [0, 0.66, 0.5] },
    { id: 'spine', label: 'Spine', group: 'Body', side: 'C', color: C.spine, hint: 'Middle of the back, inside the body.', guess: [0, 0.62, 0.0] },
    { id: 'pelvis', label: 'Pelvis', group: 'Body', side: 'C', color: C.spine, hint: 'Hips, above the back legs.', guess: [0, 0.62, -0.5] },
    ...legMarkers('fl', 'Front-left', 'Front legs', 'L', ['shoulder', 'elbow', 'foot'], ['Shoulder', 'Elbow', 'Foot'],
      [[0.5, 0.55, 0.45], [0.5, 0.3, 0.42], [0.5, 0.04, 0.45]], C.left),
    ...legMarkers('fr', 'Front-right', 'Front legs', 'R', ['shoulder', 'elbow', 'foot'], ['Shoulder', 'Elbow', 'Foot'],
      [[-0.5, 0.55, 0.45], [-0.5, 0.3, 0.42], [-0.5, 0.04, 0.45]], C.right),
    ...legMarkers('rl', 'Rear-left', 'Back legs', 'L', ['hip', 'knee', 'foot'], ['Hip', 'Knee', 'Foot'],
      [[0.5, 0.55, -0.5], [0.5, 0.3, -0.45], [0.5, 0.04, -0.52]], C.left),
    ...legMarkers('rr', 'Rear-right', 'Back legs', 'R', ['hip', 'knee', 'foot'], ['Hip', 'Knee', 'Foot'],
      [[-0.5, 0.55, -0.5], [-0.5, 0.3, -0.45], [-0.5, 0.04, -0.52]], C.right),
    { id: 'tail_base', label: 'Tail base', group: 'Tail', side: 'C', color: C.tail, hint: 'Where the tail leaves the body.', guess: [0, 0.62, -0.72] },
    { id: 'tail_tip', label: 'Tail tip', group: 'Tail', side: 'C', color: C.tail, hint: 'End of the tail.', guess: [0, 0.62, -1.0] }
  ],
  bones: [
    { name: 'root', parent: null, head: '@origin', tail: '@up', role: 'root', side: 'C', deform: false },
    { name: 'hips', parent: 'root', head: 'pelvis', tail: 'spine', role: 'pelvis', side: 'C' },
    { name: 'spine', parent: 'hips', head: 'spine', tail: { lerp: ['spine', 'neck', 0.5] }, role: 'spine', side: 'C' },
    { name: 'chest', parent: 'spine', head: { lerp: ['spine', 'neck', 0.5] }, tail: 'neck', role: 'chest', side: 'C' },
    { name: 'neck', parent: 'chest', head: 'neck', tail: 'head', role: 'neck', side: 'C', segments: 2, centerSegments: true },
    { name: 'head', parent: 'neck', head: 'head', tail: 'snout', role: 'head', side: 'C' },
    ...legBones('fl', 'L', 'chest', ['shoulder', 'elbow', 'foot'], 'front'),
    ...legBones('fr', 'R', 'chest', ['shoulder', 'elbow', 'foot'], 'front'),
    ...legBones('rl', 'L', 'hips', ['hip', 'knee', 'foot'], 'rear'),
    ...legBones('rr', 'R', 'hips', ['hip', 'knee', 'foot'], 'rear'),
    { name: 'tail', parent: 'hips', head: 'tail_base', tail: 'tail_tip', role: 'tail', side: 'C', segments: 4, centerSegments: true }
  ]
}

function legBones (id: string, side: 'L' | 'R', parent: string, joints: [string, string, string], group: 'front' | 'rear'): BodyTemplate['bones'] {
  const limb = { id, kind: 'leg' as const, group, order: 0 }
  const [a, b, c] = joints.map(j => `${id}_${j}`)
  return [
    { name: `${id}_upper`, parent, head: a, tail: b, role: 'limb', side, limb },
    { name: `${id}_lower`, parent: `${id}_upper`, head: b, tail: c, role: 'limb', side, limb },
    { name: `${id}_foot`, parent: `${id}_lower`, head: c, tail: { dir: [0, 0, 1], scale: 0.3 }, role: 'limb', side, limb }
  ]
}
