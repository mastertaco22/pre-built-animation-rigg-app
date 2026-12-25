import type { Mesh } from 'three'
import type { BodyTypeId } from '../rig/types'
import type { ModelTransform } from '../types'
import { bakeTransform, centeringOffset } from '../import/prepareModel'
import { weldMeshes } from '../util/weld'
import { sampleSurface, sliceBlobs, endStats, mirrorError, type Blob2D, type SurfaceSample } from './shape'

/**
 * Automatic character detection: which kind of creature a model is, and which way it faces.
 *
 * It looks at the model the way a person would describe it:
 *  - how many legs reach the ground (cut the model in thin horizontal slices near the floor and
 *    count separate columns; a column that crosses the body's center line is a belly or a tail
 *    lying on the ground, not a leg);
 *  - its proportions (wide wings, long thin body, round lump);
 *  - which end is the head (toes point forward, heads are higher than tails, an insect's
 *    abdomen is bigger than its head, a fish is wider at the head than at the tail).
 *
 * These are rules of thumb, not machine learning: unusual models can be misread, so the app
 * always shows what it detected and lets the user change it.
 */

export interface Detection {
  bodyType: BodyTypeId
  /** Extra yaw (degrees, 0/90/180/270) that turns the model to face +Z. */
  forwardYaw: number
  /** 'high' when the evidence was clear, 'medium' for a best guess. */
  confidence: 'high' | 'medium'
  /** Plain-language reasons, shown in the app. */
  reasons: string[]
  legs: number
}

interface Counts {
  /** Lateral (leg) columns per slice, fine grid. */
  fine: number[]
  /** Lateral columns per slice, coarse grid (less sensitive to noise). */
  coarse: number[]
  /** Columns crossing the center line, fine grid. */
  central: number[]
  /** Leg columns of the slice the leg count was taken from. */
  legBlobs: Blob2D[]
}

const SLICES = [0.04, 0.08, 0.12, 0.16, 0.2, 0.25, 0.3]

export function countColumns (s: SurfaceSample): Counts {
  const h = s.max[1] - s.min[1]
  const w = s.max[0] - s.min[0]
  const l = s.max[2] - s.min[2]
  const cx = (s.min[0] + s.max[0]) / 2
  const out: Counts = { fine: [], coarse: [], central: [], legBlobs: [] }
  const perFine: Blob2D[][] = []
  for (const cellF of [0.012, 0.022]) {
    for (const f of SLICES) {
      const y = s.min[1] + h * f
      const blobs = sliceBlobs(s, y - h * 0.012, y + h * 0.012, Math.max(w, l) * cellF)
      const total = blobs.reduce((a, b) => a + b.size, 0)
      const real = blobs.filter(b => b.size >= Math.max(6, total * 0.015))
      const margin = w * 0.01
      const side = real.filter(b => b.minX > cx + margin || b.maxX < cx - margin)
      // Legs of one creature are about the same thickness. Much smaller pieces at the same
      // height are details such as curled-up shoe tips, claws or a dangling strap.
      const biggest = side.reduce((a, b) => Math.max(a, b.size), 0)
      const lateral = side.filter(b => b.size >= biggest * 0.3)
      if (cellF === 0.012) { out.fine.push(lateral.length); out.central.push(real.length - side.length); perFine.push(lateral) } else out.coarse.push(lateral.length)
    }
  }
  const legs = modeCount(out.fine.slice(1, 6))
  const at = out.fine.slice(1, 6).indexOf(legs)
  out.legBlobs = at >= 0 ? perFine[at + 1] : []
  return out
}

/** Most common value (ties go to the larger value: legs merge into the body higher up). */
function modeCount (xs: number[]): number {
  const freq = new Map<number, number>()
  xs.forEach(x => freq.set(x, (freq.get(x) ?? 0) + 1))
  let best = 0; let n = -1
  for (const [x, c] of freq) if (c > n || (c === n && x > best)) { best = x; n = c }
  return best
}

function spread (xs: number[]): number {
  if (xs.length < 2) return 0
  const m = xs.reduce((a, b) => a + b, 0) / xs.length
  return Math.sqrt(xs.reduce((a, b) => a + (b - m) * (b - m), 0) / xs.length)
}

interface Classified { bodyType: BodyTypeId, legs: number, confidence: 'high' | 'medium', reasons: string[] }

function classify (s: SurfaceSample): Classified {
  const h = s.max[1] - s.min[1]
  const w = s.max[0] - s.min[0]
  const l = s.max[2] - s.min[2]
  const c = countColumns(s)
  const legs = modeCount(c.fine.slice(1, 6))
  const steady = c.fine.slice(1, 6).filter(x => x === legs).length >= 3
  const maxLegs = Math.max(...c.fine)
  const coarseMax = Math.max(...c.coarse)
  const reasons: string[] = []
  const conf = (ok: boolean): 'high' | 'medium' => (ok && steady ? 'high' : 'medium')
  const long = Math.max(l, w) / h

  if (coarseMax === 0 || legs <= 1) {
    // No legs: a snake, a fish or a blob.
    if (long > 6 || h < 0.15 * Math.max(l, w)) {
      reasons.push('no legs', 'long, thin body')
      return { bodyType: 'serpent', legs: 0, confidence: conf(long > 8), reasons }
    }
    if (l / h < 1.7 && w / h < 1.7) {
      reasons.push('no legs', 'round, compact shape')
      return { bodyType: 'blob', legs: 0, confidence: conf(true), reasons }
    }
    reasons.push('no legs', 'streamlined body longer than it is tall')
    return { bodyType: 'fish', legs: 0, confidence: 'medium', reasons }
  }
  if (maxLegs >= 7) {
    reasons.push(`${maxLegs} legs`)
    return { bodyType: 'spider', legs: 8, confidence: conf(maxLegs === 8), reasons }
  }
  if (legs >= 5) {
    reasons.push(`${legs} legs`)
    return { bodyType: legs >= 7 ? 'spider' : 'insect', legs, confidence: conf(legs === 6), reasons }
  }
  if (legs === 4 || legs === 3) {
    reasons.push(`${legs === 3 ? 'about 4' : '4'} legs`)
    if (w > l || w / h > 2) {
      reasons.push('wide wings')
      return { bodyType: 'dragon', legs: 4, confidence: conf(w / h > 2.5), reasons }
    }
    return { bodyType: 'quadruped', legs: 4, confidence: conf(legs === 4), reasons }
  }
  // Two legs: a person, a creature with a tail, or a bird.
  reasons.push('2 legs')
  if (w / h > 1.8) {
    reasons.push('wide wings')
    return { bodyType: 'bird', legs: 2, confidence: conf(w / h > 2.5), reasons }
  }
  if (l / h > 0.9) {
    reasons.push('long body or tail behind the legs')
    return { bodyType: 'biped', legs: 2, confidence: conf(l / h > 1.2), reasons }
  }
  reasons.push('upright body')
  return { bodyType: 'humanoid', legs: 2, confidence: conf(l / h < 0.6), reasons }
}

/** True when the body's long axis runs along X instead of Z (the model is turned sideways). */
function sideways (s: SurfaceSample, body: BodyTypeId, legBlobs: Blob2D[]): boolean {
  const w = s.max[0] - s.min[0]
  const l = s.max[2] - s.min[2]
  if (body === 'blob') return false
  if (body === 'humanoid' || body === 'biped' || body === 'bird') {
    // Feet stand side by side across the body.
    if (legBlobs.length === 2) return Math.abs(legBlobs[0].cz - legBlobs[1].cz) > Math.abs(legBlobs[0].cx - legBlobs[1].cx)
    return false
  }
  if (body === 'serpent') return w > l * 1.15
  // Animals are mirror images left to right, not front to back.
  const lr = mirrorError(s, 0)
  const fb = mirrorError(s, 2)
  if (fb < lr * 0.8) return true
  if (lr < fb * 0.8) return false
  if ((body === 'quadruped' || body === 'dragon') && legBlobs.length >= 4) {
    // Four legs: front and rear pairs are further apart than left and right.
    return spread(legBlobs.map(b => b.cx)) > spread(legBlobs.map(b => b.cz)) * 1.15
  }
  return w > l * 1.15
}

/**
 * True when the creature faces -Z (its head is at the back). Each kind of creature has its own
 * tell-tale sign of where the front is.
 */
function backwards (s: SurfaceSample, body: BodyTypeId): boolean | null {
  const front = endStats(s, 1, 0.15)
  const back = endStats(s, -1, 0.15)
  switch (body) {
    case 'humanoid':
    case 'biped':
    case 'bird': {
      // Toes stick out in front of the ankles.
      const h = s.max[1] - s.min[1]
      let gz = 0; let gn = 0; let az = 0; let an = 0
      for (let i = 0; i < s.count; i++) {
        const y = s.p[i * 3 + 1] - s.min[1]
        if (y < h * 0.025) { gz += s.p[i * 3 + 2]; gn++ } else if (y > h * 0.06 && y < h * 0.1) { az += s.p[i * 3 + 2]; an++ }
      }
      if (gn < 10 || an < 10) return null
      const toes = gz / gn - az / an
      if (body !== 'humanoid') {
        // A tail (or tail feathers) sticks out behind.
        const tail = (back.n > front.n * 1.4 && back.maxY < front.maxY) ? -1 : (front.n > back.n * 1.4 && front.maxY < back.maxY) ? 1 : 0
        if (tail !== 0) return tail > 0
      }
      return toes < 0
    }
    case 'quadruped':
    case 'dragon':
      // The head is held higher than the tail.
      if (Math.abs(front.maxY - back.maxY) < 0.03 * (s.max[1] - s.min[1])) return null
      return back.maxY > front.maxY
    case 'serpent':
    case 'fish':
      // Heads are wider than tails.
      return back.width > front.width
    case 'insect':
    case 'spider':
      // The abdomen (back) is bigger than the head.
      return front.n > back.n
    default:
      return false
  }
}

export interface DetectOptions {
  /** Surface sample size: more is steadier but slower. */
  samples?: number
  /** false: keep the given facing and only detect the body type (default true). */
  orient?: boolean
}

function sampleFor (meshes: Mesh[], t: ModelTransform, n: number): SurfaceSample {
  const t2: ModelTransform = { ...t }
  t2.offset = centeringOffset(meshes, t2)
  const baked = bakeTransform(meshes, t2)
  const welded = weldMeshes(baked.map(m => ({
    positions: m.geometry.getAttribute('position').array as ArrayLike<number>,
    index: m.geometry.index !== null ? (m.geometry.index.array as ArrayLike<number>) : null
  })))
  baked.forEach(m => m.geometry.dispose())
  return sampleSurface(welded.positions, welded.triangles, n)
}

/**
 * Detects the creature type and the yaw that makes it face +Z. `transform` is the model's
 * current orientation (its rotation must already make the model stand upright, +Y up).
 */
export function detectCharacter (meshes: Mesh[], transform: ModelTransform, opts: DetectOptions = {}): Detection {
  const n = opts.samples ?? 40000
  let yaw = transform.forwardYaw
  let s = sampleFor(meshes, { ...transform, forwardYaw: yaw }, n)
  let cls = classify(s)
  const reasons: string[] = []

  const orient = opts.orient !== false
  if (orient && sideways(s, cls.bodyType, countColumns(s).legBlobs)) {
    yaw = (yaw + 90) % 360
    s = sampleFor(meshes, { ...transform, forwardYaw: yaw }, n)
    cls = classify(s)
    reasons.push('turned a quarter turn so the body runs front to back')
  }
  const back = orient ? backwards(s, cls.bodyType) : false
  if (back === true) {
    yaw = (yaw + 180) % 360
    s = sampleFor(meshes, { ...transform, forwardYaw: yaw }, n)
    cls = classify(s)
    reasons.push('turned around to face forward')
  }
  return {
    bodyType: cls.bodyType,
    forwardYaw: yaw,
    confidence: back === null && cls.bodyType !== 'blob' ? 'medium' : cls.confidence,
    reasons: [...cls.reasons, ...reasons],
    legs: cls.legs
  }
}
