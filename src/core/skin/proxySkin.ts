import { weldMeshes } from '../util/weld'
import type { MeshSkinWeights, SkinRequest, SkinResponse } from './autoSkin'

/** Meshes with more welded vertices than this are skinned through a simplified copy. */
export const PROXY_ABOVE = 20000
/** About how many vertices the simplified copy has. */
const PROXY_TARGET = 12000
const SMOOTH_ROUNDS = 4
/** Weights smaller than about this fade out (see the end). */
const FADE = 0.05

/**
 * Quick, rougher skin weights for a big mesh. The mesh is simplified by merging its vertices in a
 * grid (vertex clustering; only vertices of the same separate piece that face the same way are
 * merged), and the simplified copy is skinned with `skin`. Every vertex then blends the weights of
 * the nearby simplified vertices of its piece by distance, and they are smoothed a little along the
 * mesh's own edges. Used where weights only need to be good enough to bend the model once (pose
 * straightening); the final rig is always skinned in full.
 */
export async function proxySkin (req: SkinRequest, skin: (r: SkinRequest) => Promise<SkinResponse>): Promise<SkinResponse> {
  const welded = weldMeshes(req.meshes.map(m => ({ positions: m.positions, index: m.index })))
  const V = welded.vertexCount
  if (V <= PROXY_ABOVE) return await skin(req)
  const P = welded.positions; const T = welded.triangles

  // ---- Grid size for about PROXY_TARGET cells on the surface.
  const min = [Infinity, Infinity, Infinity]; const max = [-Infinity, -Infinity, -Infinity]
  for (let i = 0; i < V; i++) for (let k = 0; k < 3; k++) { const x = P[i * 3 + k]; if (x < min[k]) min[k] = x; if (x > max[k]) max[k] = x }
  const diag = Math.hypot(max[0] - min[0], max[1] - min[1], max[2] - min[2]) || 1
  // Which way each vertex faces (one of 6 directions): only vertices facing the same way share a
  // cell, so an arm hanging close to the body is not merged with the body across the gap.
  const nrm = new Float32Array(V * 3)
  for (let t = 0; t < T.length; t += 3) {
    const a = T[t] * 3; const b = T[t + 1] * 3; const c = T[t + 2] * 3
    const ux = P[b] - P[a]; const uy = P[b + 1] - P[a + 1]; const uz = P[b + 2] - P[a + 2]
    const vx = P[c] - P[a]; const vy = P[c + 1] - P[a + 1]; const vz = P[c + 2] - P[a + 2]
    const nx = uy * vz - uz * vy; const ny = uz * vx - ux * vz; const nz = ux * vy - uy * vx
    for (const i of [a, b, c]) { nrm[i] += nx; nrm[i + 1] += ny; nrm[i + 2] += nz }
  }
  // Separate pieces (rocks, armour plates, eyes) are never merged with each other: skinned on
  // their own, each moves as one, as it does when the full mesh is skinned.
  const parent = new Int32Array(V).map((_, i) => i)
  const find = (i: number): number => { while (parent[i] !== i) { parent[i] = parent[parent[i]]; i = parent[i] } return i }
  for (let t = 0; t < T.length; t += 3) {
    const a = find(T[t]); const b = find(T[t + 1]); const c = find(T[t + 2])
    parent[b] = a; parent[find(c)] = a
  }
  const facing = new Uint8Array(V)
  for (let i = 0; i < V; i++) {
    const x = nrm[i * 3]; const y = nrm[i * 3 + 1]; const z = nrm[i * 3 + 2]
    const ax = Math.abs(x); const ay = Math.abs(y); const az = Math.abs(z)
    facing[i] = ax >= ay && ax >= az ? (x >= 0 ? 0 : 1) : ay >= az ? (y >= 0 ? 2 : 3) : (z >= 0 ? 4 : 5)
  }
  let cell = diag / 120
  let cellOf = new Int32Array(V); let count = 0
  for (let round = 0; round < 4; round++) {
    const ids = new Map<string, number>()
    for (let i = 0; i < V; i++) {
      const key = `${Math.floor((P[i * 3] - min[0]) / cell)},${Math.floor((P[i * 3 + 1] - min[1]) / cell)},${Math.floor((P[i * 3 + 2] - min[2]) / cell)},${facing[i]},${find(i)}`
      let id = ids.get(key)
      if (id === undefined) { id = ids.size; ids.set(key, id) }
      cellOf[i] = id
    }
    count = ids.size
    if (Math.abs(count - PROXY_TARGET) < PROXY_TARGET * 0.25) break
    // Cells on a surface: their number goes with 1 / size².
    cell *= Math.sqrt(count / PROXY_TARGET)
    if (round === 3) break
    cellOf = new Int32Array(V)
  }

  // ---- The simplified copy: one vertex per cell (the mean), triangles whose corners are in
  // three different cells.
  const pos = new Float32Array(count * 3); const n = new Uint32Array(count)
  for (let i = 0; i < V; i++) { const c = cellOf[i]; n[c]++; for (let k = 0; k < 3; k++) pos[c * 3 + k] += P[i * 3 + k] }
  for (let c = 0; c < count; c++) for (let k = 0; k < 3; k++) pos[c * 3 + k] /= Math.max(1, n[c])
  const tri: number[] = []
  const seen = new Set<string>()
  for (let t = 0; t < T.length; t += 3) {
    const a = cellOf[T[t]]; const b = cellOf[T[t + 1]]; const c = cellOf[T[t + 2]]
    if (a === b || b === c || a === c) continue
    const key = [a, b, c].sort((x, y) => x - y).join(',')
    if (seen.has(key)) continue
    seen.add(key); tri.push(a, b, c)
  }
  const res = await skin({ ...req, meshes: [{ positions: pos, index: Uint32Array.from(tri) }] })
  const coarse = res.perMesh[0]

  // ---- Back to every vertex: blended from the nearby simplified vertices of the same piece by
  // distance (a smooth falloff), so neighbouring vertices get nearly the same weights. A step
  // between grid cells would stretch the mesh's small edges when it is bent. Then smoothed along
  // the mesh's edges.
  const B = req.bones.length
  let w = new Float32Array(V * B)
  const pieceOf = new Int32Array(count)
  for (let i = 0; i < V; i++) pieceOf[cellOf[i]] = find(i)
  const R = cell * 1.5
  const gkey = (x: number, y: number, z: number): string => `${Math.floor(x / R)},${Math.floor(y / R)},${Math.floor(z / R)}`
  const grid = new Map<string, number[]>()
  for (let c = 0; c < count; c++) {
    const k = gkey(pos[c * 3], pos[c * 3 + 1], pos[c * 3 + 2])
    const list = grid.get(k); if (list === undefined) grid.set(k, [c]); else list.push(c)
  }
  for (let i = 0; i < V; i++) {
    const x = P[i * 3]; const y = P[i * 3 + 1]; const z = P[i * 3 + 2]
    const gx = Math.floor(x / R); const gy = Math.floor(y / R); const gz = Math.floor(z / R)
    const piece = find(i)
    let total = 0
    for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) {
        for (let dz = -1; dz <= 1; dz++) {
          const list = grid.get(`${gx + dx},${gy + dy},${gz + dz}`)
          if (list === undefined) continue
          for (const c of list) {
            if (pieceOf[c] !== piece) continue
            const d2 = ((pos[c * 3] - x) ** 2 + (pos[c * 3 + 1] - y) ** 2 + (pos[c * 3 + 2] - z) ** 2) / (R * R)
            if (d2 >= 1) continue
            const k = (1 - d2) * (1 - d2)
            total += k
            for (let s = 0; s < 4; s++) w[i * B + coarse.indices[c * 4 + s]] += coarse.weights[c * 4 + s] * k
          }
        }
      }
    }
    if (total > 0) {
      for (let b = 0; b < B; b++) w[i * B + b] /= total
    } else {
      // No simplified vertex near (a tiny piece): its own cell's weights.
      const c = cellOf[i]
      for (let s = 0; s < 4; s++) w[i * B + coarse.indices[c * 4 + s]] += coarse.weights[c * 4 + s]
    }
  }
  const start = new Uint32Array(V + 1)
  for (let t = 0; t < T.length; t++) start[T[t] + 1] += 2
  for (let i = 0; i < V; i++) start[i + 1] += start[i]
  const nb = new Uint32Array(start[V]); const fill = start.slice(0, V)
  for (let t = 0; t < T.length; t += 3) {
    for (let e = 0; e < 3; e++) {
      const a = T[t + e]; const b = T[t + (e + 1) % 3]; const c = T[t + (e + 2) % 3]
      nb[fill[a]++] = b; nb[fill[a]++] = c
    }
  }
  for (let r = 0; r < SMOOTH_ROUNDS; r++) {
    const next = new Float32Array(V * B)
    for (let i = 0; i < V; i++) {
      const deg = start[i + 1] - start[i]
      for (let b = 0; b < B; b++) next[i * B + b] = w[i * B + b] * 0.5
      if (deg === 0) { for (let b = 0; b < B; b++) next[i * B + b] = w[i * B + b]; continue }
      const f = 0.5 / deg
      for (let j = start[i]; j < start[i + 1]; j++) {
        const o = nb[j] * B
        for (let b = 0; b < B; b++) next[i * B + b] += w[o + b] * f
      }
    }
    w = next
  }

  // ---- The four biggest weights per vertex, for each input mesh. Small weights are first faded
  // out smoothly (minus FADE, not below 0): cutting them off where a fifth bone overtakes the fourth
  // would make a small jump between neighbouring vertices.
  const top = new Uint16Array(V * 4); const topW = new Float32Array(V * 4)
  for (let i = 0; i < V; i++) {
    const idx = [0, 0, 0, 0]; const val = [0, 0, 0, 0]
    let biggest = 0
    for (let b = 0; b < B; b++) biggest = Math.max(biggest, w[i * B + b])
    const fade = Math.min(FADE, biggest * 0.5)
    for (let b = 0; b < B; b++) {
      const x = w[i * B + b] - fade
      if (x <= 0) continue
      if (x <= val[3]) continue
      let s = 3
      while (s > 0 && x > val[s - 1]) { val[s] = val[s - 1]; idx[s] = idx[s - 1]; s-- }
      val[s] = x; idx[s] = b
    }
    const sum = val[0] + val[1] + val[2] + val[3]
    for (let s = 0; s < 4; s++) { top[i * 4 + s] = idx[s]; topW[i * 4 + s] = sum > 0 ? val[s] / sum : (s === 0 ? 1 : 0) }
  }
  const perMesh: MeshSkinWeights[] = welded.vertexMaps.map(map => {
    const indices = new Uint16Array(map.length * 4); const weights = new Float32Array(map.length * 4)
    for (let i = 0; i < map.length; i++) {
      for (let s = 0; s < 4; s++) { indices[i * 4 + s] = top[map[i] * 4 + s]; weights[i * 4 + s] = topW[map[i] * 4 + s] }
    }
    return { indices, weights }
  })
  return { perMesh, stats: { ...res.stats, vertices: V } }
}
