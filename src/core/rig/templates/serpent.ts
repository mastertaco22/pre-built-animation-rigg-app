import type { BodyTemplate } from '../types'
import { C, center } from './helpers'

/** Serpent: snakes, worms, eels on land, wyrms without legs. Seven markers along the body. */
export const serpent: BodyTemplate = {
  id: 'serpent',
  name: 'Serpent',
  description: 'Long legless bodies: snakes, worms, nagas without arms, sea serpents. Place the body markers along the spine, front to back.',
  icon: '🐍',
  ready: true,
  locomotion: 'serpent',
  sample: 'snake.glb',
  markers: [
    center('snout', 'Snout tip', 'Head', C.head, 'Front tip of the head.', [0, 0.5, 1.0]),
    center('head', 'Head', 'Head', C.head, 'Back of the head / jaw hinge.', [0, 0.5, 0.92]),
    center('neck', 'Neck', 'Body', C.spine, 'Just behind the head.', [0, 0.5, 0.8]),
    center('body_1', 'Front body', 'Body', C.spine, 'About a quarter of the way along the body.', [0, 0.5, 0.45]),
    center('body_2', 'Middle body', 'Body', C.spine, 'Middle of the body.', [0, 0.5, 0.0]),
    center('body_3', 'Rear body', 'Body', C.spine, 'About three quarters along the body.', [0, 0.5, -0.5]),
    center('tail_tip', 'Tail tip', 'Tail', C.tail, 'End of the tail.', [0, 0.5, -1.0])
  ],
  bones: [
    { name: 'root', parent: null, head: '@origin', tail: '@up', role: 'root', side: 'C', deform: false },
    { name: 'hips', parent: 'root', head: 'body_2', tail: { lerp: ['body_2', 'body_1', 0.34] }, role: 'pelvis', side: 'C' },
    { name: 'spine', parent: 'hips', head: { lerp: ['body_2', 'body_1', 0.34] }, tail: 'body_1', role: 'spine', side: 'C', segments: 2, centerSegments: true },
    { name: 'chest', parent: 'spine', head: 'body_1', tail: 'neck', role: 'chest', side: 'C', segments: 3, centerSegments: true },
    { name: 'neck', parent: 'chest', head: 'neck', tail: 'head', role: 'neck', side: 'C' },
    { name: 'head', parent: 'neck', head: 'head', tail: 'snout', role: 'head', side: 'C' },
    { name: 'tail', parent: 'hips', head: 'body_2', tail: 'body_3', role: 'tail', side: 'C', segments: 3, centerSegments: true },
    { name: 'tail_end', parent: 'tail', head: 'body_3', tail: 'tail_tip', role: 'tail', side: 'C', segments: 4, centerSegments: true }
  ]
}
