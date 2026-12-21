import type { Vec3 } from '../types'
import type { SkinData } from '../rig/creature'

export type BrushMode = 'add' | 'remove' | 'smooth'

export interface BrushStroke {
  center: Vec3
  radius: number
  bone: number
  mode: BrushMode
  /** 0..1 per application. */
  strength: number
}

function falloff (d: number, r: number): number {
  const x = 1 - d / r
  return x <= 0 ? 0 : x * x * (3 - 2 * x)
}

function getInfluences (skin: SkinData, v: number): Map<number, number> {
  const m = new Map<number, number>()
  for (let s = 0; s < 4; s++) {
    const w = skin.weights[v * 4 + s]
    if (w > 0) m.set(skin.indices[v * 4 + s], (m.get(skin.indices[v * 4 + s]) ?? 0) + w)
  }
  return m
}

/** Writes influences back: keeps the 4 strongest, drops tiny ones, normalizes to 1. */
export function setInfluences (skin: SkinData, v: number, m: Map<number, number>): void {
  const sorted = [...m.entries()].filter(([, w]) => w > 1e-4).sort((a, b) => b[1] - a[1]).slice(0, 4)
  let sum = sorted.reduce((s, [, w]) => s + w, 0)
  if (sum <= 0) { sorted.length = 0; sorted.push([skin.indices[v * 4], 1]); sum = 1 }
  for (let s = 0; s < 4; s++) {
    if (s < sorted.length) { skin.indices[v * 4 + s] = sorted[s][0]; skin.weights[v * 4 + s] = sorted[s][1] / sum } else { skin.indices[v * 4 + s] = 0; skin.weights[v * 4 + s] = 0 }
  }
}

/**
 * Manual weight correction brush (works in rest pose, creature space).
 *  add:    pulls the vertices toward 100% influence of `bone`
 *  remove: pushes `bone`'s influence toward 0 (the rest is redistributed to the other bones)
 *  smooth: blends weights toward the average inside the brush
 * Returns the indices of modified vertices.
 */
export function applyBrush (positions: ArrayLike<number>, skin: SkinData, stroke: BrushStroke): number[] {
  const n = positions.length / 3
  const [cx, cy, cz] = stroke.center
  const r = stroke.radius
  const touched: Array<[number, number]> = []
  for (let v = 0; v < n; v++) {
    const dx = positions[v * 3] - cx; const dy = positions[v * 3 + 1] - cy; const dz = positions[v * 3 + 2] - cz
    const d = Math.sqrt(dx * dx + dy * dy + dz * dz)
    if (d < r) touched.push([v, falloff(d, r)])
  }
  if (touched.length === 0) return []

  if (stroke.mode === 'smooth') {
    const avg = new Map<number, number>()
    let total = 0
    for (const [v, f] of touched) {
      for (const [b, w] of getInfluences(skin, v)) avg.set(b, (avg.get(b) ?? 0) + w * f)
      total += f
    }
    for (const [b, w] of avg) avg.set(b, w / total)
    for (const [v, f] of touched) {
      const t = Math.min(1, stroke.strength * f)
      const cur = getInfluences(skin, v)
      const out = new Map<number, number>()
      for (const b of new Set([...cur.keys(), ...avg.keys()])) out.set(b, (cur.get(b) ?? 0) * (1 - t) + (avg.get(b) ?? 0) * t)
      setInfluences(skin, v, out)
    }
    return touched.map(([v]) => v)
  }

  for (const [v, f] of touched) {
    const t = Math.min(1, stroke.strength * f)
    const cur = getInfluences(skin, v)
    const w = cur.get(stroke.bone) ?? 0
    const target = stroke.mode === 'add' ? w + (1 - w) * t : w * (1 - t)
    const others = 1 - w
    const newOthers = 1 - target
    const out = new Map<number, number>()
    for (const [b, bw] of cur) {
      if (b === stroke.bone) continue
      out.set(b, others > 1e-6 ? bw * (newOthers / others) : 0)
    }
    if (target > 0) out.set(stroke.bone, target)
    // Removing the only influence: hand the vertex to the strongest remaining bone (or keep it).
    if (out.size === 0 || [...out.values()].every(x => x <= 1e-6)) out.set(stroke.bone, 1)
    setInfluences(skin, v, out)
  }
  return touched.map(([v]) => v)
}
