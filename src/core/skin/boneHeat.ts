/**
 * Automatic skin weights using the "bone heat" method:
 *   I. Baran and J. Popović, "Automatic Rigging and Animation of 3D Characters",
 *   ACM SIGGRAPH 2007 (the Pinocchio paper). Blender's "Automatic Weights" uses the same idea.
 *
 * For every bone i we solve the heat-equilibrium equation on the surface
 *      (-Δ + H) w_i = H p_i
 * where Δ is the cotangent Laplacian, H is diagonal with H_jj = 1 / d_j² (d_j = distance from
 * vertex j to the nearest bone it can "see" through the inside of the mesh), and p_i(j) = 1 if
 * bone i is that nearest visible bone. Multiplying by the vertex areas gives a symmetric
 * positive-definite system that we solve with Jacobi-preconditioned conjugate gradients.
 *
 * The result is smooth, connected weights that do not jump across gaps (a vertex on the inner
 * thigh is not grabbed by the other leg) because of the visibility test and because heat only
 * flows along the surface.
 */
import type { Vec3 } from '../types'

export interface SkinBone {
  head: Vec3
  tail: Vec3
  deform: boolean
}

export interface BoneHeatInput {
  /** Welded vertex positions (xyz). */
  positions: Float32Array
  /** Welded triangle list. */
  triangles: Uint32Array
  bones: SkinBone[]
  /** Returns true when the straight segment between the two points stays inside the mesh. */
  segmentClear?: (fx: number, fy: number, fz: number, tx: number, ty: number, tz: number) => boolean
  maxInfluences?: number
  onProgress?: (fraction: number, label: string) => void
}

export interface BoneHeatResult {
  /** 4 bone indices per welded vertex (indices into `bones`). */
  indices: Uint16Array
  /** 4 weights per welded vertex, summing to 1. */
  weights: Float32Array
  stats: {
    vertices: number
    bonesSolved: number
    cgIterations: number
    invisibleVertices: number
    fallbackComponents: number
    ms: number
  }
}

const INFLUENCES = 4

export function closestPointOnSegment (px: number, py: number, pz: number, a: Vec3, b: Vec3, out: Float64Array): number {
  const abx = b[0] - a[0]; const aby = b[1] - a[1]; const abz = b[2] - a[2]
  const len2 = abx * abx + aby * aby + abz * abz
  let t = len2 > 0 ? ((px - a[0]) * abx + (py - a[1]) * aby + (pz - a[2]) * abz) / len2 : 0
  t = t < 0 ? 0 : t > 1 ? 1 : t
  out[0] = a[0] + abx * t; out[1] = a[1] + aby * t; out[2] = a[2] + abz * t
  const dx = px - out[0]; const dy = py - out[1]; const dz = pz - out[2]
  return Math.sqrt(dx * dx + dy * dy + dz * dz)
}

export function computeBoneHeatWeights (input: BoneHeatInput): BoneHeatResult {
  const t0 = Date.now()
  const { positions: P, triangles: T, bones } = input
  const V = P.length / 3
  const progress = input.onProgress ?? (() => {})
  const maxInf = Math.min(input.maxInfluences ?? INFLUENCES, INFLUENCES)

  const deformIdx: number[] = []
  bones.forEach((b, i) => { if (b.deform) deformIdx.push(i) })
  if (deformIdx.length === 0) throw new Error('The rig has no deforming bones.')
  const B = deformIdx.length

  // ---- 1. Areas, normals, cotangent weights -------------------------------------------
  progress(0.02, 'Analyzing mesh surface')
  const area = new Float64Array(V)
  const normal = new Float64Array(V * 3)
  const edgeW = new Map<number, number>()
  const addEdge = (i: number, j: number, w: number): void => {
    const key = i < j ? i * V + j : j * V + i
    edgeW.set(key, (edgeW.get(key) ?? 0) + w)
  }
  for (let t = 0; t < T.length; t += 3) {
    const ia = T[t]; const ib = T[t + 1]; const ic = T[t + 2]
    const ax = P[ia * 3]; const ay = P[ia * 3 + 1]; const az = P[ia * 3 + 2]
    const bx = P[ib * 3]; const by = P[ib * 3 + 1]; const bz = P[ib * 3 + 2]
    const cx = P[ic * 3]; const cy = P[ic * 3 + 1]; const cz = P[ic * 3 + 2]
    const ux = bx - ax; const uy = by - ay; const uz = bz - az
    const vx = cx - ax; const vy = cy - ay; const vz = cz - az
    const nx = uy * vz - uz * vy; const ny = uz * vx - ux * vz; const nz = ux * vy - uy * vx
    const dbl = Math.sqrt(nx * nx + ny * ny + nz * nz) // 2 * triangle area
    if (dbl < 1e-14) continue
    const a3 = dbl / 6
    area[ia] += a3; area[ib] += a3; area[ic] += a3
    normal[ia * 3] += nx; normal[ia * 3 + 1] += ny; normal[ia * 3 + 2] += nz
    normal[ib * 3] += nx; normal[ib * 3 + 1] += ny; normal[ib * 3 + 2] += nz
    normal[ic * 3] += nx; normal[ic * 3 + 1] += ny; normal[ic * 3 + 2] += nz
    // cot of the angle at each corner = dot / |cross|  (|cross| = dbl for every corner)
    const cotA = (ux * vx + uy * vy + uz * vz) / dbl
    const cotB = ((ax - bx) * (cx - bx) + (ay - by) * (cy - by) + (az - bz) * (cz - bz)) / dbl
    const cotC = ((ax - cx) * (bx - cx) + (ay - cy) * (by - cy) + (az - cz) * (bz - cz)) / dbl
    addEdge(ib, ic, 0.5 * cotA)
    addEdge(ia, ic, 0.5 * cotB)
    addEdge(ia, ib, 0.5 * cotC)
  }
  for (let i = 0; i < V; i++) {
    const l = Math.hypot(normal[i * 3], normal[i * 3 + 1], normal[i * 3 + 2])
    if (l > 0) { normal[i * 3] /= l; normal[i * 3 + 1] /= l; normal[i * 3 + 2] /= l }
  }

  // ---- 2. Sparse Laplacian in CSR form (off-diagonals only; diag stored separately) ----
  const degree = new Uint32Array(V)
  // Negative cotangent weights (obtuse triangles) can break positive-definiteness and create
  // negative weights; clamp them to a small positive value, as many implementations do.
  let wSum = 0; let wCount = 0
  for (const w of edgeW.values()) { if (w > 0) { wSum += w; wCount++ } }
  const wMin = (wCount > 0 ? wSum / wCount : 1) * 1e-3
  for (const key of edgeW.keys()) {
    const i = Math.floor(key / V); const j = key - i * V
    degree[i]++; degree[j]++
  }
  const rowPtr = new Uint32Array(V + 1)
  for (let i = 0; i < V; i++) rowPtr[i + 1] = rowPtr[i] + degree[i]
  const col = new Uint32Array(rowPtr[V])
  const val = new Float64Array(rowPtr[V])
  const fill = rowPtr.slice(0, V)
  const lapDiag = new Float64Array(V)
  for (const [key, w0] of edgeW) {
    const i = Math.floor(key / V); const j = key - i * V
    const w = Math.max(w0, wMin)
    col[fill[i]] = j; val[fill[i]++] = w
    col[fill[j]] = i; val[fill[j]++] = w
    lapDiag[i] += w; lapDiag[j] += w
  }
  edgeW.clear()

  // ---- 3. Nearest visible bone per vertex --------------------------------------------
  progress(0.08, 'Finding nearest bones')
  let minX = Infinity; let maxX = -Infinity; let minY = Infinity; let maxY = -Infinity; let minZ = Infinity; let maxZ = -Infinity
  for (let i = 0; i < V; i++) {
    const x = P[i * 3]; const y = P[i * 3 + 1]; const z = P[i * 3 + 2]
    if (x < minX) minX = x; if (x > maxX) maxX = x; if (y < minY) minY = y; if (y > maxY) maxY = y; if (z < minZ) minZ = z; if (z > maxZ) maxZ = z
  }
  const diag = Math.hypot(maxX - minX, maxY - minY, maxZ - minZ) || 1
  const inset = diag * 1e-4

  const H = new Float64Array(V) // heat coefficient (area-weighted later)
  const nearest = new Int32Array(V).fill(-1) // local deform index of nearest visible bone
  const nearestAny = new Int32Array(V) // nearest bone ignoring visibility (fallback)
  const nearestAnyDist = new Float64Array(V)
  const dist = new Float64Array(B)
  const order = new Int32Array(B)
  const cp = new Float64Array(3)
  const cps = new Float64Array(B * 3)
  let invisible = 0
  const MAX_CANDIDATES = Math.min(B, 10)
  for (let v = 0; v < V; v++) {
    const px = P[v * 3]; const py = P[v * 3 + 1]; const pz = P[v * 3 + 2]
    for (let k = 0; k < B; k++) {
      const b = bones[deformIdx[k]]
      dist[k] = closestPointOnSegment(px, py, pz, b.head, b.tail, cp)
      cps[k * 3] = cp[0]; cps[k * 3 + 1] = cp[1]; cps[k * 3 + 2] = cp[2]
      order[k] = k
    }
    // partial selection sort for the first few candidates
    for (let a = 0; a < MAX_CANDIDATES; a++) {
      let m = a
      for (let c = a + 1; c < B; c++) if (dist[order[c]] < dist[order[m]]) m = c
      const tmp = order[a]; order[a] = order[m]; order[m] = tmp
    }
    nearestAny[v] = order[0]
    nearestAnyDist[v] = dist[order[0]]
    if (input.segmentClear === undefined) {
      nearest[v] = order[0]
      continue
    }
    // Start the visibility ray slightly inside the surface to avoid hitting the vertex's own faces.
    const fx = px - normal[v * 3] * inset; const fy = py - normal[v * 3 + 1] * inset; const fz = pz - normal[v * 3 + 2] * inset
    for (let a = 0; a < MAX_CANDIDATES; a++) {
      const k = order[a]
      // Pinocchio rejects bones much farther than the closest one; they would get tiny heat anyway.
      if (dist[k] > dist[order[0]] * 3 + diag * 0.02) break
      if (input.segmentClear(fx, fy, fz, cps[k * 3], cps[k * 3 + 1], cps[k * 3 + 2])) { nearest[v] = k; break }
    }
    if (nearest[v] < 0) invisible++
    if ((v & 1023) === 0) progress(0.08 + 0.22 * (v / V), 'Finding nearest bones')
  }

  // Connected components with no visible bone at all would make the system singular:
  // fall back to the plain nearest bone there (e.g. separate eyeballs, floating accessories).
  const comp = new Int32Array(V).fill(-1)
  let fallbackComponents = 0
  const stack: number[] = []
  for (let s = 0; s < V; s++) {
    if (comp[s] >= 0) continue
    const members: number[] = []
    let hasVisible = false
    comp[s] = s; stack.push(s)
    while (stack.length > 0) {
      const v = stack.pop()!
      members.push(v)
      if (nearest[v] >= 0) hasVisible = true
      for (let e = rowPtr[v]; e < rowPtr[v + 1]; e++) {
        const n = col[e]
        if (comp[n] < 0) { comp[n] = s; stack.push(n) }
      }
    }
    if (!hasVisible) {
      fallbackComponents++
      for (const v of members) nearest[v] = nearestAny[v]
    }
  }

  // Heat coefficient: H_jj = 1 / d², multiplied by the vertex area (symmetric formulation).
  // Pinocchio gives vertices that see no bone zero heat and lets the solve diffuse into them.
  // On meshes with overlapping or internal parts (thin legs through a body, clothing layers)
  // most vertices can be "invisible", which starves whole limbs; those vertices instead get a
  // weak pull toward their nearest bone so every limb is still solved.
  const WEAK = 0.1
  const d2min = (diag * 1e-3) ** 2
  for (let v = 0; v < V; v++) {
    let scale = 1
    if (nearest[v] < 0) { nearest[v] = nearestAny[v]; scale = WEAK }
    const b = bones[deformIdx[nearest[v]]]
    const d = closestPointOnSegment(P[v * 3], P[v * 3 + 1], P[v * 3 + 2], b.head, b.tail, cp)
    // Isolated vertices (no triangles) have zero area; give them a tiny area so they are pinned.
    const a = area[v] > 0 ? area[v] : (diag * 1e-4) ** 2
    H[v] = scale * a / Math.max(d * d, d2min)
  }

  // ---- 4. Solve one system per bone ----------------------------------------------------
  const diagA = new Float64Array(V)
  for (let v = 0; v < V; v++) diagA[v] = lapDiag[v] + H[v] + 1e-12
  const topIdx = new Int32Array(V * INFLUENCES).fill(-1)
  const topW = new Float32Array(V * INFLUENCES)

  const x = new Float64Array(V); const r = new Float64Array(V); const z = new Float64Array(V)
  const p = new Float64Array(V); const Ap = new Float64Array(V); const rhs = new Float64Array(V)
  const mulA = (src: Float64Array, dst: Float64Array): void => {
    for (let i = 0; i < V; i++) {
      let s = diagA[i] * src[i]
      for (let e = rowPtr[i]; e < rowPtr[i + 1]; e++) s -= val[e] * src[col[e]]
      dst[i] = s
    }
  }
  let totalIters = 0
  let solved = 0
  const maxIter = Math.max(200, Math.min(3000, Math.ceil(Math.sqrt(V) * 12)))
  for (let k = 0; k < B; k++) {
    progress(0.3 + 0.65 * (k / B), `Computing weights (${k + 1}/${B})`)
    let any = false
    let bnorm2 = 0
    for (let v = 0; v < V; v++) {
      const isNearest = nearest[v] === k
      rhs[v] = isNearest ? H[v] : 0
      x[v] = isNearest ? 1 : 0
      if (isNearest) any = true
      bnorm2 += rhs[v] * rhs[v]
    }
    if (!any) continue
    solved++
    mulA(x, Ap)
    let rz = 0
    for (let i = 0; i < V; i++) { r[i] = rhs[i] - Ap[i]; z[i] = r[i] / diagA[i]; p[i] = z[i]; rz += r[i] * z[i] }
    const tol2 = bnorm2 * 1e-10
    for (let it = 0; it < maxIter; it++) {
      let rr = 0
      for (let i = 0; i < V; i++) rr += r[i] * r[i]
      if (rr <= tol2) break
      mulA(p, Ap)
      let pAp = 0
      for (let i = 0; i < V; i++) pAp += p[i] * Ap[i]
      if (pAp <= 0) break
      const alpha = rz / pAp
      let rzNew = 0
      for (let i = 0; i < V; i++) {
        x[i] += alpha * p[i]
        r[i] -= alpha * Ap[i]
        z[i] = r[i] / diagA[i]
        rzNew += r[i] * z[i]
      }
      const beta = rzNew / rz
      rz = rzNew
      for (let i = 0; i < V; i++) p[i] = z[i] + beta * p[i]
      totalIters++
    }
    // Keep the strongest influences per vertex.
    const global = deformIdx[k]
    for (let v = 0; v < V; v++) {
      const w = x[v]
      if (!(w > 1e-4)) continue
      const o = v * INFLUENCES
      let minSlot = 0
      for (let s = 1; s < INFLUENCES; s++) if (topW[o + s] < topW[o + minSlot]) minSlot = s
      if (w > topW[o + minSlot]) { topW[o + minSlot] = w > 1 ? 1 : w; topIdx[o + minSlot] = global }
    }
  }

  // ---- 5. Prune and normalize ----------------------------------------------------------
  progress(0.97, 'Normalizing weights')
  const indices = new Uint16Array(V * INFLUENCES)
  const weights = new Float32Array(V * INFLUENCES)
  const slots = [0, 1, 2, 3]
  for (let v = 0; v < V; v++) {
    const o = v * INFLUENCES
    slots.sort((a, b) => topW[o + b] - topW[o + a])
    let sum = 0
    for (let s = 0; s < maxInf; s++) {
      const w = topW[o + slots[s]]
      if (topIdx[o + slots[s]] >= 0 && w > 0.01) sum += w
    }
    if (sum <= 0) {
      indices[o] = deformIdx[nearestAny[v]]
      weights[o] = 1
      continue
    }
    let out = 0
    for (let s = 0; s < maxInf; s++) {
      const slot = slots[s]
      const w = topW[o + slot]
      if (topIdx[o + slot] >= 0 && w > 0.01) {
        indices[o + out] = topIdx[o + slot]
        weights[o + out] = w / sum
        out++
      }
    }
  }
  progress(1, 'Done')
  return {
    indices,
    weights,
    stats: { vertices: V, bonesSolved: solved, cgIterations: totalIters, invisibleVertices: invisible, fallbackComponents, ms: Date.now() - t0 }
  }
}
