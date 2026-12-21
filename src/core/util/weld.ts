/**
 * Welds the vertices of several triangle meshes by position. Game models are full of
 * vertices that are split at UV seams or hard edges; for rigging we want one logical
 * vertex per position so weights are identical on both sides of a seam (no tearing)
 * and so the surface graph is connected across seams.
 */
export interface WeldInput {
  positions: ArrayLike<number> // xyz triplets
  index: ArrayLike<number> | null // triangle list or null for non-indexed
}

export interface WeldedMesh {
  positions: Float32Array // welded xyz
  triangles: Uint32Array // welded triangle list (degenerate triangles removed)
  /** For each input mesh: map from the mesh's vertex index to its welded vertex index. */
  vertexMaps: Uint32Array[]
  vertexCount: number
}

export function weldMeshes (inputs: WeldInput[], tolerance?: number): WeldedMesh {
  // Tolerance relative to overall size.
  let minX = Infinity; let minY = Infinity; let minZ = Infinity
  let maxX = -Infinity; let maxY = -Infinity; let maxZ = -Infinity
  for (const inp of inputs) {
    const p = inp.positions
    for (let i = 0; i < p.length; i += 3) {
      const x = p[i]; const y = p[i + 1]; const z = p[i + 2]
      if (x < minX) minX = x; if (x > maxX) maxX = x
      if (y < minY) minY = y; if (y > maxY) maxY = y
      if (z < minZ) minZ = z; if (z > maxZ) maxZ = z
    }
  }
  const diag = Math.hypot(maxX - minX, maxY - minY, maxZ - minZ) || 1
  const tol = tolerance ?? diag * 1e-5
  const inv = 1 / tol

  const map = new Map<string, number>()
  const outPos: number[] = []
  const vertexMaps: Uint32Array[] = []
  for (const inp of inputs) {
    const p = inp.positions
    const n = p.length / 3
    const vm = new Uint32Array(n)
    for (let i = 0; i < n; i++) {
      const x = p[i * 3]; const y = p[i * 3 + 1]; const z = p[i * 3 + 2]
      const key = `${Math.round(x * inv)}_${Math.round(y * inv)}_${Math.round(z * inv)}`
      let id = map.get(key)
      if (id === undefined) {
        id = outPos.length / 3
        outPos.push(x, y, z)
        map.set(key, id)
      }
      vm[i] = id
    }
    vertexMaps.push(vm)
  }

  const tris: number[] = []
  inputs.forEach((inp, mi) => {
    const vm = vertexMaps[mi]
    const count = inp.index !== null ? inp.index.length : inp.positions.length / 3
    for (let t = 0; t + 2 < count; t += 3) {
      const a = vm[inp.index !== null ? inp.index[t] : t]
      const b = vm[inp.index !== null ? inp.index[t + 1] : t + 1]
      const c = vm[inp.index !== null ? inp.index[t + 2] : t + 2]
      if (a === b || b === c || a === c) continue
      tris.push(a, b, c)
    }
  })

  return {
    positions: new Float32Array(outPos),
    triangles: new Uint32Array(tris),
    vertexMaps,
    vertexCount: outPos.length / 3
  }
}
