import type { ClipSpec } from '../clipBuilder'
import type { PoseFrame } from '../pose'
import type { RigInfo } from '../rigInfo'
import { DEG, TAU, damped, keys, periodicNoise, smoothstep, wave } from '../curves'
import { arms, bodyAxis, bodyWave, breathe, defaultPhases, fins, flap, gait, legs, neckAndHead, spread, tailWave, torso, wings } from './layers'
import type { BodyTemplate } from '../../rig/types'

export type AnimCategory = 'Idle' | 'Movement' | 'Combat' | 'Other'

export interface AnimParams {
  /** 0..2, 1 = default strength. */
  intensity: number
}

export interface AnimationTemplate {
  id: string
  /** Default clip name used in the exported file. */
  name: string
  category: AnimCategory
  description: string
  loop: boolean
  /** One of the five core animations (Idle, Walk, Attack, Hurt, Faint). */
  core?: boolean
  /** Body feature the animation needs; it is hidden for body types without it. */
  requires?: 'wings'
  create: (info: RigInfo, p: AnimParams) => ClipSpec
}

// -------------------------------------------------------------------------------------------
// Helpers shared by several templates
// -------------------------------------------------------------------------------------------

function walkCycle (info: RigInfo): number {
  const L = info.metrics.legLength
  // Assumes roughly meter-scale models; clamped so unusual units still give sensible timing.
  return Math.min(1.3, Math.max(0.7, 0.8 * Math.sqrt(Math.max(L, 1e-3) / 0.6)))
}

function hasLegs (info: RigInfo): boolean { return legs(info).length > 0 }
function isLimbless (info: RigInfo): boolean { return legs(info).length === 0 && arms(info).length === 0 }

/** Undulating locomotion for legless bodies: slither (serpents), swim (fish) or squash-hop (blobs). */
function undulate (f: PoseFrame, info: RigInfo, t: number, period: number, amp: number): void {
  const axis = bodyAxis(info).filter(b => b.sign !== 0)
  if (axis.length >= 3) {
    if (info.locomotion === 'swimmer') {
      // Fish: the head stays steady, the back half and tail do most of the work.
      bodyWave(f, info, t, period, amp * 1.8, { wavelengths: 0.75, envelope: s => 0.12 + 0.88 * s * s })
    } else {
      bodyWave(f, info, t, period, amp, { wavelengths: 1.4, envelope: s => 0.45 + 0.55 * s })
    }
  } else {
    // Blob: squash & stretch hop.
    const s = Math.max(0, wave(t, period))
    if (info.pelvis !== null) f.move(info.pelvis, 0, s * info.metrics.size * 0.12 * amp, 0)
    for (const b of info.body) {
      const q = 1 + 0.25 * amp * wave(t, period, 0.25)
      f.scale(b, 1 / Math.sqrt(q), q, 1 / Math.sqrt(q))
    }
    if (info.head !== null) f.pitch(info.head, 0.3 * amp * wave(t, period, 0.4))
  }
  for (const fin of fins(info)) f.raise(fin, amp * 0.6 * wave(t, period * 0.5, fin.sign > 0 ? 0 : 0.5))
}

/** Seconds per wing beat: big wings beat slower. */
function wingPeriod (info: RigInfo): number {
  const w = wings(info)
  const len = w.length > 0 ? w.reduce((a, l) => a + l.length, 0) / w.length : 0.5
  return Math.min(1.4, Math.max(0.35, 0.55 * Math.sqrt(Math.max(len, 1e-3) / 0.6)))
}

/** Legs pulled up under / behind the body while airborne. */
function tuckLegs (f: PoseFrame, info: RigInfo, amount: number): void {
  for (const l of legs(info)) {
    if (Math.abs(l.dir.y) < 0.5) { f.raise(l, 0.3 * amount); continue }
    f.swing(l, (l.group === 'front' ? 0.25 : -0.7) * amount)
    f.flex(l, 1, (l.group === 'front' ? 1.0 : 0.6) * amount)
  }
}

function idleLayer (f: PoseFrame, info: RigInfo, t: number, I: number, duration: number): void {
  breathe(f, info, t, duration / 2, 0.05 * I)
  const look = 0.22 * I * periodicNoise(t, duration, 1.3)
  spread(f, neckAndHead(info), 'Y', look)
  spread(f, info.neck, 'X', 0.05 * I * periodicNoise(t, duration, 4.1))
  if (info.head !== null) f.roll(info.head, 0.05 * I * periodicNoise(t, duration, 2.2))
  tailWave(f, info, t, duration / 2, 0.25 * I)
  if (info.pelvis !== null) f.roll(info.pelvis, 0.015 * I * wave(t, duration))
  for (const w of wings(info)) f.raise(w, 0.04 * I * wave(t, duration / 2, 0.1))
  for (const a of arms(info)) { f.swing(a, 0.04 * I * wave(t, duration / 2, a.sign > 0 ? 0 : 0.5)); f.flex(a, 1, 0.05 * I) }
  for (const a of info.antennae) spread(f, a, 'X', 0.15 * I * wave(t, duration / 2, 0.3))
  if (isLimbless(info)) undulate(f, info, t, duration, 0.08 * I)
}

/** Body sinks and legs fold; amount 0 = standing, 1 = lying on the belly. */
function lieDown (f: PoseFrame, info: RigInfo, amount: number, I: number): void {
  const m = info.metrics
  const drop = Math.max(0, m.hipHeight - m.bodyHalfWidth * 1.1) * amount
  if (info.pelvis !== null) f.move(info.pelvis, 0, -drop, 0)
  for (const l of legs(info)) {
    const sideways = Math.abs(l.dir.y) < 0.5
    if (sideways) { f.raise(l, 0.35 * amount); continue }
    if (l.group === 'front') {
      f.swing(l, 1.1 * amount)
      f.flex(l, 1, -0.2 * amount)
    } else {
      f.swing(l, 0.9 * amount)
      f.flex(l, 1, 1.9 * amount)
      if (l.bones.length >= 3) f.flex(l, 2, -1.2 * amount)
    }
  }
  spread(f, info.neck, 'X', 0.35 * amount * I)
  if (info.head !== null) f.pitch(info.head, 0.15 * amount)
  tailWaveStatic(f, info, 0.5 * amount)
  for (const w of wings(info)) f.fold(w, 0.5 * amount)
}

function tailWaveStatic (f: PoseFrame, info: RigInfo, curl: number): void {
  // Curls the tail sideways toward the creature's left.
  spread(f, info.tail, 'Y', curl * 1.2)
  spread(f, info.tail, 'X', -curl * 0.3)
}

// -------------------------------------------------------------------------------------------
// The library
// -------------------------------------------------------------------------------------------

export const ANIMATION_TEMPLATES: AnimationTemplate[] = [
  // ----------------------------------------------------------------------------- IDLE
  {
    id: 'idle',
    name: 'Idle',
    category: 'Idle',
    core: true,
    loop: true,
    description: 'Standing idle: breathing, looking around, tail sway and subtle body movement.',
    create: (info, { intensity: I }) => ({
      duration: 4,
      loop: true,
      frame: (f, t) => idleLayer(f, info, t, I, 4)
    })
  },
  {
    id: 'idle_breathe',
    name: 'Idle_Breathe',
    category: 'Idle',
    loop: true,
    description: 'Calm breathing only.',
    create: (info, { intensity: I }) => ({
      duration: 3,
      loop: true,
      frame: (f, t) => { breathe(f, info, t, 3, 0.07 * I); tailWave(f, info, t, 3, 0.08 * I) }
    })
  },
  {
    id: 'idle_look',
    name: 'Idle_Look',
    category: 'Idle',
    loop: true,
    description: 'Looks left, then right, with pauses.',
    create: (info, { intensity: I }) => ({
      duration: 5,
      loop: true,
      frame: (f, t) => {
        breathe(f, info, t, 2.5, 0.04 * I)
        const yaw = keys(t, [[0, 0], [0.6, 0.6], [1.8, 0.6], [2.5, -0.6], [3.8, -0.6], [4.5, 0], [5, 0]]) * I
        const tilt = keys(t, [[0, 0], [0.6, -0.08], [1.8, -0.08], [2.5, 0.08], [3.8, 0.08], [4.5, 0], [5, 0]]) * I
        spread(f, neckAndHead(info), 'Y', yaw)
        spread(f, info.neck, 'X', -0.08 * I * Math.abs(yaw))
        if (info.head !== null) f.roll(info.head, tilt)
        spread(f, torso(info), 'Y', yaw * 0.15)
        tailWave(f, info, t, 2.5, 0.12 * I)
      }
    })
  },
  {
    id: 'idle_tail',
    name: 'Idle_Tail',
    category: 'Idle',
    loop: true,
    description: 'Happy tail wag (or fin / body wiggle for creatures without a tail).',
    create: (info, { intensity: I }) => ({
      duration: 1.2,
      loop: true,
      frame: (f, t) => {
        breathe(f, info, t, 1.2, 0.03 * I)
        tailWave(f, info, t, 0.6, 0.9 * I, 'Y', 0.15)
        spread(f, info.tail, 'X', -0.25 * I)
        if (info.pelvis !== null) f.yaw(info.pelvis, -0.03 * I * wave(t, 0.6))
        if (info.tail.length === 0) undulate(f, info, t, 0.6, 0.15 * I)
      }
    })
  },
  {
    id: 'idle_fidget',
    name: 'Idle_Fidget',
    category: 'Idle',
    loop: true,
    description: 'Subtle body movement: weight shifts, a small paw lift and a head tilt.',
    create: (info, { intensity: I }) => ({
      duration: 4,
      loop: true,
      frame: (f, t) => {
        breathe(f, info, t, 2, 0.04 * I)
        const shift = keys(t, [[0, 0], [1, 1], [2, 1], [3, -0.6], [4, 0]])
        if (info.pelvis !== null) {
          f.roll(info.pelvis, 0.04 * I * shift)
          f.move(info.pelvis, -0.03 * info.metrics.size * I * shift, 0, 0)
        }
        const lift = keys(t, [[0, 0], [1.2, 0], [1.5, 1], [1.9, 0], [4, 0]]) * I
        const lifter = [...legs(info).filter(l => l.group === 'front' && l.side === 'L'), ...arms(info).filter(a => a.side === 'L')][0] ?? legs(info)[0]
        if (lifter !== undefined) { f.flex(lifter, 1, 0.6 * lift); f.swing(lifter, 0.15 * lift) }
        if (info.head !== null) f.roll(info.head, -0.18 * I * keys(t, [[0, 0], [2.4, 0], [2.8, 1], [3.6, 1], [4, 0]]))
        tailWave(f, info, t, 2, 0.2 * I)
      }
    })
  },

  // ----------------------------------------------------------------------------- MOVEMENT
  {
    id: 'walk',
    name: 'Walk',
    category: 'Movement',
    core: true,
    loop: true,
    description: 'In-place walk cycle (move the creature in your game code).',
    create: (info, { intensity: I }) => {
      const cycle = walkCycle(info)
      return {
        duration: cycle,
        loop: true,
        frame: (f, t) => {
          if (hasLegs(info)) {
            gait(f, info, t, { cycle, swing: 0.32 * I, flex: 0.6 * I, duty: 0.62, phases: defaultPhases(info, 'walk'), bob: 0.025 * I, sway: 0.03 * I })
          } else {
            undulate(f, info, t, cycle, 0.25 * I)
          }
          spread(f, info.neck, 'X', 0.04 * I * Math.cos(TAU * 2 * t / cycle))
          spread(f, neckAndHead(info), 'Y', 0.04 * I * wave(t, cycle))
          tailWave(f, info, t, cycle, 0.3 * I)
          for (const a of arms(info)) { f.swing(a, -0.35 * I * wave(t, cycle, a.side === 'L' ? 0.5 : 0)); f.flex(a, 1, 0.25 * I) }
          for (const w of wings(info)) f.fold(w, 0.1)
        }
      }
    }
  },
  {
    id: 'run',
    name: 'Run',
    category: 'Movement',
    loop: true,
    description: 'Fast in-place run / gallop.',
    create: (info, { intensity: I }) => {
      const cycle = walkCycle(info) * 0.6
      return {
        duration: cycle,
        loop: true,
        frame: (f, t) => {
          if (hasLegs(info)) {
            gait(f, info, t, { cycle, swing: 0.55 * I, flex: 0.95 * I, duty: 0.4, phases: defaultPhases(info, 'run'), bob: 0.05 * I, sway: 0.02 * I })
            spread(f, torso(info), 'X', 0.12 * I * wave(t, cycle, 0.1))
          } else {
            undulate(f, info, t, cycle, 0.4 * I)
          }
          spread(f, info.neck, 'X', 0.1 + 0.06 * I * wave(t, cycle, 0.35))
          tailWave(f, info, t, cycle, 0.25 * I, 'X')
          for (const a of arms(info)) { f.swing(a, -0.7 * I * wave(t, cycle, a.side === 'L' ? 0.5 : 0)); f.flex(a, 1, 0.9 * I) }
          for (const w of wings(info)) f.fold(w, 0.2)
          if (arms(info).length > 0 && info.pelvis !== null) f.pitch(info.pelvis, 0.12 * I)
        }
      }
    }
  },
  {
    id: 'fly',
    name: 'Fly',
    category: 'Movement',
    loop: true,
    requires: 'wings',
    description: 'Flapping flight in place (move the creature in your game code).',
    create: (info, { intensity: I }) => {
      const period = wingPeriod(info)
      return {
        duration: period * 2,
        loop: true,
        frame: (f, t) => {
          const stroke = flap(f, info, t, period, 0.7 * I)
          if (info.pelvis !== null) f.move(info.pelvis, 0, -0.03 * info.metrics.size * stroke * I, 0)
          tuckLegs(f, info, 1)
          for (const a of arms(info)) { f.swing(a, 0.3); f.flex(a, 1, 0.8) }
          spread(f, torso(info), 'X', 0.04 * stroke * I)
          spread(f, info.neck, 'X', -0.05 * stroke * I)
          tailWave(f, info, t, period * 2, 0.15 * I, 'X')
        }
      }
    }
  },
  {
    id: 'glide',
    name: 'Glide',
    category: 'Movement',
    loop: true,
    requires: 'wings',
    description: 'Soaring with outstretched wings, banking gently.',
    create: (info, { intensity: I }) => ({
      duration: 4,
      loop: true,
      frame: (f, t) => {
        const bank = wave(t, 4)
        f.roll(info.root, -0.15 * bank * I)
        for (const w of wings(info)) {
          f.raise(w, (0.12 + 0.05 * wave(t, 2, w.sign > 0 ? 0 : 0.5) + 0.06 * bank * w.sign) * I)
          for (let j = 1; j < w.bones.length; j++) f.rotate(w.bones[j], w.raiseAxis, -0.04 * j * I)
        }
        tuckLegs(f, info, 1)
        for (const a of arms(info)) { f.swing(a, 0.3); f.flex(a, 1, 0.8) }
        spread(f, neckAndHead(info), 'Y', 0.12 * bank * I)
        tailWave(f, info, t, 4, 0.2 * I)
        if (info.pelvis !== null) f.move(info.pelvis, 0, 0.02 * info.metrics.size * wave(t, 4, 0.25) * I, 0)
      }
    })
  },
  {
    id: 'jump',
    name: 'Jump',
    category: 'Movement',
    loop: false,
    description: 'Crouch, leap up, tuck and land.',
    create: (info, { intensity: I }) => {
      const h = info.metrics.hipHeight
      return {
        duration: 1.2,
        loop: false,
        frame: (f, t) => {
          const crouch = keys(t, [[0, 0], [0.3, 1], [0.4, 0, 'out'], [0.85, 0], [0.95, 0.8, 'out'], [1.2, 0]])
          const air = keys(t, [[0, 0], [0.3, 0], [0.42, 0.7, 'out'], [0.6, 1, 'out'], [0.75, 0.6, 'in'], [0.9, 0, 'in'], [1.2, 0]])
          const tuck = keys(t, [[0, 0], [0.4, 0], [0.55, 1], [0.78, 0.2], [0.9, 0], [1.2, 0]])
          if (info.pelvis !== null) f.move(info.pelvis, 0, (-0.22 * crouch + 0.6 * air) * h * I, 0)
          spread(f, torso(info), 'X', (-0.1 * air + 0.06 * crouch) * I)
          for (const l of legs(info)) {
            f.flex(l, 1, (0.7 * crouch + 0.9 * tuck) * I)
            f.swing(l, (l.group === 'front' ? 0.3 : -0.2) * tuck * I)
          }
          for (const a of arms(info)) { f.raise(a, 0.6 * air * I); f.swing(a, -0.3 * crouch * I) }
          for (const w of wings(info)) f.raise(w, 0.5 * air * I)
          spread(f, info.neck, 'X', (-0.15 * air + 0.15 * crouch) * I)
          spread(f, info.tail, 'X', 0.3 * air * I)
          if (isLimbless(info)) undulate(f, info, t, 0.6, 0.15 * I * (1 - air))
        }
      }
    }
  },
  {
    id: 'land',
    name: 'Land',
    category: 'Movement',
    loop: false,
    description: 'Lands from a fall: impact squash and recover.',
    create: (info, { intensity: I }) => {
      const h = info.metrics.hipHeight
      return {
        duration: 0.8,
        loop: false,
        frame: (f, t) => {
          const impact = keys(t, [[0, 0], [0.1, 1, 'out'], [0.8, 0]])
          const pre = keys(t, [[0, 1], [0.1, 0, 'in']])
          if (info.pelvis !== null) f.move(info.pelvis, 0, (-0.25 * impact + 0.15 * pre) * h * I, 0)
          for (const l of legs(info)) { f.flex(l, 1, (0.8 * impact) * I); f.swing(l, (l.group === 'front' ? 0.25 : -0.1) * pre * I) }
          spread(f, torso(info), 'X', 0.1 * impact * I)
          spread(f, info.neck, 'X', 0.2 * impact * I + 0.05 * damped(t, 0.1, 3, 6))
          spread(f, info.tail, 'X', (0.4 * pre - 0.3 * impact) * I)
          for (const w of wings(info)) f.raise(w, (0.6 * pre - 0.2 * impact) * I)
          for (const a of arms(info)) f.raise(a, 0.4 * impact * I)
          for (const b of info.body) f.scale(b, 1 + 0.2 * impact * I, 1 - 0.25 * impact * I, 1 + 0.2 * impact * I)
          if (info.locomotion === 'blob' && info.head !== null) f.pitch(info.head, 0.25 * I * damped(t, 0.1, 3, 5))
        }
      }
    }
  },
  {
    id: 'turn_left',
    name: 'Turn_Left',
    category: 'Movement',
    loop: false,
    description: 'Turns 90° to the left in place (rotate your character by 90° when it ends).',
    create: (info, p) => turn(info, p, 1)
  },
  {
    id: 'turn_right',
    name: 'Turn_Right',
    category: 'Movement',
    loop: false,
    description: 'Turns 90° to the right in place.',
    create: (info, p) => turn(info, p, -1)
  },

  // ----------------------------------------------------------------------------- COMBAT
  {
    id: 'attack',
    name: 'Attack',
    category: 'Combat',
    core: true,
    loop: false,
    description: 'Basic tackle: wind up, lunge forward, recover.',
    create: (info, { intensity: I }) => {
      const m = info.metrics
      return {
        duration: 1.1,
        loop: false,
        frame: (f, t) => {
          const w = keys(t, [[0, 0], [0.32, 1], [0.42, 0, 'in'], [1.1, 0]])
          const l = keys(t, [[0, 0], [0.32, 0], [0.45, 1, 'out'], [0.6, 1], [1.1, 0]])
          if (info.pelvis !== null) f.move(info.pelvis, 0, (-0.08 * w - 0.03 * l) * m.hipHeight * I, (-0.1 * w + 0.22 * l) * m.bodyLength * I)
          spread(f, torso(info), 'X', (-0.15 * w + 0.12 * l) * I)
          spread(f, info.neck, 'X', (-0.25 * w + 0.2 * l) * I)
          if (info.head !== null) f.pitch(info.head, (-0.15 * w + 0.2 * l) * I)
          if (info.jaw !== null) f.pitch(info.jaw, -0.5 * l * I)
          for (const leg of legs(info)) {
            if (leg.group === 'front') { f.swing(leg, (-0.1 * w + 0.45 * l) * I); f.flex(leg, 1, (0.3 * w) * I) } else { f.swing(leg, (0.1 * w - 0.35 * l) * I); f.flex(leg, 1, (0.45 * w + 0.1 * l) * I) }
          }
          for (const a of arms(info)) { f.swing(a, (-0.4 * w + 1.1 * l) * I); f.flex(a, 1, (0.9 * w + 0.1 * l) * I) }
          for (const wg of wings(info)) { f.raise(wg, (0.6 * w - 0.2 * l) * I); f.swing(wg, 0.4 * l * I) }
          spread(f, info.tail, 'X', (0.2 * w + 0.4 * l) * I)
          if (isLimbless(info) && info.locomotion !== 'blob') {
            // Strike: rear the front of the body up in an S, then lunge forward and down.
            const front = [...torso(info).slice(-3), ...info.neck]
            spread(f, front, 'X', (-0.9 * w + 0.7 * l) * I)
            if (info.head !== null) f.pitch(info.head, (0.5 * w - 0.2 * l) * I)
            spread(f, info.tail, 'Y', 0.3 * w * I)
          }
          if (info.locomotion === 'blob') {
            for (const b of info.body) f.scale(b, 1 + 0.15 * w * I - 0.1 * l * I, 1 - 0.2 * w * I + 0.15 * l * I, 1 + 0.15 * w * I + 0.1 * l * I)
            if (info.head !== null) f.pitch(info.head, (-0.2 * w + 0.35 * l) * I)
          }
        }
      }
    }
  },
  {
    id: 'bite',
    name: 'Bite',
    category: 'Combat',
    loop: false,
    description: 'Quick head snap with jaws.',
    create: (info, { intensity: I }) => ({
      duration: 0.8,
      loop: false,
      frame: (f, t) => {
        const back = keys(t, [[0, 0], [0.22, 1], [0.3, 0, 'in'], [0.8, 0]])
        const snap = keys(t, [[0, 0], [0.22, 0], [0.32, 1, 'out'], [0.42, 1], [0.8, 0]])
        spread(f, info.neck, 'X', (-0.35 * back + 0.35 * snap) * I)
        if (info.head !== null) f.pitch(info.head, (-0.3 * back + 0.3 * snap) * I)
        if (info.jaw !== null) f.pitch(info.jaw, -0.6 * back * I)
        spread(f, torso(info), 'X', (-0.05 * back + 0.08 * snap) * I)
        if (info.pelvis !== null) f.move(info.pelvis, 0, 0, (-0.04 * back + 0.08 * snap) * info.metrics.bodyLength * I)
        if (info.head !== null) f.roll(info.head, 0.15 * snap * I * Math.sin(TAU * 6 * t))
      }
    })
  },
  {
    id: 'claw_swipe',
    name: 'Claw_Swipe',
    category: 'Combat',
    loop: false,
    description: 'Raises a front limb and swipes it across.',
    create: (info, { intensity: I }) => ({
      duration: 0.9,
      loop: false,
      frame: (f, t) => {
        const raise = keys(t, [[0, 0], [0.3, 1], [0.45, 0.4, 'in'], [0.9, 0]])
        const swipe = keys(t, [[0, 0], [0.3, 0], [0.45, 1, 'out'], [0.6, 1], [0.9, 0]])
        const limb = [...arms(info).filter(a => a.side === 'L'), ...legs(info).filter(l => l.group === 'front' && l.side === 'L'), ...wings(info).filter(w => w.side === 'L')][0]
        if (limb !== undefined) {
          f.raise(limb, (0.5 * raise) * I)
          f.swing(limb, (1.0 * raise + 0.3 * swipe) * I)
          f.yaw(limb.bones[0], -0.9 * swipe * I * (limb.sign || 1))
          f.flex(limb, 1, (0.9 * raise - 0.6 * swipe) * I)
        }
        if (info.pelvis !== null) { f.roll(info.pelvis, 0.06 * raise * I); f.move(info.pelvis, 0, 0.05 * raise * info.metrics.hipHeight * I, 0) }
        spread(f, torso(info), 'Y', (0.2 * raise - 0.35 * swipe) * I)
        spread(f, neckAndHead(info), 'Y', -0.2 * swipe * I)
        spread(f, info.tail, 'Y', 0.4 * swipe * I)
      }
    })
  },
  {
    id: 'charge',
    name: 'Charge',
    category: 'Combat',
    loop: true,
    description: 'Head-down charging run (loops).',
    create: (info, { intensity: I }) => {
      const cycle = walkCycle(info) * 0.5
      return {
        duration: cycle,
        loop: true,
        frame: (f, t) => {
          if (hasLegs(info)) gait(f, info, t, { cycle, swing: 0.5 * I, flex: 0.9 * I, duty: 0.4, phases: defaultPhases(info, 'run'), bob: 0.04 * I, sway: 0.01 })
          else undulate(f, info, t, cycle, 0.45 * I)
          if (info.pelvis !== null) f.pitch(info.pelvis, 0.12 * I)
          spread(f, info.neck, 'X', 0.35 * I)
          if (info.head !== null) f.pitch(info.head, 0.15 * I)
          spread(f, info.tail, 'X', 0.15 * I + 0.1 * wave(t, cycle))
          for (const a of arms(info)) { f.swing(a, 0.4 * I); f.flex(a, 1, 1.0 * I) }
          for (const w of wings(info)) f.fold(w, 0.6 * I)
        }
      }
    }
  },
  {
    id: 'special_attack',
    name: 'Special_Attack',
    category: 'Combat',
    loop: false,
    description: 'Powers up (rears up, shakes) and releases a big attack (roar / breath / blast).',
    create: (info, { intensity: I }) => {
      const m = info.metrics
      return {
        duration: 2.0,
        loop: false,
        frame: (f, t) => {
          const charge = keys(t, [[0, 0], [0.6, 1], [1.0, 1], [1.15, 0, 'in'], [2, 0]])
          const blast = keys(t, [[0, 0], [1.0, 0], [1.15, 1, 'out'], [1.55, 1], [2, 0]])
          const shake = charge * 0.04 * I * Math.sin(TAU * 14 * t)
          if (info.pelvis !== null) {
            f.pitch(info.pelvis, (-0.25 * charge + 0.08 * blast) * I * (arms(info).length > 0 ? 0.3 : 1))
            f.move(info.pelvis, 0, (0.08 * charge - 0.06 * blast) * m.hipHeight * I, (-0.05 * charge + 0.08 * blast) * m.bodyLength * I)
            f.roll(info.pelvis, shake)
          }
          spread(f, info.neck, 'X', (-0.35 * charge + 0.25 * blast) * I)
          if (info.head !== null) { f.pitch(info.head, (-0.2 * charge + 0.1 * blast) * I); f.yaw(info.head, shake) }
          if (info.jaw !== null) f.pitch(info.jaw, -0.7 * blast * I)
          for (const l of legs(info)) {
            if (l.group === 'front') { f.swing(l, (0.35 * charge) * I); f.flex(l, 1, 0.5 * charge * I) } else f.flex(l, 1, (0.35 * charge + 0.2 * blast) * I)
          }
          for (const a of arms(info)) { f.raise(a, (0.4 * charge + 0.4 * blast) * I); f.swing(a, 0.9 * blast * I); f.flex(a, 1, (1.0 * charge - 0.8 * blast) * I) }
          for (const w of wings(info)) { f.raise(w, (0.9 * charge - 0.4 * blast) * I); f.swing(w, 0.3 * blast * I) }
          spread(f, info.tail, 'X', (0.5 * charge + 0.2 * blast) * I)
          for (const b of info.body) f.scale(b, 1 + 0.15 * charge * I, 1 + 0.15 * charge * I, 1 + 0.15 * charge * I)
        }
      }
    }
  },
  {
    id: 'hurt',
    name: 'Hurt',
    category: 'Combat',
    core: true,
    loop: false,
    description: 'Taking damage: a sharp recoil, a shiver and recovery.',
    create: (info, { intensity: I }) => {
      const m = info.metrics
      return {
        duration: 0.75,
        loop: false,
        frame: (f, t) => {
          const r = keys(t, [[0, 0], [0.08, 1, 'out'], [0.3, 0.55], [0.75, 0]])
          const shiver = damped(t, 0.08, 7, 6) * I
          if (info.pelvis !== null) { f.move(info.pelvis, 0, -0.04 * r * m.hipHeight * I, -0.1 * r * m.bodyLength * I); f.roll(info.pelvis, 0.04 * shiver) }
          spread(f, torso(info), 'X', -0.15 * r * I)
          spread(f, info.neck, 'X', -0.3 * r * I)
          if (info.head !== null) { f.pitch(info.head, -0.2 * r * I); f.yaw(info.head, 0.3 * r * I); f.roll(info.head, 0.08 * shiver) }
          for (const l of legs(info)) { f.flex(l, 1, 0.25 * r * I); if (l.group === 'front') f.swing(l, 0.15 * r * I) }
          for (const a of arms(info)) { f.raise(a, 0.4 * r * I); f.flex(a, 1, 0.8 * r * I); f.swing(a, 0.3 * r * I) }
          for (const w of wings(info)) f.raise(w, 0.5 * r * I)
          spread(f, info.tail, 'X', -0.35 * r * I)
          spread(f, info.tail, 'Y', 0.15 * shiver)
          for (const b of info.body) f.scale(b, 1 - 0.15 * r * I, 1 + 0.1 * r * I, 1 - 0.15 * r * I)
          if (isLimbless(info)) spread(f, [...torso(info), ...info.tail], 'Y', 0.4 * r * I)
        }
      }
    }
  },
  {
    id: 'faint',
    name: 'Faint',
    category: 'Combat',
    core: true,
    loop: false,
    description: 'Staggers, collapses onto its side and stays down (hold the last frame).',
    create: (info, { intensity: I }) => {
      const m = info.metrics
      const finalRoll = Math.min(1.45, 1.4 * Math.max(0.6, I))
      // Humanoids fall onto their back; everything else (tailed bipeds, birds, quadrupeds...) onto its side.
      const upright = info.locomotion === 'biped' && info.tail.length === 0 && legs(info).length === 2
      const blob = info.locomotion === 'blob'
      return {
        duration: 2.3,
        loop: false,
        frame: (f, t) => {
          const stagger = keys(t, [[0, 0], [0.25, 1], [0.5, -0.8], [0.75, 0.6], [1.0, 0]])
          const buckle = keys(t, [[0, 0], [0.6, 0], [1.1, 1, 'in'], [2.3, 1]])
          const fall = keys(t, [[0, 0], [1.0, 0], [1.55, 1, 'in'], [1.72, 0.93, 'out'], [1.9, 1, 'in'], [2.3, 1]])
          const limp = keys(t, [[0, 0], [1.4, 0], [1.8, 1], [2.3, 1]])
          const roll = finalRoll * fall
          if (blob) {
            // Blobs wobble, then melt into a puddle.
            for (const b of info.body) f.scale(b, 1 + 0.45 * fall * I, 1 - 0.6 * Math.min(1, fall * I), 1 + 0.45 * fall * I)
            if (info.head !== null) { f.pitch(info.head, 0.3 * stagger); f.roll(info.head, 0.4 * limp) }
            if (info.pelvis !== null) f.roll(info.pelvis, 0.1 * stagger * I)
            return
          }
          if (upright) {
            // Bipeds / humanoids fall backward onto their back.
            const pitchBack = -1.35 * fall
            f.pitch(info.root, pitchBack)
            const lift = Math.max(0, m.bodyHalfWidth * 0.9 - m.hipHeight * Math.cos(pitchBack)) * fall
            f.move(info.root, 0, lift, -m.hipHeight * 0.4 * fall)
            for (const l of legs(info)) { f.flex(l, 1, 0.6 * buckle - 0.4 * limp); f.swing(l, 0.3 * limp) }
            for (const a of arms(info)) { f.raise(a, 0.7 * limp); f.flex(a, 1, 0.3 * limp) }
          } else {
            f.roll(info.root, roll)
            // Keep the torso resting on its side at ground level instead of sinking into the floor.
            const restY = m.bodyHalfWidth - m.hipHeight * Math.cos(roll)
            const dropBuckle = -0.18 * m.hipHeight * buckle * (1 - fall)
            f.move(info.root, m.hipHeight * Math.sin(roll) * 0.5, restY * fall + dropBuckle, 0)
            for (const l of legs(info)) {
              f.flex(l, 1, 0.5 * buckle * (1 - limp) + 0.25 * limp)
              f.swing(l, (l.group === 'front' ? 0.2 : -0.15) * limp)
            }
          }
          if (info.pelvis !== null) f.roll(info.pelvis, 0.06 * stagger * I)
          spread(f, torso(info), 'Y', 0.08 * stagger * I)
          spread(f, info.neck, 'X', 0.15 * stagger * stagger + 0.35 * buckle * (1 - limp))
          spread(f, info.neck, 'Z', upright ? 0 : 0.45 * limp)
          if (info.head !== null) { f.pitch(info.head, 0.25 * buckle); f.roll(info.head, upright ? 0.4 * limp : 0.3 * limp) }
          if (info.jaw !== null) f.pitch(info.jaw, -0.2 * limp)
          spread(f, info.tail, 'X', -0.35 * limp)
          spread(f, info.tail, 'Y', 0.2 * stagger)
          // Wings fold back along the body as it goes down.
          for (const w of wings(info)) { f.raise(w, 0.3 * stagger - 0.25 * buckle); f.fold(w, 1.45 * buckle) }
          for (const a of info.antennae) spread(f, a, 'X', 0.5 * limp)
          if (isLimbless(info)) spread(f, [...torso(info), ...info.tail], 'Y', 0.6 * limp)
        }
      }
    }
  },

  // ----------------------------------------------------------------------------- OTHER
  {
    id: 'victory',
    name: 'Victory',
    category: 'Other',
    loop: true,
    description: 'Happy hops with head held high and tail wagging.',
    create: (info, { intensity: I }) => {
      const m = info.metrics
      return {
        duration: 1.4,
        loop: true,
        frame: (f, t) => {
          const hop = Math.max(0, Math.sin(TAU * t / 0.7))
          if (info.pelvis !== null) { f.move(info.pelvis, 0, 0.18 * hop * m.hipHeight * I, 0); f.pitch(info.pelvis, -0.1 * hop * I) }
          spread(f, info.neck, 'X', -0.25 * I)
          if (info.head !== null) f.roll(info.head, 0.15 * I * wave(t, 1.4))
          for (const l of legs(info)) f.flex(l, 1, 0.5 * hop * I)
          for (const a of arms(info)) { f.raise(a, (1.2 + 0.3 * hop) * I); f.flex(a, 1, 0.3 * I) }
          for (const w of wings(info)) f.raise(w, (0.4 + 0.6 * hop) * I)
          tailWave(f, info, t, 0.35, 0.9 * I)
          spread(f, info.tail, 'X', 0.3 * I)
          for (const b of info.body) f.scale(b, 1 - 0.1 * hop * I, 1 + 0.15 * hop * I, 1 - 0.1 * hop * I)
          if (isLimbless(info)) undulate(f, info, t, 0.7, 0.2 * I)
        }
      }
    }
  },
  {
    id: 'sleep',
    name: 'Sleep',
    category: 'Other',
    loop: true,
    description: 'Lying down asleep with slow breathing.',
    create: (info, { intensity: I }) => ({
      duration: 4,
      loop: true,
      frame: (f, t) => {
        lieDown(f, info, 1, 1)
        breathe(f, info, t, 4, 0.06 * I)
        if (info.head !== null) f.pitch(info.head, 0.03 * I * wave(t, 4, 0.2))
        tailWave(f, info, t, 4, 0.04 * I)
        for (const a of arms(info)) { f.flex(a, 1, 0.6); f.swing(a, 0.3) }
      }
    })
  },
  {
    id: 'wake_up',
    name: 'Wake_Up',
    category: 'Other',
    loop: false,
    description: 'Gets up from sleeping, stretches and shakes off.',
    create: (info, { intensity: I }) => ({
      duration: 2.6,
      loop: false,
      frame: (f, t) => {
        const lie = keys(t, [[0, 1], [0.5, 1], [1.4, 0]])
        const stretch = keys(t, [[0, 0], [1.2, 0], [1.6, 1], [2.0, 0]])
        const shake = keys(t, [[0, 0], [1.9, 0], [2.0, 1], [2.4, 1], [2.6, 0]])
        lieDown(f, info, lie, 1)
        if (info.head !== null) f.pitch(info.head, -0.3 * keys(t, [[0, 0], [0.3, 1], [0.8, 0]]) * I)
        spread(f, torso(info), 'X', 0.15 * stretch * I)
        for (const l of legs(info)) if (l.group === 'front') f.swing(l, 0.4 * stretch * I)
        for (const a of arms(info)) { f.raise(a, 1.4 * stretch * I) }
        spread(f, neckAndHead(info), 'Y', 0.2 * shake * Math.sin(TAU * 7 * t) * I)
        spread(f, torso(info), 'Y', 0.08 * shake * Math.sin(TAU * 7 * t + 1) * I)
        for (const w of wings(info)) f.raise(w, 0.8 * stretch * I)
      }
    })
  }
]

function turn (info: RigInfo, { intensity: I }: AnimParams, dir: 1 | -1): ClipSpec {
  const cycle = walkCycle(info) * 0.8
  return {
    duration: 1.1,
    loop: false,
    frame: (f, t) => {
      const u = smoothstep(t / 1.1)
      f.yaw(info.root, dir * (Math.PI / 2) * u)
      const stepping = Math.sin(Math.PI * Math.min(1, t / 1.1))
      if (hasLegs(info)) {
        gait(f, info, t, { cycle, swing: 0.18 * I * stepping, flex: 0.45 * I * stepping, duty: 0.6, phases: defaultPhases(info, 'walk'), bob: 0.015 * stepping, sway: 0 })
      } else {
        undulate(f, info, t, cycle, 0.2 * I * stepping)
      }
      spread(f, neckAndHead(info), 'Y', dir * 0.3 * I * Math.sin(Math.PI * Math.min(1, t / 0.8)))
      spread(f, info.tail, 'Y', -dir * 0.3 * I * stepping)
    }
  }
}

export function templateById (id: string): AnimationTemplate | undefined {
  return ANIMATION_TEMPLATES.find(a => a.id === id)
}

/** Whether an animation makes sense for a body type (e.g. Fly needs wings). */
export function animAvailable (anim: AnimationTemplate, body: BodyTemplate): boolean {
  if (anim.requires === 'wings') return body.bones.some(b => b.limb?.kind === 'wing')
  return true
}



export const CORE_ANIMATIONS = ANIMATION_TEMPLATES.filter(a => a.core === true).map(a => a.id)

// Re-export for convenience
export { DEG }
