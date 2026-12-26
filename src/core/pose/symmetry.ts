/** Tolerance (share of the model's size) for judging a pose by mirror symmetry: coarse enough
 * that a pose counts (a leg forward), not small detail or a slightly uneven surface. */
export const COARSE = 0.03

/** A model at least this mirror-symmetric (at COARSE) counts as symmetric. */
export const SYMMETRIC = 0.97

/**
 * Share of the surface (0..1) that lands on the surface again when mirrored left to right
 * (about the vertical plane x = const that fits best): 1 for a model that is already symmetric.
 * `positions` are creature-space vertex positions (x, y, z, ...).
 */
export function mirrorSymmetry (positions: ArrayLike<number>, tolerance = 0.012): number {
  const n = Math.floor(positions.length / 3)
  if (n === 0) return 1
  let minX = Infinity; let maxX = -Infinity; let minY = Infinity; let maxY = -Infinity; let minZ = Infinity; let maxZ = -Infinity
  for (let i = 0; i < n; i++) {
    const x = positions[i * 3]; const y = positions[i * 3 + 1]; const z = positions[i * 3 + 2]
    minX = Math.min(minX, x); maxX = Math.max(maxX, x); minY = Math.min(minY, y); maxY = Math.max(maxY, y); minZ = Math.min(minZ, z); maxZ = Math.max(maxZ, z)
  }
  const size = Math.hypot(maxX - minX, maxY - minY, maxZ - minZ)
  const tol = size * tolerance
  const cell = tol
  const grid = new Map<string, number[]>()
  const key = (x: number, y: number, z: number): string => `${Math.floor(x / cell)},${Math.floor(y / cell)},${Math.floor(z / cell)}`
  for (let i = 0; i < n; i++) {
    const k = key(positions[i * 3], positions[i * 3 + 1], positions[i * 3 + 2])
    const list = grid.get(k)
    if (list === undefined) grid.set(k, [i]); else list.push(i)
  }
  const near = (x: number, y: number, z: number): boolean => {
    const cx = Math.floor(x / cell); const cy = Math.floor(y / cell); const cz = Math.floor(z / cell)
    for (let a = -1; a <= 1; a++) {
      for (let b = -1; b <= 1; b++) {
        for (let c = -1; c <= 1; c++) {
          const list = grid.get(`${cx + a},${cy + b},${cz + c}`)
          if (list === undefined) continue
          for (const j of list) if (Math.hypot(positions[j * 3] - x, positions[j * 3 + 1] - y, positions[j * 3 + 2] - z) < tol) return true
        }
      }
    }
    return false
  }
  const step = Math.max(1, Math.floor(n / 1500))
  let best = 0
  // The mirror plane is searched widely: one arm stretched out moves the box's middle far off
  // the body's middle.
  for (let off = -0.3; off <= 0.3001; off += 0.01) {
    const mid = (minX + maxX) / 2 + off * (maxX - minX)
    let hit = 0; let total = 0
    for (let i = 0; i < n; i += step) {
      total++
      if (near(2 * mid - positions[i * 3], positions[i * 3 + 1], positions[i * 3 + 2])) hit++
    }
    best = Math.max(best, hit / Math.max(1, total))
  }
  return best
}
