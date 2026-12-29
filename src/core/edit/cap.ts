/**
 * Closing the hole that a removed part leaves: a disc of rings is laid into the hole's edge and bent so
 * that it carries on the curve of the surface around it (least bending, "thin plate").
 */
export interface Cap {
  /** Points on the hole's edge, in order. */
  loop: number[]
  /** New points inside (x, y, z, …). */
  inner: Float32Array
  /** Corners: 0..loop.length-1 are the edge, then the new points. */
  triangles: number[]
  /** Place of each corner on a flat disc of radius 1 (edge first), for the texture. */
  disc: Float32Array
}

/** Joins directed edges into closed loops. Where a loop touches itself it is split. `open` counts edges that close nothing. */
export function edgeLoops (edges: Array<[number, number]>): { loops: number[][], open: number } {
  const next = new Map<number, number[]>()
  for (const [a, b] of edges) { const l = next.get(a); if (l === undefined) next.set(a, [b]); else l.push(b) }
  const loops: number[][] = []
  let open = 0
  for (const start of [...next.keys()]) {
    while ((next.get(start)?.length ?? 0) > 0) {
      const path = [start]
      for (;;) {
        const to = next.get(path[path.length - 1])?.pop()
        if (to === undefined) { open += path.length - 1; break }
        const seen = path.indexOf(to)
        if (seen < 0) { path.push(to); continue }
        // Back at a point of the path: that part is a loop; what came before it goes on from there.
        const loop = path.splice(seen)
        if (loop.length >= 3) loops.push(loop); else open += loop.length
        path.push(to)
        if (path.length === 1) break
      }
    }
  }
  return { loops, open }
}

/** `around(p)` gives the points joined to an edge point on the surface that stays. */
export function closeHole (points: Float32Array, loop: number[], around: (p: number) => Iterable<number>): Cap {
  const n = loop.length
  const P = (i: number, c: number): number => points[loop[i] * 3 + c]
  const mid = [0, 1, 2].map(c => loop.reduce((s, _, i) => s + P(i, c), 0) / n)
  let radius = 0; let edge = 0
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n
    radius += Math.hypot(P(i, 0) - mid[0], P(i, 1) - mid[1], P(i, 2) - mid[2]) / n
    edge += Math.hypot(P(i, 0) - P(j, 0), P(i, 1) - P(j, 1), P(i, 2) - P(j, 2)) / n
  }
  const disc: number[] = []
  for (let i = 0; i < n; i++) disc.push(Math.cos(2 * Math.PI * i / n), Math.sin(2 * Math.PI * i / n))
  if (n === 3) return { loop, inner: new Float32Array(0), triangles: [0, 1, 2], disc: new Float32Array(disc) }

  // Rings from the edge inwards, each with fewer points, down to one in the middle.
  const rings = Math.max(1, Math.min(24, Math.round(radius / Math.max(edge, 1e-12))))
  const ring: number[][] = [Array.from({ length: n }, (_, i) => i)]
  const inner: number[] = []
  let count = n
  for (let r = 1; r <= rings; r++) {
    const f = r / rings
    const m = r === rings ? 1 : Math.max(3, Math.round(n * (1 - f)))
    ring.push(Array.from({ length: m }, () => count++))
    for (let i = 0; i < m; i++) {
      const at = m === 1 ? 0 : i / m * n
      const a = Math.floor(at) % n; const b = (a + 1) % n; const t = at - Math.floor(at)
      for (let c = 0; c < 3; c++) inner.push(mid[c] + (1 - f) * (P(a, c) * (1 - t) + P(b, c) * t - mid[c]))
      const ang = 2 * Math.PI * i / m
      disc.push((1 - f) * Math.cos(ang), (1 - f) * Math.sin(ang))
    }
  }
  const triangles: number[] = []
  for (let r = 0; r < rings; r++) {
    const A = ring[r]; const B = ring[r + 1]
    if (B.length === 1) { A.forEach((a, i) => triangles.push(a, A[(i + 1) % A.length], B[0])); continue }
    let i = 0; let j = 0
    while (i < A.length || j < B.length) {
      const a = A[i % A.length]; const b = B[j % B.length]
      if (j >= B.length || (i < A.length && (i + 1) / A.length <= (j + 1) / B.length)) { triangles.push(a, A[(i + 1) % A.length], b); i++ } else { triangles.push(a, B[(j + 1) % B.length], b); j++ }
    }
  }
  bend(points, loop, inner, triangles, around, 0.02 / (rings * rings))
  return { loop, inner: new Float32Array(inner), triangles, disc: new Float32Array(disc) }
}

/** Moves the new points to where the surface bends least (conjugate gradients on the bending energy). */
function bend (points: Float32Array, loop: number[], inner: number[], triangles: number[], around: (p: number) => Iterable<number>, tension: number): void {
  const n = loop.length
  const m = inner.length / 3
  const near: Array<Set<number>> = Array.from({ length: n + m }, () => new Set())
  for (let t = 0; t < triangles.length; t += 3) {
    for (let c = 0; c < 3; c++) { const a = triangles[t + c]; const b = triangles[t + (c + 1) % 3]; near[a].add(b); near[b].add(a) }
  }
  // Each row: a combination of new points plus a fixed part, wanted to be zero.
  interface Row { at: number[], w: number[], fixed: [number, number, number] }
  const rows: Row[] = []
  const inLoop = new Set(loop)
  const row = (terms: Array<[number, number]>, outside: Array<[number, number]>): void => {
    const r: Row = { at: [], w: [], fixed: [0, 0, 0] }
    const fix = (p: number, w: number): void => { for (let c = 0; c < 3; c++) r.fixed[c] += points[p * 3 + c] * w }
    for (const [v, w] of terms) if (v < n) fix(loop[v], w); else { r.at.push(v - n); r.w.push(w) }
    for (const [p, w] of outside) fix(p, w)
    if (r.at.length > 0) rows.push(r)
  }
  for (let v = 0; v < n + m; v++) {
    const outside = v < n ? [...around(loop[v])].filter(p => !inLoop.has(p)) : []
    const k = near[v].size + outside.length
    row([[v, 1], ...[...near[v]].map((o): [number, number] => [o, -1 / k])], outside.map(p => [p, -1 / k]))
    const s = Math.sqrt(tension)
    for (const o of near[v]) if (o > v) row([[v, s], [o, -s]], [])
  }
  const at = (x: Float64Array, c: number, withFixed: boolean): Float64Array => {
    const out = new Float64Array(m)
    for (const r of rows) {
      let s = withFixed ? r.fixed[c] : 0
      for (let i = 0; i < r.at.length; i++) s += r.w[i] * x[r.at[i]]
      for (let i = 0; i < r.at.length; i++) out[r.at[i]] += r.w[i] * s
    }
    return out
  }
  const dot = (a: Float64Array, b: Float64Array): number => { let s = 0; for (let i = 0; i < a.length; i++) s += a[i] * b[i]; return s }
  for (let c = 0; c < 3; c++) {
    const x = Float64Array.from({ length: m }, (_, i) => inner[i * 3 + c])
    const r = at(x, c, true).map(v => -v)
    let d = r.slice()
    let rr = dot(r, r)
    const stop = rr * 1e-14
    for (let k = 0; k < Math.min(4000, 20 * m) && rr > stop && rr > 0; k++) {
      const q = at(d, c, false)
      const a = rr / dot(d, q)
      for (let i = 0; i < m; i++) { x[i] += a * d[i]; r[i] -= a * q[i] }
      const next = dot(r, r)
      const b = next / rr
      d = d.map((v, i) => r[i] + b * v)
      rr = next
    }
    for (let i = 0; i < m; i++) inner[i * 3 + c] = x[i]
  }
}

/** How much each edge point counts at a place on the disc (harmonic: colours and weights spread evenly from the edge). */
export function edgeWeights (n: number, x: number, y: number): Float64Array {
  const out = new Float64Array(n)
  const r = Math.min(1, Math.hypot(x, y))
  const a = ((Math.atan2(y, x) / (2 * Math.PI)) % 1 + 1) % 1 * n
  // Close to the edge: straight between the two nearest edge points. Further in: the Poisson kernel.
  const band = Math.min(0.5, 2 * Math.PI / n)
  const inside = Math.min(1, (1 - r) / band)
  if (inside > 0) {
    const q = Math.min(r, 1 - band / 2)
    let sum = 0
    for (let i = 0; i < n; i++) { out[i] = (1 - q * q) / (1 - 2 * q * Math.cos(2 * Math.PI * (i - a) / n) + q * q); sum += out[i] }
    for (let i = 0; i < n; i++) out[i] *= inside / sum
  }
  const i = Math.floor(a) % n
  out[i] += (1 - inside) * (1 - (a - Math.floor(a)))
  out[(i + 1) % n] += (1 - inside) * (a - Math.floor(a))
  return out
}
