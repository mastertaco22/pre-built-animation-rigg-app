import { describe, it, expect } from 'vitest'
import { loadSample } from './helpers'
import { IDENTITY_TRANSFORM } from '../../src/core/types'
import { curveSkeleton, pathToRoot, type CurveSkeleton, type SkelNode } from '../../src/core/rig/curveSkeleton'
import { countLegs, readHumanoid, readQuadruped } from '../../src/core/rig/anatomy'
import { boundsOf } from '../../src/core/rig/suggest'
import { bakeTransform, centeringOffset } from '../../src/core/import/prepareModel'
import { weldMeshes } from '../../src/core/util/weld'
import { detectCharacter } from '../../src/core/detect/detect'
import type { MarkerPositions } from '../../src/core/rig/types'

/** A closed box mesh (12 triangles) from min to max. */
function box (min: number[], max: number[], pos: number[], tri: number[]): void {
  const o = pos.length / 3
  for (let i = 0; i < 8; i++) pos.push(i & 1 ? max[0] : min[0], i & 2 ? max[1] : min[1], i & 4 ? max[2] : min[2])
  const f = [[0, 2, 3, 1], [4, 5, 7, 6], [0, 1, 5, 4], [2, 6, 7, 3], [0, 4, 6, 2], [1, 3, 7, 5]]
  for (const [a, b, c, d] of f) tri.push(o + a, o + b, o + c, o + a, o + c, o + d)
}

async function welded (name: string): Promise<{ positions: Float32Array, triangles: Uint32Array }> {
  const m = await loadSample(`${name}.glb`)
  const t = { ...IDENTITY_TRANSFORM, offset: centeringOffset(m.meshes, IDENTITY_TRANSFORM) }
  return weldMeshes(bakeTransform(m.meshes, t).map(b => ({
    positions: b.geometry.getAttribute('position').array as ArrayLike<number>,
    index: b.geometry.index !== null ? (b.geometry.index.array as ArrayLike<number>) : null
  })))
}

describe('curve skeleton', () => {
  it('traces a plus-shaped slab as four arms meeting in the middle', () => {
    const pos: number[] = []; const tri: number[] = []
    box([-1, -0.1, -0.1], [1, 0.1, 0.1], pos, tri)
    box([-0.1, -0.1, -1], [0.1, 0.1, 1], pos, tri)
    box([-0.3, -0.3, -0.3], [0.3, 0.3, 0.3], pos, tri)
    const s = curveSkeleton(new Float32Array(pos), new Uint32Array(tri))
    // One tip near each end of the plus.
    const ends = [[1, 0], [-1, 0], [0, 1], [0, -1]]
    for (const [x, z] of ends) {
      expect(s.tips.some(t => Math.hypot(s.nodes[t].p[0] - x, s.nodes[t].p[2] - z) < 0.25), `tip near ${x},${z}`).toBe(true)
    }
    expect(s.tips.length).toBeLessThanOrEqual(6)
    // Every node is inside the slab and the tree is connected to the root.
    for (const n of s.nodes) expect(Math.abs(n.p[1])).toBeLessThan(0.31)
    for (const t of s.tips) expect(pathToRoot(s, t)[pathToRoot(s, t).length - 1]).toBe(0)
  })
})

describe('reading the body from the skeleton', () => {
  it.each([['dog', 4], ['fox', 4], ['horse', 4], ['human', 2], ['kaiju', 2], ['slime', 0]] as const)('%s stands on %i legs', async (name, legs) => {
    const w = await welded(name)
    const n = countLegs(curveSkeleton(w.positions, w.triangles), w.positions, boundsOf(w.positions)).legs
    expect(n).toBe(legs)
  }, 30000)

  it('puts the human\'s hips, chest, neck and head in order, and the arms out to the hands', async () => {
    const w = await welded('human')
    const b = boundsOf(w.positions)
    const out: MarkerPositions = {}
    const placed = readHumanoid(curveSkeleton(w.positions, w.triangles), w.positions, b, out)
    expect(placed).not.toBeNull()
    const h = b.max[1] - b.min[1]
    // Hips about halfway up (where the legs meet), not down at the knees or up in the chest.
    expect(out.pelvis[1]).toBeGreaterThan(b.min[1] + h * 0.4)
    expect(out.pelvis[1]).toBeLessThan(b.min[1] + h * 0.6)
    expect(out.chest[1]).toBeGreaterThan(out.pelvis[1])
    expect(out.neck[1]).toBeGreaterThan(out.chest[1])
    expect(out.head[1]).toBeGreaterThan(out.neck[1])
    // T-pose: wrists far out to each side, at shoulder height.
    expect(out.l_wrist[0]).toBeGreaterThan(b.max[0] * 0.6)
    expect(out.r_wrist[0]).toBeLessThan(b.min[0] * 0.6)
    expect(Math.abs(out.l_wrist[1] - out.l_shoulder[1])).toBeLessThan(h * 0.08)
    for (const id of ['l_shoulder', 'l_elbow', 'l_wrist', 'l_hip', 'l_knee', 'r_ankle']) expect(placed!.has(id)).toBe(true)
  }, 30000)

  it('finds the fox\'s four legs, head in front and tail behind', async () => {
    const w = await welded('fox')
    const b = boundsOf(w.positions)
    const out: MarkerPositions = {}
    const placed = readQuadruped(curveSkeleton(w.positions, w.triangles), w.positions, b, out)
    expect(placed).not.toBeNull()
    expect(out.snout[2]).toBeGreaterThan(out.fl_shoulder[2])
    expect(out.tail_tip[2]).toBeLessThan(out.rl_hip[2])
    expect(out.fl_foot[0]).toBeGreaterThan(out.fr_foot[0])
    expect(out.fl_foot[2]).toBeGreaterThan(out.rl_foot[2])
  }, 30000)
})

describe('facing from the photo', () => {
  it('never leaves the creature facing away from the camera of the photo it was made from', async () => {
    const m = await loadSample('fox.glb')
    // The fox faces +Z. Told the photo was taken from behind (-Z), detection must turn it to
    // face that camera, whatever its shape says.
    const d = detectCharacter(m.meshes, IDENTITY_TRANSFORM, { camera: [0, 0, -1] })
    expect(d.forwardYaw).toBe(180)
    expect(d.reasons.join(' ')).toMatch(/camera/)
    // From the front, nothing changes.
    expect(detectCharacter(m.meshes, IDENTITY_TRANSFORM, { camera: [0, 0, 1] }).forwardYaw).toBe(0)
    // A side-on photo cannot tell front from back, so it leaves the shape's answer alone.
    expect(detectCharacter(m.meshes, IDENTITY_TRANSFORM, { camera: [1, 0, 0] }).forwardYaw).toBe(0)
  }, 60000)
})

describe('broad feet', () => {
  /** Legs from the body (0.9 up) to the ground, each traced as `toes` lines that only meet in the body. */
  const standing = (legs: Array<[number, number]>, toes: number, splay: number): CurveSkeleton => {
    const nodes: SkelNode[] = [{ p: [0, 0.9, 0], r: 0.3, parent: -1, children: [] }]; const tips: number[] = []
    for (const [x, z] of legs) {
      for (let t = 0; t < toes; t++) {
        let parent = 0
        for (let i = 1; i <= 9; i++) {
          const y = 0.9 - i * 0.1
          nodes[parent].children.push(nodes.length)
          nodes.push({ p: [x + (y < 0.05 ? (t - (toes - 1) / 2) * splay : 0), y, z], r: 0.08, parent, children: [] })
          parent = nodes.length - 1
        }
        tips.push(parent)
      }
    }
    return { nodes, tips, cell: 0.02 }
  }
  const count = (s: CurveSkeleton): number =>
    countLegs(s, Float32Array.from(s.nodes.flatMap(n => n.p)), { min: [-0.6, 0, -0.5], max: [0.6, 1, 0.5] }).legs

  it('counts two splayed toes of one leg as one foot', () => {
    expect(count(standing([[-0.4, 0], [0.4, 0]], 2, 0.24))).toBe(2)
    expect(count(standing([[-0.4, 0.4], [0.4, 0.4], [-0.4, -0.4], [0.4, -0.4]], 2, 0.24))).toBe(4)
  })
  it('keeps legs apart that stand as close as such toes', () => {
    expect(count(standing([[-0.4, 0], [0.4, 0], [-0.4, 0.24], [0.4, 0.24]], 1, 0))).toBe(4)
  })
})
