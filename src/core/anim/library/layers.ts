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
