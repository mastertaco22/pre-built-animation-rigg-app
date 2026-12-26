import { describe, it, expect } from 'vitest'
import { computeSkin, type SkinRequest } from '../../src/core/skin/autoSkin'
import { proxySkin, PROXY_ABOVE } from '../../src/core/skin/proxySkin'

/** A finely divided bar along x (more vertices than PROXY_ABOVE) with two bones end to end. */
function bar (): SkinRequest {
  const nx = 400; const nr = 64
  const pos: number[] = []; const idx: number[] = []
  for (let i = 0; i <= nx; i++) {
    for (let j = 0; j < nr; j++) {
      const a = (j / nr) * Math.PI * 2
      pos.push(i / nx * 2 - 1, Math.cos(a) * 0.1, Math.sin(a) * 0.1)
    }
  }
  for (let i = 0; i < nx; i++) {
    for (let j = 0; j < nr; j++) {
      const a = i * nr + j; const b = i * nr + (j + 1) % nr; const c = a + nr; const d = b + nr
      idx.push(a, c, b, b, c, d)
    }
  }
  return {
    meshes: [{ positions: new Float32Array(pos), index: new Uint32Array(idx) }],
    bones: [{ head: [-1, 0, 0], tail: [0, 0, 0], deform: true }, { head: [0, 0, 0], tail: [1, 0, 0], deform: true }],
    useVisibility: false
  }
}

describe('quick skinning through a simplified copy', () => {
  it('gives each end to its bone, blends in the middle, and changes smoothly', async () => {
    const req = bar()
    const n = req.meshes[0].positions.length / 3
    expect(n).toBeGreaterThan(PROXY_ABOVE)
    let skinnedVertices = 0
    const res = await proxySkin(req, async r => { skinnedVertices = r.meshes[0].positions.length / 3; return computeSkin(r) })
    expect(skinnedVertices).toBeLessThan(n / 2)
    const { indices, weights } = res.perMesh[0]
    const w1 = (v: number): number => { let s = 0; for (let k = 0; k < 4; k++) if (indices[v * 4 + k] === 1) s += weights[v * 4 + k]; return s }
    const x = (v: number): number => req.meshes[0].positions[v * 3]
    let maxStep = 0
    for (let v = 0; v < n; v++) {
      if (x(v) < -0.6) expect(w1(v)).toBeLessThan(0.1)
      if (x(v) > 0.6) expect(w1(v)).toBeGreaterThan(0.9)
      if (v + 64 < n) maxStep = Math.max(maxStep, Math.abs(w1(v + 64) - w1(v)))
    }
    // Neighbouring rings (0.005 apart) never jump: the weights are blended, not copied per cell.
    expect(maxStep).toBeLessThan(0.05)
  }, 120000)
})
