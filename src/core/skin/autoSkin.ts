import { BufferAttribute, BufferGeometry, DoubleSide, Ray, Vector3 } from 'three'
import { MeshBVH } from 'three-mesh-bvh'
import { weldMeshes, type WeldInput } from '../util/weld'
import { computeBoneHeatWeights, type BoneHeatResult, type SkinBone } from './boneHeat'

export interface SkinMeshInput {
  positions: Float32Array
  index: Uint32Array | null
}

export interface SkinRequest {
  meshes: SkinMeshInput[]
  bones: SkinBone[]
  useVisibility?: boolean
}

export interface MeshSkinWeights {
  indices: Uint16Array // 4 per vertex
  weights: Float32Array // 4 per vertex
}

export interface SkinResponse {
  perMesh: MeshSkinWeights[]
  stats: BoneHeatResult['stats']
}

/** Pure (worker-safe) automatic skinning for a set of meshes sharing one skeleton. */
export function computeSkin (req: SkinRequest, onProgress?: (f: number, label: string) => void): SkinResponse {
  const inputs: WeldInput[] = req.meshes.map(m => ({ positions: m.positions, index: m.index }))
  const welded = weldMeshes(inputs)

  let segmentClear: ((fx: number, fy: number, fz: number, tx: number, ty: number, tz: number) => boolean) | undefined
  if (req.useVisibility !== false && welded.triangles.length > 0) {
    const g = new BufferGeometry()
    g.setAttribute('position', new BufferAttribute(welded.positions, 3))
    g.setIndex(new BufferAttribute(welded.triangles, 1))
    const bvh = new MeshBVH(g)
    const ray = new Ray()
    const a = new Vector3(); const b = new Vector3()
    segmentClear = (fx, fy, fz, tx, ty, tz) => {
      a.set(fx, fy, fz); b.set(tx, ty, tz)
      const len = a.distanceTo(b)
      if (len < 1e-9) return true
      ray.origin.copy(a)
      ray.direction.copy(b).sub(a).divideScalar(len)
      return bvh.raycastFirst(ray, DoubleSide, 0, len * 0.999) === null
    }
  }

  const result = computeBoneHeatWeights({
    positions: welded.positions,
    triangles: welded.triangles,
    bones: req.bones,
    segmentClear,
    onProgress
  })

  const perMesh = welded.vertexMaps.map(map => {
    const n = map.length
    const indices = new Uint16Array(n * 4)
    const weights = new Float32Array(n * 4)
    for (let i = 0; i < n; i++) {
      const w = map[i]
      for (let s = 0; s < 4; s++) {
        indices[i * 4 + s] = result.indices[w * 4 + s]
        weights[i * 4 + s] = result.weights[w * 4 + s]
      }
    }
    return { indices, weights }
  })
  return { perMesh, stats: result.stats }
}
