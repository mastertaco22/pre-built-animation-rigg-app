/**
 * Shape measurements used to recognise what kind of character a model is and which way it
 * faces. Everything works on an evenly spread sample of points on the surface (area-weighted),
 * so dense and sparse parts of a mesh count the same.
 *
 * Creature space: +Y up, ground at the lowest point.
 */

export interface SurfaceSample {
  /** xyz triplets. */
  p: Float32Array
  count: number
  min: [number, number, number]
  max: [number, number, number]
}

/** Small deterministic random generator, so detection gives the same answer every time. */
function rng (seed: number): () => number {
  let s = seed >>> 0
  return () => {
    s = (s + 0x6D2B79F5) >>> 0
    let t = s
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/** Area-weighted random points on a triangle mesh. */
export function sampleSurface (positions: ArrayLike<number>, triangles: ArrayLike<number>, n = 16000): SurfaceSample {
  const triCount = Math.floor(triangles.length / 3)
  const cum = new Float64Array(triCount)
  let total = 0
  for (let t = 0; t < triCount; t++) {
    const a = triangles[t * 3] * 3; const b = triangles[t * 3 + 1] * 3; const c = triangles[t * 3 + 2] * 3
    const ux = positions[b] - positions[a]; const uy = positions[b + 1] - positions[a + 1]; const uz = positions[b + 2] - positions[a + 2]
    const vx = positions[c] - positions[a]; const vy = positions[c + 1] - positions[a + 1]; const vz = positions[c + 2] - positions[a + 2]
    const cx = uy * vz - uz * vy; const cy = uz * vx - ux * vz; const cz = ux * vy - uy * vx
    total += Math.sqrt(cx * cx + cy * cy + cz * cz) / 2
    cum[t] = total
  }
  const p = new Float32Array(n * 3)
  const min: [number, number, number] = [Infinity, Infinity, Infinity]
  const max: [number, number, number] = [-Infinity, -Infinity, -Infinity]
  const rand = rng(12345)
  for (let i = 0; i < n; i++) {
    const r = rand() * total
    let lo = 0; let hi = triCount - 1
    while (lo < hi) { const mid = (lo + hi) >> 1; if (cum[mid] < r) lo = mid + 1; else hi = mid }
    const a = triangles[lo * 3] * 3; const b = triangles[lo * 3 + 1] * 3; const c = triangles[lo * 3 + 2] * 3
    let u = rand(); let v = rand()
    if (u + v > 1) { u = 1 - u; v = 1 - v }
    for (let k = 0; k < 3; k++) {
      const x = positions[a + k] + u * (positions[b + k] - positions[a + k]) + v * (positions[c + k] - positions[a + k])
      p[i * 3 + k] = x
      if (x < min[k]) min[k] = x
      if (x > max[k]) max[k] = x
    }
  }
  return { p, count: n, min, max }
}

export interface Blob2D {
  /** Number of sample points in the component. */
  size: number
  cx: number
  cz: number
  minX: number
  maxX: number
  minZ: number
  maxZ: number
}

/**
 * Connected groups of points (in the XZ plane) inside a horizontal slab y0..y1, found on a
 * grid. At knee height every leg is its own group, so the number of groups counts the legs.
 */
export function sliceBlobs (s: SurfaceSample, y0: number, y1: number, cell: number): Blob2D[] {
  const cells = new Map<string, number[]>()
  for (let i = 0; i < s.count; i++) {
    const y = s.p[i * 3 + 1]
    if (y < y0 || y > y1) continue
    const gx = Math.floor(s.p[i * 3] / cell); const gz = Math.floor(s.p[i * 3 + 2] / cell)
    const key = `${gx},${gz}`
    let list = cells.get(key)
    if (list === undefined) { list = []; cells.set(key, list) }
    list.push(i)
  }
  const seen = new Set<string>()
  const blobs: Blob2D[] = []
  for (const key of cells.keys()) {
    if (seen.has(key)) continue
    const stack = [key]
    seen.add(key)
    const b: Blob2D = { size: 0, cx: 0, cz: 0, minX: Infinity, maxX: -Infinity, minZ: Infinity, maxZ: -Infinity }
    while (stack.length > 0) {
      const k = stack.pop()!
      for (const i of cells.get(k)!) {
        const x = s.p[i * 3]; const z = s.p[i * 3 + 2]
        b.size++; b.cx += x; b.cz += z
        if (x < b.minX) b.minX = x; if (x > b.maxX) b.maxX = x
        if (z < b.minZ) b.minZ = z; if (z > b.maxZ) b.maxZ = z
      }
      const [gx, gz] = k.split(',').map(Number)
      for (let dx = -1; dx <= 1; dx++) {
        for (let dz = -1; dz <= 1; dz++) {
          const nk = `${gx + dx},${gz + dz}`
          if (!seen.has(nk) && cells.has(nk)) { seen.add(nk); stack.push(nk) }
        }
      }
    }
    b.cx /= b.size; b.cz /= b.size
    blobs.push(b)
  }
  return blobs.sort((a, b) => b.size - a.size)
}

export interface ShapeFeatures {
  /** Height, width (x) and length (z). */
  h: number
  w: number
  l: number
  /** Leg-like columns counted in slices near the ground (most common count). */
  legs: number
  /** Leg columns of the slice the count came from. */
  legBlobs: Blob2D[]
  /** Per-slice counts (for diagnostics). */
  sliceCounts: number[]
  /** Highest slice (fraction of height) at which the leg count still holds: long legs reach higher. */
  legReach: number
}

/** Counts leg columns in several thin slices above the ground and keeps the most common answer. */
export function measure (s: SurfaceSample): ShapeFeatures {
  const h = s.max[1] - s.min[1]
  const w = s.max[0] - s.min[0]
  const l = s.max[2] - s.min[2]
  const size = Math.max(w, l)
  const cell = size * 0.022
  const fracs = [0.05, 0.09, 0.13, 0.17, 0.22, 0.28]
  const per: Blob2D[][] = []
  const counts: number[] = []
  for (const f of fracs) {
    const y = s.min[1] + h * f
    const blobs = sliceBlobs(s, y - h * 0.015, y + h * 0.015, cell)
    const total = blobs.reduce((a, b) => a + b.size, 0)
    // Ignore crumbs (a few stray points), keep real columns.
    const real = blobs.filter(b => b.size >= Math.max(4, total * 0.02))
    per.push(real)
    counts.push(real.length)
  }
  // Most common count among the lower slices (ties: the higher count, legs merge into the body above).
  const freq = new Map<number, number>()
  counts.slice(0, 5).forEach(c => freq.set(c, (freq.get(c) ?? 0) + 1))
  let legs = 0; let best = -1
  for (const [c, n] of freq) if (n > best || (n === best && c > legs)) { legs = c; best = n }
  let idx = counts.indexOf(legs)
  let reach = 0
  counts.forEach((c, i) => { if (c === legs) { reach = fracs[i]; idx = idx < 0 ? i : idx } })
  return { h, w, l, legs, legBlobs: per[Math.max(0, idx)], sliceCounts: counts, legReach: reach }
}

/** Points of the sample within a z-range near one end of the body (frac of length). */
export function endStats (s: SurfaceSample, end: 1 | -1, frac: number): { n: number, maxY: number, width: number, height: number } {
  const zCut = end === 1 ? s.max[2] - (s.max[2] - s.min[2]) * frac : s.min[2] + (s.max[2] - s.min[2]) * frac
  let n = 0; let maxY = -Infinity; let minY = Infinity; let minX = Infinity; let maxX = -Infinity
  for (let i = 0; i < s.count; i++) {
    const z = s.p[i * 3 + 2]
    if (end === 1 ? z < zCut : z > zCut) continue
    const x = s.p[i * 3]; const y = s.p[i * 3 + 1]
    n++
    if (y > maxY) maxY = y; if (y < minY) minY = y
    if (x < minX) minX = x; if (x > maxX) maxX = x
  }
  return { n, maxY: n > 0 ? maxY - s.min[1] : 0, width: n > 0 ? maxX - minX : 0, height: n > 0 ? maxY - minY : 0 }
}

/**
 * How mirror-symmetric the shape is about the vertical plane through its center, across
 * `axis` (0 = mirror left/right, 2 = mirror front/back). Mean distance from each mirrored
 * point to the nearest original point, as a fraction of the size: smaller = more symmetric.
 * Animals are left/right symmetric but not front/back, which tells the body axis.
 */
export function mirrorError (s: SurfaceSample, axis: 0 | 2, probes = 3000): number {
  const size = Math.max(s.max[0] - s.min[0], s.max[1] - s.min[1], s.max[2] - s.min[2])
  const cell = size * 0.025
  const grid = new Map<string, number[]>()
  const key = (x: number, y: number, z: number): string => `${Math.floor(x / cell)},${Math.floor(y / cell)},${Math.floor(z / cell)}`
  for (let i = 0; i < s.count; i++) {
    const k = key(s.p[i * 3], s.p[i * 3 + 1], s.p[i * 3 + 2])
    let list = grid.get(k)
    if (list === undefined) { list = []; grid.set(k, list) }
    list.push(i)
  }
  const c = (s.min[axis] + s.max[axis]) / 2
  const step = Math.max(1, Math.floor(s.count / probes))
  const cap = cell * 2
  let sum = 0; let n = 0
  const q = [0, 0, 0]
  for (let i = 0; i < s.count; i += step) {
    q[0] = s.p[i * 3]; q[1] = s.p[i * 3 + 1]; q[2] = s.p[i * 3 + 2]
    q[axis] = 2 * c - q[axis]
    const gx = Math.floor(q[0] / cell); const gy = Math.floor(q[1] / cell); const gz = Math.floor(q[2] / cell)
    let best = cap * cap
    for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) {
        for (let dz = -1; dz <= 1; dz++) {
          const list = grid.get(`${gx + dx},${gy + dy},${gz + dz}`)
          if (list === undefined) continue
          for (const j of list) {
            const ex = s.p[j * 3] - q[0]; const ey = s.p[j * 3 + 1] - q[1]; const ez = s.p[j * 3 + 2] - q[2]
            const d = ex * ex + ey * ey + ez * ez
            if (d < best) best = d
          }
        }
      }
    }
    sum += Math.sqrt(best); n++
  }
  return n > 0 ? sum / n / size : 1
}
