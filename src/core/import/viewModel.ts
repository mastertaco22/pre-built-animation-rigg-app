import { Box3, Vector3, type AnimationClip, type BufferGeometry, type Material, type Mesh, type Object3D, type Texture } from 'three'
import { ImportError } from './errors'
import { readModel, type ImportFormat, type ImportSource } from './ModelImporter'

/** What the viewer lists about a file. */
export interface ModelFacts {
  format: ImportFormat
  triangles: number
  vertices: number
  materials: number
  textures: number
  /** Largest texture, in pixels ("2048 × 2048"), when there is one. */
  textureSize: string | null
  bones: number
  animations: number
  /** Width, height, depth in the file's own units. */
  size: [number, number, number]
}

export interface ViewedModel {
  root: Object3D
  clips: AnimationClip[]
  /** Read again after `onTextures`: separate texture files have no size before that. */
  facts: () => ModelFacts
  warnings: string[]
  /** Frees the model's graphics memory. */
  dispose: () => void
}

/** Opens a file to look at it: nothing is changed, its skeleton stays. */
export async function openForViewing (sources: ImportSource[], onTextures?: () => void): Promise<ViewedModel> {
  const { root, clips, format, warnings } = await readModel(sources, onTextures)
  const { geometries, materials, textures } = parts(root)
  if (geometries.size === 0) throw new ImportError('No 3D mesh was found in this file.', 'The file loaded, but it only contains empty nodes, cameras, lights or lines.')
  let triangles = 0; let vertices = 0; let bones = 0
  root.traverse(o => {
    if ((o as any).isBone === true) bones++
    const g = (o as Mesh).isMesh ? (o as Mesh).geometry : undefined
    const count = g?.getAttribute('position')?.count
    if (g === undefined || count === undefined) return
    vertices += count
    triangles += Math.round((g.index?.count ?? count) / 3)
  })
  root.updateMatrixWorld(true)
  const size = new Box3().setFromObject(root).getSize(new Vector3())
  return {
    root,
    clips,
    warnings,
    facts: () => ({
      format, triangles, vertices, bones, animations: clips.length, materials: materials.size, textures: textures.size,
      textureSize: largestTexture(textures), size: [size.x, size.y, size.z]
    }),
    dispose: () => {
      const all = parts(root)
      all.geometries.forEach(g => g.dispose())
      all.materials.forEach(m => m.dispose())
      all.textures.forEach(t => { t.dispose(); (t.image as Partial<ImageBitmap> | null)?.close?.() })
    }
  }
}

function largestTexture (textures: Set<Texture>): string | null {
  let w = 0; let h = 0
  for (const t of textures) {
    const i = t.image as { width?: number, height?: number } | null
    if ((i?.width ?? 0) * (i?.height ?? 0) > w * h) { w = i!.width!; h = i!.height! }
  }
  return w > 0 ? `${w} × ${h}` : null
}

function parts (root: Object3D): { geometries: Set<BufferGeometry>, materials: Set<Material>, textures: Set<Texture> } {
  const geometries = new Set<BufferGeometry>(); const materials = new Set<Material>(); const textures = new Set<Texture>()
  root.traverse(o => {
    const m = o as Mesh
    if (!m.isMesh) return
    geometries.add(m.geometry)
    for (const mat of Array.isArray(m.material) ? m.material : [m.material]) {
      if (mat == null) continue
      materials.add(mat)
      for (const v of Object.values(mat)) if ((v as Texture | null)?.isTexture) textures.add(v as Texture)
    }
  })
  return { geometries, materials, textures }
}
