import type { BoneDef, LimbInfo, MarkerDef } from '../types'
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

/**
 * Bones for a limb that runs through a list of markers (one bone per pair of consecutive markers).
 * `end` optionally adds a final bone that continues past the last marker (feet, hands).
 */
export function limbBones (
  id: string, side: 'L' | 'R', parent: string, markers: string[], names: string[],
  limb: Omit<LimbInfo, 'id'>, end?: { name: string, dir: Vec3 | 'continue', scale: number }
): BoneDef[] {
  const info: LimbInfo = { id, ...limb }
  const out: BoneDef[] = []
  let p = parent
  for (let i = 0; i < markers.length - 1; i++) {
    const name = `${id}_${names[i]}`
    out.push({ name, parent: p, head: markers[i], tail: markers[i + 1], role: 'limb', side, limb: info })
    p = name
  }
  if (end !== undefined) {
    out.push({ name: `${id}_${end.name}`, parent: p, head: markers[markers.length - 1], tail: { dir: end.dir, scale: end.scale }, role: 'limb', side, limb: info })
  }
  return out
}

/** Marker for the body's center line. */
export function center (id: string, label: string, group: string, color: string, hint: string, guess: Vec3, snap?: Array<'x' | 'y' | 'z'>): MarkerDef {
  return { id, label, group, side: 'C', color, hint, guess, snap }
}

/** A left marker plus its mirrored right partner. `id` is the left id with an "l" prefix (e.g. "lw_tip"). */
export function pair (
  idL: string, idR: string, labelL: string, group: string, hint: string, guessL: Vec3, snap?: Array<'x' | 'y' | 'z'>
): MarkerDef[] {
  const labelR = labelL.replace(/^Left/, 'Right')
  return [
    { id: idL, label: labelL, group, side: 'L', mirror: idR, color: C.left, hint, guess: guessL, snap },
    { id: idR, label: labelR, group, side: 'R', mirror: idL, color: C.right, hint, guess: [-guessL[0], guessL[1], guessL[2]], snap }
  ]
}
