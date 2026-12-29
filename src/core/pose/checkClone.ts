import { BufferAttribute, BufferGeometry, Mesh, Vector3 } from 'three'
import { MeshBVH } from 'three-mesh-bvh'
import { weldMeshes } from '../util/weld'
import { cloneSide, type Side } from './cloneSide'

/**
 * Checks a cloned model against the uncut one, whatever the creature is. A cut that misses the middle
 * shows in the result: a part on one side of it is doubled (two tails) or gone (no head), and a part that
 * crosses it twice hangs in the air. Nothing here knows about body parts: only surfaces are compared.
 */
export interface CloneCheck {
  /** How much more surface there is than before (share; below 0: less). A doubled or lost part. */
  grown: number
  /** Share of the clone that is far from any surface of the uncut model: new parts where there were none. */
  strange: number
  /** Share of the uncut model that is far from any surface of the clone: parts that are gone. */
  lost: number
  /** Share of the clone that was joined to the body before the cut and hangs in the air now. */
  floating: number
  /** How far the two surfaces are from each other on average (0: the same, 1: everywhere FAR or more), near the
   * cut above all. It tells a cut close to the middle from one exactly in it: two horns, or one with two tips.
   * (Arms held differently, far from the cut, say nothing about it.) */
  apart: number
}

/** Farther from the other surface than this (share of the size) is a different place, not another pose. */
const FAR = 0.06
/** A piece this far from the rest (share of the size) hangs in the air. */
const GAP = 0.008
const PROBES = 2500
/** How fast surface away from the cut stops to count for `apart` (share of the size). */
const NEAR_CUT = 0.08

interface Skin { positions: Float32Array, index: Uint32Array, area: Float32Array, total: number, bvh: MeshBVH, part: Int32Array, of: Int32Array, parts: number[] }

function skin (meshes: Mesh[]): Skin {
  const w = weldMeshes(meshes.map(m => ({ positions: m.geometry.getAttribute('position').array as ArrayLike<number>, index: m.geometry.index !== null ? m.geometry.index.array as ArrayLike<number> : null })))
  const positions = w.positions.slice(0, w.vertexCount * 3); const index = Uint32Array.from(w.triangles)
  const root = Uint32Array.from({ length: w.vertexCount }, (_, i) => i)
  const find = (i: number): number => { while (root[i] !== i) { root[i] = root[root[i]]; i = root[i] } return i }
  for (let t = 0; t < index.length; t += 3) for (const k of [1, 2]) root[find(index[t + k])] = find(index[t])
  /** The separate part each triangle and each point is in, and the surface of each part. */
  const area = new Float32Array(index.length / 3); const part = new Int32Array(index.length / 3); const of = new Int32Array(w.vertexCount)
  const ids = new Map<number, number>(); const parts: number[] = []
  const a = new Vector3(); const b = new Vector3(); const c = new Vector3(); let total = 0
  for (let t = 0; t < index.length; t += 3) {
    a.fromArray(positions, index[t] * 3); b.fromArray(positions, index[t + 1] * 3).sub(a); c.fromArray(positions, index[t + 2] * 3).sub(a)
    const s = b.cross(c).length() / 2
    const r = find(index[t])
    let id = ids.get(r); if (id === undefined) { id = parts.length; ids.set(r, id); parts.push(0) }
    area[t / 3] = s; part[t / 3] = id; for (let k = 0; k < 3; k++) of[index[t + k]] = id; parts[id] += s; total += s
  }
  return { positions, index, area, total: total || 1, bvh: tree(positions, index), part, of, parts }
}

function tree (positions: Float32Array, index: Uint32Array): MeshBVH {
  const g = new BufferGeometry()
  g.setAttribute('position', new BufferAttribute(positions, 3)); g.setIndex(new BufferAttribute(index.slice(), 1))
  return new MeshBVH(g)
}

/** Points spread evenly over a surface, with the triangle each is on. */
function probes (s: Skin, count: number, visit: (p: Vector3, triangle: number) => void): void {
  const step = s.total / count; let next = step / 2; let sum = 0
  const p = new Vector3(); const q = new Vector3()
  for (let t = 0; t < s.area.length; t++) {
    sum += s.area[t]
    if (next >= sum) continue
    p.set(0, 0, 0)
    for (let k = 0; k < 3; k++) p.add(q.fromArray(s.positions, s.index[t * 3 + k] * 3))
    p.divideScalar(3)
    while (next < sum) { visit(p, t); next += step }
  }
}

export function checkClone (uncut: Mesh[], cloned: Mesh[]): CloneCheck {
  const from = skin(uncut); const to = skin(cloned)
  const box = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity]
  for (let i = 0; i < from.positions.length; i++) { const k = i % 3; box[k] = Math.min(box[k], from.positions[i]); box[k + 3] = Math.max(box[k + 3], from.positions[i]) }
  const size = Math.hypot(box[3] - box[0], box[4] - box[1], box[5] - box[2]) || 1
  const hit = { point: new Vector3(), distance: 0, faceIndex: 0 }
  let apart = 0
  const away = (a: Skin, b: Skin): number => {
    let n = 0; let sum = 0; let all = 1e-9
    probes(a, PROBES, p => {
      const w = Math.exp(-Math.abs(p.x) / (NEAR_CUT * size)); all += w
      if (b.bvh.closestPointToPoint(p, hit, 0, FAR * size) === null) { n++; sum += w } else sum += w * hit.distance / (FAR * size)
    })
    apart += sum / all / 2
    return n / PROBES
  }
  // Pieces that belonged to one larger part before: where its largest piece is not near, they hang in the air.
  const origin = to.parts.map(() => new Map<number, number>())
  probes(to, PROBES * 2, (p, t) => {
    if (p.x === 0) return
    const near = (x: number): { d: number, part: number } | null => {
      p.x = x
      return from.bvh.closestPointToPoint(p, hit, 0, FAR * size) === null ? null : { d: hit.distance, part: from.of[from.bvh.geometry.index!.getX(hit.faceIndex * 3)] }
    }
    const x = p.x; const here = near(x); const there = near(-x); p.x = x
    const best = here === null ? there : there === null || here.d <= there.d ? here : there
    if (best !== null) { const m = origin[to.part[t]]; m.set(best.part, (m.get(best.part) ?? 0) + 1) }
  })
  const main = to.parts.reduce((m, s, i) => s > to.parts[m] ? i : m, 0)
  const fromOf = origin.map(m => [...m].sort((a, b) => b[1] - a[1])[0]?.[0])
  let floating = 0
  if (to.parts.length > 1) {
    const rest = tree(to.positions, Uint32Array.from([...to.index].filter((_, i) => to.part[Math.floor(i / 3)] === main)))
    const nearest = to.parts.map(() => Infinity)
    const p = new Vector3()
    for (let i = 0; i < to.index.length; i++) {
      const k = to.part[Math.floor(i / 3)]
      if (k === main || to.parts[k] < 0.003 * to.total || nearest[k] < GAP * size) continue
      rest.closestPointToPoint(p.fromArray(to.positions, to.index[i] * 3), hit); nearest[k] = Math.min(nearest[k], hit.distance)
    }
    to.parts.forEach((s, k) => { if (k !== main && s >= 0.003 * to.total && fromOf[k] === fromOf[main] && nearest[k] >= GAP * size) floating += s / to.total })
  }
  const strange = away(to, from); const lost = away(from, to)
  return { grown: to.total / from.total - 1, strange, lost, floating, apart }
}

export interface Judged { flaws: number, cost: number, apart: number }

/** How far a clone is from the uncut model: 0 is flawless. `flaws`: lost, doubled and hanging parts; `cost`: finer, to choose between clones. */
export function judgeClone (uncut: Mesh[], cloned: Mesh[]): Judged {
  const c = checkClone(uncut, cloned)
  const flaws = Math.abs(c.grown) + c.strange + c.lost + 2 * c.floating
  return { flaws, cost: flaws + 2 * c.apart, apart: c.apart }
}

/** How well a model would clone from one side. */
export function judgeSide (meshes: Mesh[], side: Side): Judged {
  const cloned = cloneSide(meshes, side)
  return cloned.length === 0 ? { flaws: Infinity, cost: Infinity, apart: Infinity } : judgeClone(meshes, cloned)
}
