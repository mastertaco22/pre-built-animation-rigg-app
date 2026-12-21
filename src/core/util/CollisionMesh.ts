import { BufferAttribute, BufferGeometry, DoubleSide, Ray, Vector3, type Mesh } from 'three'
import { MeshBVH } from 'three-mesh-bvh'
import { weldMeshes, type WeldedMesh } from './weld'
import type { Vec3 } from '../types'

export interface Hit { distance: number, point: Vector3, frontFace: boolean }

/**
 * A single welded, BVH-accelerated copy of the creature's surface in creature space.
 * Used for: snapping markers to the inside of the body, centering joints, and the
 * visibility test of the automatic skinning.
 */
export class CollisionMesh {
  readonly welded: WeldedMesh
  readonly geometry: BufferGeometry
  readonly bvh: MeshBVH
  readonly diag: number

  constructor (meshes: Mesh[]) {
    const inputs = meshes.map(m => {
      m.updateMatrixWorld(true)
      const g = m.geometry
      const pos = g.getAttribute('position')
      const arr = new Float32Array(pos.count * 3)
      const v = new Vector3()
      for (let i = 0; i < pos.count; i++) {
        v.fromBufferAttribute(pos as BufferAttribute, i).applyMatrix4(m.matrixWorld)
        arr[i * 3] = v.x; arr[i * 3 + 1] = v.y; arr[i * 3 + 2] = v.z
      }
      return { positions: arr, index: g.index !== null ? (g.index.array as ArrayLike<number>) : null }
    })
    this.welded = weldMeshes(inputs)
    this.geometry = CollisionMesh.geometryFromWeld(this.welded)
    this.bvh = new MeshBVH(this.geometry)
    this.geometry.computeBoundingBox()
    const bb = this.geometry.boundingBox!
    this.diag = bb.min.distanceTo(bb.max) || 1
  }

  static geometryFromWeld (w: WeldedMesh): BufferGeometry {
    const g = new BufferGeometry()
    g.setAttribute('position', new BufferAttribute(w.positions, 3))
    g.setIndex(new BufferAttribute(w.triangles, 1))
    return g
  }

  /** All hits along a ray, sorted by distance. */
  raycastAll (origin: Vector3, dir: Vector3, far = Infinity): Hit[] {
    const ray = new Ray(origin.clone(), dir.clone().normalize())
    const hits = this.bvh.raycast(ray, DoubleSide, 0, far)
    return hits
      .map(h => ({
        distance: h.distance,
        point: h.point.clone(),
        frontFace: h.face != null ? h.face.normal.dot(ray.direction) < 0 : true
      }))
      .sort((a, b) => a.distance - b.distance)
  }

  /** True when the straight segment a→b does not cross the surface. */
  segmentClear (a: Vector3, b: Vector3, startSkip = 0): boolean {
    const dir = b.clone().sub(a)
    const len = dir.length()
    if (len < 1e-9) return true
    dir.divideScalar(len)
    const ray = new Ray(a.clone(), dir)
    const near = Math.min(startSkip, len * 0.5)
    const hit = this.bvh.raycastFirst(ray, DoubleSide, near, len * 0.999)
    return hit === null
  }

  /**
   * Center of the body "slab" a camera ray passes through: the midpoint between where the
   * ray enters the surface and where it leaves again. Returns null when the ray misses.
   */
  slabCenterAlongRay (origin: Vector3, dir: Vector3): Vector3 | null {
    const hits = this.raycastAll(origin, dir)
    if (hits.length === 0) return null
    const enter = hits[0]
    // The exit is the next hit; with doubled/inner shells pick the next back-facing hit if present.
    let exit = hits.find((h, i) => i > 0 && !h.frontFace) ?? hits[1]
    if (exit === undefined) return enter.point.clone()
    // Avoid absurdly deep slabs when the ray grazes a long body part.
    if (exit.distance - enter.distance > this.diag * 0.6) exit = hits[1] ?? exit
    return enter.point.clone().add(exit.point).multiplyScalar(0.5)
  }

  /**
   * Moves a point along an axis so it sits midway between the surface on both sides.
   * If the point is outside the body along that line, it is moved into the nearest
   * enclosed interval. Returns the point unchanged if the line misses the mesh.
   */
  centerAlongAxis (p: Vec3 | Vector3, axis: Vec3): Vector3 {
    const point = Array.isArray(p) ? new Vector3(...p) : p.clone()
    const dir = new Vector3(...axis).normalize()
    const start = point.clone().addScaledVector(dir, -this.diag * 2)
    const hits = this.raycastAll(start, dir, this.diag * 4)
    if (hits.length < 2) return point
    const t0 = this.diag * 2 // parameter of `point` along the line
    // Build intervals from consecutive hit pairs.
    let best: [number, number] | null = null
    let bestScore = Infinity
    for (let i = 0; i + 1 < hits.length; i++) {
      const a = hits[i].distance
      const b = hits[i + 1].distance
      if (b - a < 1e-6) continue
      // Prefer intervals that look like "inside" (enter front face, leave back face).
      const inside = hits[i].frontFace && !hits[i + 1].frontFace
      const contains = t0 >= a && t0 <= b
      const gap = contains ? 0 : Math.min(Math.abs(t0 - a), Math.abs(t0 - b))
      const score = gap + (inside ? 0 : this.diag * 0.05) + (contains ? -this.diag : 0)
      if (score < bestScore) { bestScore = score; best = [a, b] }
    }
    if (best === null) return point
    const mid = (best[0] + best[1]) / 2
    return start.addScaledVector(dir, mid)
  }

  /** Distance from p to the surface along +/- axis (thickness of the body there). */
  thicknessAlong (p: Vec3, axis: Vec3): number {
    const c = this.centerAlongAxis(p, axis)
    const dir = new Vector3(...axis).normalize()
    const fwd = this.raycastAll(c, dir)
    const back = this.raycastAll(c, dir.clone().negate())
    if (fwd.length === 0 || back.length === 0) return 0
    return fwd[0].distance + back[0].distance
  }
}
