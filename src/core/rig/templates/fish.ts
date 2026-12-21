import type { BodyTemplate } from '../types'
import { C, center, limbBones, pair } from './helpers'

/** Fish: sharks, fish, dolphins, eels with fins. The tail sweeps side to side. */
export const fish: BodyTemplate = {
  id: 'fish',
  name: 'Fish',
  description: 'Swimmers: fish, sharks, eels with fins, tadpoles. The tail sweeps side to side (dolphins and whales, which swim up and down, will look like fish).',
  icon: '🐟',
  ready: true,
  locomotion: 'swimmer',
  sample: 'shark.glb',
  markers: [
    center('snout', 'Snout tip', 'Head', C.head, 'Front tip of the head.', [0, 0.4, 1.0]),
    center('head', 'Head', 'Head', C.head, 'Back of the head / gills.', [0, 0.4, 0.55]),
    center('body', 'Body center', 'Body', C.spine, 'Middle of the body, along the spine.', [0, 0.4, 0.05]),
    center('tail_base', 'Tail base', 'Tail', C.tail, 'Narrow part just before the tail fin.', [0, 0.4, -0.65]),
    center('tail_tip', 'Tail fin tip', 'Tail', C.tail, 'End of the tail fin.', [0, 0.45, -1.0]),
    ...pair('l_fin_base', 'r_fin_base', 'Left fin base', 'Fins', 'Where the side (pectoral) fin joins the body.', [0.15, 0.3, 0.35], []),
    ...pair('l_fin_tip', 'r_fin_tip', 'Left fin tip', 'Fins', 'Tip of the side fin.', [0.9, 0.15, 0.1], [])
  ],
  bones: [
    { name: 'root', parent: null, head: '@origin', tail: '@up', role: 'root', side: 'C', deform: false },
    { name: 'hips', parent: 'root', head: 'body', tail: { lerp: ['body', 'head', 0.5] }, role: 'pelvis', side: 'C' },
    { name: 'chest', parent: 'hips', head: { lerp: ['body', 'head', 0.5] }, tail: 'head', role: 'chest', side: 'C' },
    { name: 'head', parent: 'chest', head: 'head', tail: 'snout', role: 'head', side: 'C' },
    { name: 'tail', parent: 'hips', head: 'body', tail: 'tail_base', role: 'tail', side: 'C', segments: 3, centerSegments: true },
    { name: 'tail_fin', parent: 'tail', head: 'tail_base', tail: 'tail_tip', role: 'tail', side: 'C' },
    ...limbBones('fin_l', 'L', 'chest', ['l_fin_base', 'l_fin_tip'], ['fin'], { kind: 'fin', group: 'fin', order: 0 }),
    ...limbBones('fin_r', 'R', 'chest', ['r_fin_base', 'r_fin_tip'], ['fin'], { kind: 'fin', group: 'fin', order: 0 })
  ]
}
