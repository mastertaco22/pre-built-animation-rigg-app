import type { BodyTemplate, MarkerDef } from '../types'
import { C, center, limbBones, pair } from './helpers'

const LEGS = [
  { id: 'l1', label: 'front', group: 'front' as const, guess: [[0.12, 0.35, 0.28], [0.45, 0.45, 0.45], [0.75, 0.02, 0.65]] },
  { id: 'l2', label: 'middle', group: 'mid' as const, guess: [[0.14, 0.35, 0.12], [0.5, 0.45, 0.12], [0.95, 0.02, 0.1]] },
  { id: 'l3', label: 'back', group: 'rear' as const, guess: [[0.12, 0.35, -0.02], [0.45, 0.45, -0.3], [0.75, 0.02, -0.6]] }
]

export function multiLegMarkers (legs: Array<{ id: string, label: string, guess: number[][] }>): MarkerDef[] {
  const out: MarkerDef[] = []
  for (const l of legs) {
    const r = l.id.replace(/^l/, 'r')
    const name = `Left ${l.label} leg`
    out.push(...pair(`${l.id}_base`, `${r}_base`, `${name}: base`, 'Legs', 'Where the leg joins the body.', l.guess[0] as [number, number, number], []))
    out.push(...pair(`${l.id}_knee`, `${r}_knee`, `${name}: knee`, 'Legs', 'The highest bend of the leg.', l.guess[1] as [number, number, number], ['y']))
    out.push(...pair(`${l.id}_tip`, `${r}_tip`, `${name}: tip`, 'Legs', 'End of the leg, on the ground.', l.guess[2] as [number, number, number], []))
  }
  return out
}

/** Insect: six legs, head with antennae, thorax and abdomen (ants, beetles, mantises). */
export const insect: BodyTemplate = {
  id: 'insect',
  name: 'Insect',
  description: 'Six-legged bugs: beetles, ants, mantises, giant insects. Wings are treated as part of the body.',
  icon: '🐜',
  ready: true,
  locomotion: 'multileg',
  sample: 'beetle.glb',
  markers: [
    center('mouth', 'Mouth / mandibles', 'Head', C.head, 'Front tip of the head.', [0, 0.35, 0.82]),
    center('head', 'Head', 'Head', C.head, 'Middle of the head.', [0, 0.38, 0.62]),
    center('thorax', 'Thorax', 'Body', C.spine, 'Middle body part, where the legs attach.', [0, 0.38, 0.15]),
    center('abdomen_base', 'Abdomen start', 'Body', C.spine, 'Where the abdomen joins the thorax.', [0, 0.4, -0.12]),
    center('abdomen_tip', 'Abdomen tip', 'Body', C.tail, 'Rear tip of the abdomen.', [0, 0.38, -0.95]),
    ...pair('l_ant_base', 'r_ant_base', 'Left antenna base', 'Antennae', 'Where the antenna leaves the head.', [0.05, 0.5, 0.75], []),
    ...pair('l_ant_tip', 'r_ant_tip', 'Left antenna tip', 'Antennae', 'End of the antenna.', [0.25, 0.75, 1.0], []),
    ...multiLegMarkers(LEGS)
  ],
  bones: [
    { name: 'root', parent: null, head: '@origin', tail: '@up', role: 'root', side: 'C', deform: false },
    { name: 'thorax', parent: 'root', head: 'thorax', tail: { lerp: ['thorax', 'head', 0.75] }, role: 'pelvis', side: 'C' },
    { name: 'head', parent: 'thorax', head: { lerp: ['thorax', 'head', 0.75] }, tail: 'mouth', role: 'head', side: 'C' },
    { name: 'antenna_l', parent: 'head', head: 'l_ant_base', tail: 'l_ant_tip', role: 'antenna', side: 'L', segments: 2 },
    { name: 'antenna_r', parent: 'head', head: 'r_ant_base', tail: 'r_ant_tip', role: 'antenna', side: 'R', segments: 2 },
    { name: 'abdomen', parent: 'thorax', head: 'abdomen_base', tail: 'abdomen_tip', role: 'tail', side: 'C', segments: 2, centerSegments: true },
    ...LEGS.flatMap((l, i) => {
      const r = l.id.replace(/^l/, 'r')
      return [
        ...limbBones(`leg_${l.id}`, 'L', 'thorax', [`${l.id}_base`, `${l.id}_knee`, `${l.id}_tip`], ['upper', 'lower'], { kind: 'leg', group: l.group, order: i }),
        ...limbBones(`leg_${r}`, 'R', 'thorax', [`${r}_base`, `${r}_knee`, `${r}_tip`], ['upper', 'lower'], { kind: 'leg', group: l.group, order: i })
      ]
    })
  ]
}
