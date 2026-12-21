import type { PoseFrame } from '../pose'
import { AXES } from '../pose'
import type { LimbChain, RigInfo } from '../rigInfo'
import { TAU, stepCycle, wave } from '../curves'

/** Reusable motion layers. All angles are radians, all offsets are relative to creature metrics. */

export function legs (info: RigInfo): LimbChain[] { return info.limbs.filter(l => l.kind === 'leg') }
export function arms (info: RigInfo): LimbChain[] { return info.limbs.filter(l => l.kind === 'arm') }
export function wings (info: RigInfo): LimbChain[] { return info.limbs.filter(l => l.kind === 'wing') }
export function fins (info: RigInfo): LimbChain[] { return info.limbs.filter(l => l.kind === 'fin') }

/** Bones from the pelvis up to the chest (pelvis excluded). */
export function torso (info: RigInfo): number[] { return info.spine }
export function neckAndHead (info: RigInfo): number[] { return info.head !== null ? [...info.neck, info.head] : [...info.neck] }

/** Distributes an angle over a chain so the total rotation equals `total`. */
export function spread (f: PoseFrame, bones: number[], axis: 'X' | 'Y' | 'Z', total: number, weights?: number[]): void {
  if (bones.length === 0) return
  const w = weights ?? bones.map(() => 1)
  const sum = w.reduce((a, b) => a + b, 0)
  bones.forEach((b, i) => f.rotate(b, AXES[axis], total * w[i] / sum))
}

/** Chest rising and falling. */
export function breathe (f: PoseFrame, info: RigInfo, t: number, period: number, amp: number): void {
  const s = wave(t, period)
  spread(f, torso(info), 'X', -amp * s)
  spread(f, info.neck, 'X', amp * 0.6 * s)
  if (info.head !== null) f.pitch(info.head, amp * 0.3 * s)
  for (const b of info.body) f.scale(b, 1 + amp * 0.25 * s, 1 + amp * 0.35 * s, 1 + amp * 0.25 * s)
  for (const w of info.limbs.filter(l => l.kind === 'wing')) f.raise(w, amp * 0.3 * s)
}

/** Tail sway: a traveling sine wave down the chain. */
export function tailWave (f: PoseFrame, info: RigInfo, t: number, period: number, amp: number, axis: 'X' | 'Y' = 'Y', lag = 0.12): void {
  const n = info.tail.length
  info.tail.forEach((b, i) => {
    const grow = 0.5 + i / Math.max(1, n - 1)
    f.rotate(b, AXES[axis], (amp / Math.max(1, n)) * 2 * grow * wave(t, period, -i * lag))
  })
}

/** A traveling wave along an arbitrary chain (serpents, fish bodies). */
export function chainWave (f: PoseFrame, bones: number[], t: number, period: number, amp: number, axis: 'X' | 'Y' | 'Z', wavelength = 1, grow = 0.5): void {
  const n = bones.length
  bones.forEach((b, i) => {
    const u = n > 1 ? i / (n - 1) : 0
    f.rotate(b, AXES[axis], amp * (1 - grow + grow * u) * wave(t, period, -u * wavelength))
  })
}

export interface GaitParams {
  cycle: number
  swing: number
  flex: number
  duty: number
  /** Leg id -> phase offset in cycles. */
  phases: Map<string, number>
  bob: number
  sway: number
}

/** Default phase offsets for any number of legs: lateral-sequence walk for 4, alternating for 2, tripod for 6, etc. */
export function defaultPhases (info: RigInfo, style: 'walk' | 'run' = 'walk'): Map<string, number> {
  const ls = legs(info)
  const m = new Map<string, number>()
  if (ls.length === 4) {
    const walk: Record<string, number> = { 'rear-L': 0, 'front-L': 0.25, 'rear-R': 0.5, 'front-R': 0.75 }
    const run: Record<string, number> = { 'rear-L': 0, 'rear-R': 0.1, 'front-L': 0.5, 'front-R': 0.6 }
    for (const l of ls) m.set(l.id, (style === 'run' ? run : walk)[`${l.group === 'front' ? 'front' : 'rear'}-${l.side}`] ?? 0)
    return m
  }
  if (ls.length === 2) {
    for (const l of ls) m.set(l.id, l.side === 'L' ? 0 : 0.5)
    return m
  }
  // Multi-legged: alternate sides, and alternate each pair along the body (tripod / tetrapod gaits).
  for (const l of ls) {
    const base = l.side === 'L' ? 0 : 0.5
    m.set(l.id, (base + (l.order % 2) * 0.5) % 1)
  }
  return m
}

/** Drives all legs through a step cycle and adds body bob / sway. */
export function gait (f: PoseFrame, info: RigInfo, t: number, p: GaitParams): void {
  const h = info.metrics.hipHeight
  for (const l of legs(info)) {
    const phase = t / p.cycle + (p.phases.get(l.id) ?? 0)
    const { s, lift } = stepCycle(phase, p.duty)
    const sideways = Math.abs(l.dir.y) < 0.5 // spider/insect legs spread sideways
    f.swing(l, p.swing * s)
    if (sideways) {
      f.raise(l, p.flex * 0.5 * lift)
    } else {
      f.flex(l, 1, p.flex * lift)
      if (l.bones.length >= 3) {
        // Keep the foot roughly flat during stance; curl it during the swing.
        f.rotate(l.bones[l.bones.length - 1], l.swingAxis, -p.swing * s * (1 - lift))
        f.flex(l, l.bones.length - 1, -p.flex * 0.6 * lift)
      }
    }
  }
  if (info.pelvis !== null) {
    f.move(info.pelvis, 0, -p.bob * h * (0.5 + 0.5 * Math.cos(TAU * 2 * t / p.cycle)), 0)
    f.roll(info.pelvis, p.sway * Math.sin(TAU * t / p.cycle))
  }
  spread(f, torso(info), 'Y', -p.sway * 0.8 * Math.sin(TAU * t / p.cycle))
}

export interface BodyAxisBone {
  bone: number
  /** 0 at the front of the body (head), 1 at the tail tip. */
  s: number
  /** Fraction of the body length this bone covers. */
  frac: number
  /** +1 for bones whose children lie toward the head, -1 toward the tail, 0 for the pelvis. */
  sign: number
}

/**
 * The bones along the body's main axis (head, neck, spine, pelvis, tail) ordered from the head
 * to the tail tip, with their position along the body. Works whatever bone is the hierarchy root.
 */
export function bodyAxis (info: RigInfo): BodyAxisBone[] {
  const bones = info.rig.bones
  const len = (i: number): number => Math.hypot(bones[i].tail[0] - bones[i].head[0], bones[i].tail[1] - bones[i].head[1], bones[i].tail[2] - bones[i].head[2])
  const front = [...(info.head !== null ? [info.head] : []), ...[...info.neck].reverse(), ...[...info.spine].reverse()]
  const ordered: Array<{ bone: number, sign: number, length: number }> = []
  for (const b of front) ordered.push({ bone: b, sign: 1, length: len(b) })
  if (info.pelvis !== null) ordered.push({ bone: info.pelvis, sign: 0, length: 0 })
  for (const b of info.tail) ordered.push({ bone: b, sign: -1, length: len(b) })
  const total = ordered.reduce((a, o) => a + o.length, 0)
  if (total <= 0) return []
  // Pivot of a forward bone is its head (the end toward the tail); of a tail bone its head too (toward the pelvis).
  let acc = 0
  const out: BodyAxisBone[] = []
  for (const o of ordered) {
    if (o.sign > 0) { acc += o.length; out.push({ bone: o.bone, s: acc / total, frac: o.length / total, sign: 1 }) } else if (o.sign === 0) {
      out.push({ bone: o.bone, s: acc / total, frac: 0, sign: 0 })
    } else { out.push({ bone: o.bone, s: acc / total, frac: o.length / total, sign: -1 }); acc += o.length }
  }
  return out
}

/**
 * A curvature wave that travels from head to tail along the whole body (snake slither, fish swim).
 * `amp` ≈ the largest heading change of a body section in radians; `wavelengths` = waves visible
 * along the body; `envelope` shapes the amplitude from head (s=0) to tail (s=1).
 */
export function bodyWave (
  f: PoseFrame, info: RigInfo, t: number, period: number, amp: number,
  opts: { wavelengths?: number, axis?: 'X' | 'Y', envelope?: (s: number) => number } = {}
): void {
  const wl = opts.wavelengths ?? 1
  const env = opts.envelope ?? ((s: number) => 0.35 + 0.65 * s)
  const axis = AXES[opts.axis ?? 'Y']
  for (const b of bodyAxis(info)) {
    if (b.sign === 0 || b.frac === 0) continue
    const k = amp * TAU * wl * b.frac * env(b.s) * Math.sin(TAU * (t / period - b.s * wl))
    f.rotate(b.bone, axis, b.sign * k)
  }
}

/** Wing flap: down-stroke is faster than the up-stroke; outer wing segments trail behind. */
export function flap (f: PoseFrame, info: RigInfo, t: number, period: number, amp: number): number {
  const u = ((t / period) % 1 + 1) % 1
  // Asymmetric stroke: up for 60% of the cycle, down for 40%. Value +1 = wings up, -1 = down.
  const stroke = u < 0.6 ? -Math.cos(Math.PI * u / 0.6) : Math.cos(Math.PI * (u - 0.6) / 0.4)
  for (const w of wings(info)) {
    f.raise(w, amp * stroke)
    f.swing(w, 0.12 * amp * Math.sin(TAU * u))
    // Outer segments lag: bend them against the stroke direction.
    const lag = Math.sin(TAU * (u - 0.12))
    for (let j = 1; j < w.bones.length; j++) f.rotate(w.bones[j], w.raiseAxis, -0.25 * amp * lag * j)
  }
  return stroke
}
