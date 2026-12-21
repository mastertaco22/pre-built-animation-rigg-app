import type { BodyTemplate } from '../types'
import { C, center, limbBones } from './helpers'
import { multiLegMarkers } from './insect'

const LEGS = [
  { id: 'l1', label: '1st', group: 'front' as const, guess: [[0.1, 0.4, 0.35], [0.35, 0.9, 0.6], [0.6, 0.02, 0.95]] },
  { id: 'l2', label: '2nd', group: 'front' as const, guess: [[0.12, 0.4, 0.25], [0.45, 0.9, 0.35], [0.9, 0.02, 0.45]] },
  { id: 'l3', label: '3rd', group: 'mid' as const, guess: [[0.12, 0.4, 0.12], [0.45, 0.9, 0.0], [0.9, 0.02, -0.2]] },
  { id: 'l4', label: '4th', group: 'rear' as const, guess: [[0.1, 0.4, 0.02], [0.35, 0.9, -0.3], [0.6, 0.02, -0.75]] }
]

/** Spider: eight legs, a cephalothorax and an abdomen. */
export const spider: BodyTemplate = {
  id: 'spider',
  name: 'Spider',
  description: 'Eight-legged creatures: spiders, scorpions without a tail, crabs (roughly). Legs are numbered front to back.',
  icon: '🕷️',
  ready: true,
  locomotion: 'multileg',
  sample: 'spider.glb',
  markers: [
    center('eyes', 'Front of head', 'Body', C.head, 'Front of the head (eyes / fangs).', [0, 0.45, 0.45]),
    center('thorax', 'Head-body center', 'Body', C.spine, 'Middle of the front body part, where the legs attach.', [0, 0.45, 0.15]),
    center('abdomen', 'Abdomen', 'Body', C.spine, 'Middle of the big rear body part.', [0, 0.6, -0.45]),
    center('spinnerets', 'Abdomen tip', 'Body', C.tail, 'Rear tip of the abdomen.', [0, 0.5, -0.9]),
    ...multiLegMarkers(LEGS)
  ],
  bones: [
    { name: 'root', parent: null, head: '@origin', tail: '@up', role: 'root', side: 'C', deform: false },
    { name: 'body', parent: 'root', head: 'thorax', tail: { lerp: ['thorax', 'eyes', 0.45] }, role: 'pelvis', side: 'C' },
    { name: 'head', parent: 'body', head: { lerp: ['thorax', 'eyes', 0.45] }, tail: 'eyes', role: 'head', side: 'C' },
    { name: 'abdomen', parent: 'body', head: { lerp: ['thorax', 'abdomen', 0.45] }, tail: 'spinnerets', role: 'tail', side: 'C', segments: 2, centerSegments: true },
    ...LEGS.flatMap((l, i) => {
      const r = l.id.replace(/^l/, 'r')
      return [
        ...limbBones(`leg_${l.id}`, 'L', 'body', [`${l.id}_base`, `${l.id}_knee`, `${l.id}_tip`], ['upper', 'lower'], { kind: 'leg', group: l.group, order: i }),
        ...limbBones(`leg_${r}`, 'R', 'body', [`${r}_base`, `${r}_knee`, `${r}_tip`], ['upper', 'lower'], { kind: 'leg', group: l.group, order: i })
      ]
    })
  ]
}
