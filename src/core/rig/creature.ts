import { Float32BufferAttribute, Group, Matrix4, SkinnedMesh, Uint16BufferAttribute, type Mesh } from 'three'
import type { RigData } from './types'
import { createSkeleton, type BuiltSkeleton } from './skeleton'

export interface SkinData {
  indices: Uint16Array
  weights: Float32Array
}

export interface SkinnedCreature {
  root: Group
  meshes: SkinnedMesh[]
  skeleton: BuiltSkeleton
}

/**
 * Assembles a skinned creature from static creature-space meshes, rig data and skin weights.
 * Used both by the viewport and by the exporter, so what you preview is what you export.
 *
 *   <name> (Group)
 *     ├─ root (Bone) ─ hips ─ ...
 *     └─ <mesh> (SkinnedMesh, bound with an identity bind matrix)
 */
export function buildSkinnedCreature (meshes: Mesh[], rig: RigData, skins: SkinData[], name = 'Creature'): SkinnedCreature {
  if (skins.length !== meshes.length) throw new Error('Skin data does not match the meshes.')
  const skeleton = createSkeleton(rig)
  const root = new Group()
  root.name = name
  root.add(skeleton.root)
  root.updateMatrixWorld(true)
  const skinned = meshes.map((m, i) => {
    const g = m.geometry.clone()
    const count = g.getAttribute('position').count
    if (skins[i].indices.length !== count * 4) throw new Error(`Skin data for "${m.name}" has the wrong size.`)
    g.setAttribute('skinIndex', new Uint16BufferAttribute(skins[i].indices, 4))
    g.setAttribute('skinWeight', new Float32BufferAttribute(skins[i].weights, 4))
    const sm = new SkinnedMesh(g, m.material)
    sm.name = m.name
    sm.castShadow = true
    sm.receiveShadow = true
    sm.frustumCulled = false
    root.add(sm)
    sm.bind(skeleton.skeleton, new Matrix4())
    return sm
  })
  return { root, meshes: skinned, skeleton }
}
