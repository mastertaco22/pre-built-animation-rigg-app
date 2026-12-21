import type { MarkerDef } from '../types'
import type { Side, Vec3 } from '../../types'

/** Marker colors: body center = violet, left = blue, right = pink, head = gold, tail = teal. */
export const C = {
  head: '#facc15',
  spine: '#a78bfa',
  left: '#60a5fa',
  right: '#f472b6',
  tail: '#2dd4bf',
  wing: '#fb923c',
  extra: '#4ade80'
}

const HINTS: Record<string, string> = {
  shoulder: 'Top of the leg where it joins the body.',
  hip: 'Top of the back leg where it joins the body.',
  elbow: 'The bend in the middle of the leg.',
  knee: 'The bend in the middle of the leg.',
  foot: 'The paw / hoof, near the ground.',
  hand: 'The hand / wrist.',
  wrist: 'The wrist / end of the forearm.',
  tip: 'The very end of the limb.'
}

export function legMarkers (
  prefix: string, sideLabel: string, group: string, side: Side,
  joints: string[], labels: string[], guesses: Vec3[], color: string
): MarkerDef[] {
  const mirrorPrefix = side === 'L' ? prefix.replace(/l$/, 'r') : prefix.replace(/r$/, 'l')
  return joints.map((j, i) => ({
    id: `${prefix}_${j}`,
    label: `${sideLabel} ${labels[i].toLowerCase()}`,
    group,
    side,
    mirror: `${mirrorPrefix}_${j}`,
    color,
    hint: HINTS[j] ?? 'Place inside the limb at this joint.',
    guess: guesses[i],
    // The first joint usually sits inside the torso; lower joints sit inside the limb itself.
    snap: i === 0 ? [] : ['x', 'z'] as Array<'x' | 'y' | 'z'>
  }))
}

/** Creates a mirrored copy of left-side markers (x negated, ids/labels swapped). */
export function mirrorMarkers (left: MarkerDef[], rename: (id: string) => string, relabel: (label: string) => string, color: string): MarkerDef[] {
  return left.map(m => ({
    ...m,
    id: rename(m.id),
    label: relabel(m.label),
    side: 'R' as Side,
    mirror: m.id,
    color,
    guess: [-m.guess[0], m.guess[1], m.guess[2]] as Vec3
  }))
}
