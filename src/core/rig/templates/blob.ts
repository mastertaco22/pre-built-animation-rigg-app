import type { BodyTemplate } from '../types'
import { C, center } from './helpers'

/** Blob: slimes, jellies, ghosts, simple mascots — squash and stretch instead of limbs. */
export const blob: BodyTemplate = {
  id: 'blob',
  name: 'Blob',
  description: 'Limbless round creatures: slimes, jellies, ghosts, balls with eyes. Animations use squash & stretch.',
  icon: '🫧',
  ready: true,
  locomotion: 'blob',
  sample: 'slime.glb',
  markers: [
    center('base', 'Bottom', 'Body', C.spine, 'Bottom center, where it touches the ground.', [0, 0.02, 0], []),
    center('center', 'Center', 'Body', C.spine, 'Middle of the body.', [0, 0.45, 0], ['z']),
    center('top', 'Top', 'Head', C.head, 'Top of the body (or of the head part).', [0, 0.98, 0], [])
  ],
  bones: [
    { name: 'root', parent: null, head: '@origin', tail: '@up', role: 'root', side: 'C', deform: false },
    { name: 'hips', parent: 'root', head: 'base', tail: { lerp: ['base', 'center', 0.4] }, role: 'pelvis', side: 'C' },
    { name: 'body', parent: 'hips', head: { lerp: ['base', 'center', 0.4] }, tail: { lerp: ['center', 'top', 0.35] }, role: 'body', side: 'C' },
    { name: 'head', parent: 'body', head: { lerp: ['center', 'top', 0.35] }, tail: 'top', role: 'head', side: 'C' }
  ]
}
