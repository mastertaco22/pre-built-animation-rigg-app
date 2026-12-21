/** Small curve toolkit for authoring procedural animation. */

export const TAU = Math.PI * 2
export const DEG = Math.PI / 180

export function clamp01 (x: number): number { return x < 0 ? 0 : x > 1 ? 1 : x }
export function smoothstep (x: number): number { const t = clamp01(x); return t * t * (3 - 2 * t) }
export function smootherstep (x: number): number { const t = clamp01(x); return t * t * t * (t * (t * 6 - 15) + 10) }
export function lerp (a: number, b: number, t: number): number { return a + (b - a) * t }

/** Periodic sine with period `period` and phase offset in cycles. */
export function wave (t: number, period: number, phase = 0): number {
  return Math.sin(TAU * (t / period + phase))
}

export type Ease = 'linear' | 'smooth' | 'in' | 'out' | 'back'

function applyEase (u: number, e: Ease): number {
  switch (e) {
    case 'linear': return u
    case 'in': return u * u * u
    case 'out': return 1 - (1 - u) ** 3
    case 'back': { const s = 1.70158; const v = u - 1; return 1 + v * v * ((s + 1) * v + s) }
    default: return smootherstep(u)
  }
}

/**
 * Piecewise keyframe curve: keys are [time, value, easeIntoThisKey?]. Before the first key the
 * first value is held; after the last key the last value is held.
 */
export function keys (t: number, k: Array<[number, number, Ease?]>): number {
  if (k.length === 0) return 0
  if (t <= k[0][0]) return k[0][1]
  for (let i = 1; i < k.length; i++) {
    const [t1, v1, e] = k[i]
    if (t <= t1) {
      const [t0, v0] = k[i - 1]
      const u = t1 > t0 ? (t - t0) / (t1 - t0) : 1
      return v0 + (v1 - v0) * applyEase(u, e ?? 'smooth')
    }
  }
  return k[k.length - 1][1]
}

/** Damped oscillation starting at t0 (for impacts / recoils). */
export function damped (t: number, t0: number, freq: number, decay: number): number {
  if (t < t0) return 0
  const u = t - t0
  return Math.exp(-decay * u) * Math.sin(TAU * freq * u)
}

/**
 * Step cycle for one leg. phase in [0,1). During stance (phase < duty) the foot travels from
 * front (+1) to back (-1); during swing it returns forward while lifting.
 */
export function stepCycle (phase: number, duty: number): { s: number, lift: number } {
  const p = ((phase % 1) + 1) % 1
  if (p < duty) return { s: 1 - 2 * (p / duty), lift: 0 }
  const u = (p - duty) / (1 - duty)
  return { s: -1 + 2 * smoothstep(u), lift: Math.sin(Math.PI * u) }
}

/** Deterministic pseudo-random in [-1, 1] for variety without randomness between exports. */
export function hashNoise (x: number): number {
  const s = Math.sin(x * 127.1 + 311.7) * 43758.5453
  return (s - Math.floor(s)) * 2 - 1
}

/** Smooth periodic noise made from incommensurate sines (stays periodic over `period`). */
export function periodicNoise (t: number, period: number, seed = 0): number {
  return 0.6 * Math.sin(TAU * (t / period) + seed) + 0.3 * Math.sin(TAU * 2 * (t / period) + seed * 1.7) + 0.1 * Math.sin(TAU * 3 * (t / period) + seed * 2.3)
}
