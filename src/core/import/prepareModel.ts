import {
  Box3, BufferAttribute, BufferGeometry, Euler, Group, MathUtils, Matrix3, Matrix4, Mesh,
  MeshStandardMaterial, Quaternion, Vector3, type Material, type Object3D, type SkinnedMesh
} from 'three'
import type { ModelTransform, Vec3 } from '../types'
import { ImportError } from './errors'

export interface ModelStats {
  meshes: number
  vertices: number
  triangles: number
  materials: number
  textures: number
  hadSkeleton: boolean
}

export interface PreparedModel {
  /**
   * Static meshes whose geometry is baked into the model's own space (no node
   * transforms, no previous skinning). These are the "source" meshes; the
   * user's orientation transform is applied on top with {@link bakeTransform}.
   */
  meshes: Mesh[]
  stats: ModelStats
  warnings: string[]
}

/**
 * Flattens an imported scene into a list of static meshes in model space.
 * - Node transforms are baked into the vertex data.
 * - Already-skinned meshes are frozen in their bind pose and their old skin data removed
 *   (the app builds a brand new rig).
 * - Morph targets are removed (not supported by the rigging pipeline).
 */
export function prepareModel (root: Object3D): PreparedModel {
  root.updateMatrixWorld(true)
  const meshes: Mesh[] = []
  const warnings: string[] = []
  const materials = new Set<Material>()
  const textures = new Set<unknown>()
  let hadSkeleton = false
  let hadMorphs = false
  let skippedOther = 0
  let index = 0

  root.traverse(obj => {
    const anyObj = obj as any
    if (anyObj.isMesh !== true) {
      if (anyObj.isLine === true || anyObj.isPoints === true) skippedOther++
      return
    }
    const src = obj as Mesh
    const srcGeom = src.geometry as BufferGeometry
    if (srcGeom?.attributes?.position === undefined) return
    if ((src as any).isInstancedMesh === true) warnings.push(`Instanced mesh "${src.name}" was imported as a single copy.`)

    const geom = new BufferGeometry()
    for (const name of Object.keys(srcGeom.attributes)) {
      if (name === 'skinIndex' || name === 'skinWeight') continue
      const attr = srcGeom.getAttribute(name)
      geom.setAttribute(name, floatAttribute(attr as any))
    }
    if (srcGeom.index !== null) geom.setIndex(cloneAttribute(srcGeom.index as any))
    for (const g of srcGeom.groups) geom.addGroup(g.start, g.count, g.materialIndex)
    if (Object.keys(srcGeom.morphAttributes).length > 0) hadMorphs = true

    if ((src as any).isSkinnedMesh === true) {
      hadSkeleton = true
      bakeSkinnedPose(src as SkinnedMesh, geom)
    }
    const m = src.matrixWorld
    geom.applyMatrix4(m)
    if (m.determinant() < 0) flipWinding(geom)
    if (geom.getAttribute('normal') === undefined) geom.computeVertexNormals()
    geom.computeBoundingBox()
    geom.computeBoundingSphere()

    const mats = Array.isArray(src.material) ? src.material : [src.material]
    for (const mat of mats) {
      if (mat === undefined || mat === null) continue
      materials.add(mat)
      for (const key of ['map', 'normalMap', 'roughnessMap', 'metalnessMap', 'emissiveMap', 'aoMap']) {
        const tex = (mat as any)[key]
        if (tex !== null && tex !== undefined) textures.add(tex)
      }
      // Skinned materials from older three versions may carry flags; make sure nothing leaks.
      if ((mat as any).morphTargets === true) (mat as any).morphTargets = false
    }
    const material = (src.material as Material | Material[] | undefined) ?? new MeshStandardMaterial({ color: 0xb0b0c0 })
    const mesh = new Mesh(geom, material)
    mesh.name = sanitizeName(src.name !== '' ? src.name : `Mesh_${index}`)
    mesh.castShadow = true
    mesh.receiveShadow = true
    meshes.push(mesh)
    index++
  })

  if (meshes.length === 0) {
    throw new ImportError('No 3D mesh was found in this file.', 'The file loaded, but it only contains empty nodes, cameras, lights or lines.')
  }
  if (hadSkeleton) warnings.push("The model's existing skeleton was removed; the new rig replaces it.")
  if (hadMorphs) warnings.push('Morph targets / blend shapes were removed (not supported yet).')
  if (skippedOther > 0) warnings.push(`${skippedOther} line/point object(s) were ignored.`)

  let vertices = 0
  let triangles = 0
  for (const m of meshes) {
    const g = m.geometry
    vertices += g.attributes.position.count
    triangles += (g.index !== null ? g.index.count : g.attributes.position.count) / 3
  }
  if (vertices > 150000) warnings.push(`High vertex count (${vertices.toLocaleString()}). Automatic skinning may take a while.`)

  return {
    meshes,
    stats: {
      meshes: meshes.length,
      vertices,
      triangles: Math.round(triangles),
      materials: materials.size,
      textures: textures.size,
      hadSkeleton
    },
    warnings
  }
}

/**
 * Copies a vertex attribute as plain 32-bit floats. Quantized files (KHR_mesh_quantization,
 * meshopt) store positions, normals and UVs as normalized integers; everything downstream
 * (transform baking, detection, skinning, export) expects real coordinates.
 */
function floatAttribute (attr: BufferAttribute): BufferAttribute {
  const n = attr.count
  const size = attr.itemSize
  const out = new Float32Array(n * size)
  for (let i = 0; i < n; i++) {
    out[i * size] = attr.getX(i)
    if (size > 1) out[i * size + 1] = attr.getY(i)
    if (size > 2) out[i * size + 2] = attr.getZ(i)
    if (size > 3) out[i * size + 3] = attr.getW(i)
  }
  return new BufferAttribute(out, size, false)
}

function cloneAttribute (attr: BufferAttribute): BufferAttribute {
  // Interleaved attributes are de-interleaved so the geometry is self-contained.
  const anyAttr = attr as any
  if (anyAttr.isInterleavedBufferAttribute === true) {
    const count = attr.count
    const size = attr.itemSize
    const ctor = (anyAttr.array as any).constructor
    const out = new ctor(count * size)
    for (let i = 0; i < count; i++) {
      for (let c = 0; c < size; c++) out[i * size + c] = attr.getComponent(i, c)
    }
    return new BufferAttribute(out, size, attr.normalized)
  }
  return attr.clone()
}

function bakeSkinnedPose (mesh: SkinnedMesh, geom: BufferGeometry): void {
  const srcGeom = mesh.geometry
  if (srcGeom.getAttribute('skinIndex') === undefined || mesh.skeleton === undefined) return
  // Use the bone transforms stored in the file (the pose every viewer shows), not
  // skeleton.pose(): that rebuilds bones from the inverse bind matrices, which in quantized
  // files (glTF-Transform) also carry the vertex dequantization, so it would cancel it out.
  mesh.updateMatrixWorld(true)
  mesh.skeleton.bones.forEach(b => b.updateMatrixWorld(true))
  mesh.skeleton.update()
  const pos = geom.getAttribute('position') as BufferAttribute
  const v = new Vector3()
  for (let i = 0; i < pos.count; i++) {
    v.fromBufferAttribute(srcGeom.getAttribute('position') as BufferAttribute, i)
    mesh.applyBoneTransform(i, v)
    pos.setXYZ(i, v.x, v.y, v.z)
  }
  pos.needsUpdate = true
}

function flipWinding (geom: BufferGeometry): void {
  if (geom.index !== null) {
    const idx = geom.index
    for (let i = 0; i < idx.count; i += 3) {
      const b = idx.getX(i + 1)
      idx.setX(i + 1, idx.getX(i + 2))
      idx.setX(i + 2, b)
    }
    idx.needsUpdate = true
  } else {
    for (const name of Object.keys(geom.attributes)) {
      const a = geom.getAttribute(name) as BufferAttribute
      for (let i = 0; i < a.count; i += 3) {
        for (let c = 0; c < a.itemSize; c++) {
          const t = a.getComponent(i + 1, c)
          a.setComponent(i + 1, c, a.getComponent(i + 2, c))
          a.setComponent(i + 2, c, t)
        }
      }
      a.needsUpdate = true
    }
  }
}

export function sanitizeName (name: string): string {
  // Dots, slashes and brackets break three.js PropertyBinding track names and some engines.
  const s = name.replace(/[^A-Za-z0-9_-]+/g, '_').replace(/^_+|_+$/g, '')
  return s === '' ? 'Unnamed' : s
}

export function computeBounds (meshes: Mesh[]): Box3 {
  const box = new Box3()
  for (const m of meshes) {
    m.geometry.computeBoundingBox()
    const b = m.geometry.boundingBox!.clone().applyMatrix4(m.matrixWorld)
    box.union(b)
  }
  return box
}

/** Matrix for the user's orientation transform (scale -> rotate -> yaw -> translate). */
export function transformMatrix (t: ModelTransform): Matrix4 {
  const r = new Euler(
    MathUtils.degToRad(t.rotation[0]),
    MathUtils.degToRad(t.rotation[1]),
    MathUtils.degToRad(t.rotation[2]),
    'XYZ'
  )
  const q = new Quaternion().setFromEuler(r)
  const yaw = new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), MathUtils.degToRad(t.forwardYaw))
  q.premultiply(yaw)
  return new Matrix4().compose(new Vector3(...t.offset), q, new Vector3(t.scale, t.scale, t.scale))
}

/**
 * Applies the user's transform to the source meshes and returns new meshes in creature
 * space. Materials are shared with the source meshes (never duplicated).
 */
export function bakeTransform (source: Mesh[], t: ModelTransform): Mesh[] {
  const m = transformMatrix(t)
  const flip = m.determinant() < 0
  return source.map(src => {
    const g = src.geometry.clone()
    g.applyMatrix4(m)
    if (flip) flipWinding(g)
    g.computeBoundingBox()
    g.computeBoundingSphere()
    const mesh = new Mesh(g, src.material)
    mesh.name = src.name
    mesh.castShadow = true
    mesh.receiveShadow = true
    return mesh
  })
}

/**
 * Computes the offset that puts the model's footprint center at x = z = 0 and its
 * lowest point on the ground (y = 0), given the rest of the transform.
 */
export function centeringOffset (source: Mesh[], t: ModelTransform): Vec3 {
  const noOffset = { ...t, offset: [0, 0, 0] as Vec3 }
  const m = transformMatrix(noOffset)
  const box = new Box3()
  const v = new Vector3()
  for (const mesh of source) {
    const pos = mesh.geometry.getAttribute('position')
    for (let i = 0; i < pos.count; i++) {
      v.fromBufferAttribute(pos as BufferAttribute, i).applyMatrix4(m)
      box.expandByPoint(v)
    }
  }
  const c = box.getCenter(new Vector3())
  return [-c.x, -box.min.y, -c.z]
}

/** Scale that makes the model's largest dimension equal `target` units. */
export function fitScale (source: Mesh[], target = 1.5): number {
  const box = computeBounds(source)
  const size = box.getSize(new Vector3())
  const maxDim = Math.max(size.x, size.y, size.z)
  if (maxDim <= 0) return 1
  return target / maxDim
}

export function normalMatrixOf (m: Matrix4): Matrix3 {
  return new Matrix3().getNormalMatrix(m)
}

/** Groups meshes under a single parent for display. */
export function groupMeshes (meshes: Mesh[], name = 'Creature'): Group {
  const g = new Group()
  g.name = name
  meshes.forEach(m => g.add(m))
  return g
}
