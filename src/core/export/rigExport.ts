import { PropertyBinding, SkinnedMesh, type Mesh, type Texture } from 'three'
import { GLTFExporter } from 'three/examples/jsm/exporters/GLTFExporter.js'
import { FBXLoader } from 'three/examples/jsm/loaders/FBXLoader.js'
import JSZip from 'jszip'
import type { RigData } from '../rig/types'
import { buildSkinnedCreature, type SkinData } from '../rig/creature'
import { readGlb, writeGlb } from './glb'
import { inspectGlb, type GlbReport } from './glbInspect'
import { exportFbx, type FbxTextureBytes } from './fbx/fbxExport'
import { sanitizeName } from '../import/prepareModel'

export type ExportFormat = 'glb' | 'gltf' | 'fbx'
export type BoneNaming = 'default' | 'mixamo'

export const FORMAT_INFO: Record<ExportFormat, { label: string, ext: string, hint: string }> = {
  glb: { label: 'GLB', ext: 'glb', hint: 'One file with textures. Godot, Unity (with glTFast), three.js, Blender.' },
  fbx: { label: 'FBX', ext: 'fbx', hint: 'Unity, Unreal, Blender, Maya. Textures embedded.' },
  gltf: { label: 'glTF (ZIP)', ext: 'zip', hint: '.gltf + .bin + texture images in a ZIP.' }
}

export class RigExportError extends Error {}

export interface RigExportInput {
  name: string
  meshes: Mesh[]
  rig: RigData
  skins: SkinData[]
  format: ExportFormat
  naming?: BoneNaming
  /** Encodes a texture for FBX embedding (browser only; skipped when absent). */
  textureBytes?: (tex: Texture) => Promise<FbxTextureBytes | null>
}

export interface RigExportResult {
  fileName: string
  data: Uint8Array
  /** What was checked before the file was handed over. */
  summary: { bones: number, meshes: number, vertices: number, format: ExportFormat }
  report?: GlbReport
}

/** Mixamo bone names for the humanoid skeleton (the root bone is dropped: Hips is the top). */
const MIXAMO: Record<string, string> = {
  hips: 'Hips', spine: 'Spine', chest: 'Spine1', neck: 'Neck', head: 'Head',
  shoulder_l: 'LeftShoulder', arm_l_upper: 'LeftArm', arm_l_lower: 'LeftForeArm', arm_l_hand: 'LeftHand',
  shoulder_r: 'RightShoulder', arm_r_upper: 'RightArm', arm_r_lower: 'RightForeArm', arm_r_hand: 'RightHand',
  leg_l_upper: 'LeftUpLeg', leg_l_lower: 'LeftLeg', leg_l_foot: 'LeftFoot', leg_l_toes: 'LeftToeBase',
  leg_r_upper: 'RightUpLeg', leg_r_lower: 'RightLeg', leg_r_foot: 'RightFoot', leg_r_toes: 'RightToeBase'
}

/** Whether Mixamo-style names can be applied to this rig. */
export function mixamoAvailable (rig: RigData): boolean {
  return rig.templateId === 'humanoid' && rig.bones.every(b => b.name === 'root' || MIXAMO[b.name] !== undefined)
}

/**
 * Applies a naming convention. Mixamo naming also removes the non-deforming root bone (Mixamo
 * rigs start at the hips), shifting the skin's bone indices to match.
 */
export function prepareRig (rig: RigData, skins: SkinData[], naming: BoneNaming): { rig: RigData, skins: SkinData[] } {
  if (naming === 'default') return { rig, skins }
  if (!mixamoAvailable(rig)) throw new RigExportError('Mixamo bone names are only available for the Humanoid skeleton.')
  const rootIdx = rig.bones.findIndex(b => b.parent < 0)
  const root = rig.bones[rootIdx]
  const keep = root.deform || rig.bones.filter(b => b.parent === rootIdx).length !== 1
  const map = rig.bones.map((_, i) => (keep ? i : i < rootIdx ? i : i === rootIdx ? -1 : i - 1))
  const bones = rig.bones.filter((_, i) => keep || i !== rootIdx).map(b => ({
    ...b,
    name: b.name === 'root' ? 'mixamorig:Root' : `mixamorig:${MIXAMO[b.name]}`,
    parent: b.parent < 0 ? -1 : map[b.parent]
  }))
  const out = skins.map(s => {
    const indices = new Uint16Array(s.indices.length)
    for (let i = 0; i < s.indices.length; i++) {
      const m = map[s.indices[i]]
      if (m < 0 && s.weights[i] > 0) throw new RigExportError('The root bone has skin weights and cannot be removed.')
      indices[i] = Math.max(0, m)
    }
    return { indices, weights: s.weights }
  })
  return { rig: { ...rig, bones }, skins: out }
}

async function gltfJson (o: RigExportInput, rig: RigData, skins: SkinData[], binary: boolean): Promise<ArrayBuffer | Record<string, any>> {
  const creature = buildSkinnedCreature(o.meshes, rig, skins, sanitizeName(o.name))
  creature.skeleton.skeleton.pose()
  try {
    return await new GLTFExporter().parseAsync(creature.root, { binary, onlyVisible: false, trs: true }) as ArrayBuffer | Record<string, any>
  } catch (e) {
    throw new RigExportError(`The glTF writer failed: ${(e as Error).message}`)
  }
}

function decodeDataUri (uri: string): { mime: string, bytes: Uint8Array } {
  const m = /^data:([^;,]*)(;base64)?,(.*)$/s.exec(uri)
  if (m === null) throw new RigExportError('Unexpected resource in the glTF output.')
  const raw = m[2] !== undefined ? atob(m[3]) : decodeURIComponent(m[3])
  const bytes = new Uint8Array(raw.length)
  for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i)
  return { mime: m[1], bytes }
}

/** Checks a written FBX by reading it back with an independent parser (three.js FBXLoader). */
function verifyFbx (data: Uint8Array, rig: RigData, meshes: number): void {
  let scene
  try {
    scene = new FBXLoader().parse(data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) as ArrayBuffer, '')
  } catch (e) {
    throw new RigExportError(`The FBX file could not be read back: ${(e as Error).message}`)
  }
  const skinned: SkinnedMesh[] = []
  scene.traverse(o => { if ((o as SkinnedMesh).isSkinnedMesh) skinned.push(o as SkinnedMesh) })
  if (skinned.length !== meshes) throw new RigExportError(`Expected ${meshes} skinned mesh(es) in the FBX, found ${skinned.length}.`)
  const names = new Set<string>()
  scene.traverse(o => { if ((o as any).isBone) names.add(o.name) })
  // three.js strips characters such as ':' from node names when loading, so compare sanitized names.
  const missing = rig.bones.filter(b => !names.has(PropertyBinding.sanitizeNodeName(b.name)))
  if (missing.length > 0) throw new RigExportError(`Bones missing from the FBX: ${missing.map(b => b.name).join(', ')}`)
}

/**
 * Exports a rigged (not animated) character. Every file is checked before it is returned:
 * GLB/glTF with the structural glTF inspector, FBX by parsing it back.
 */
export async function exportRig (o: RigExportInput): Promise<RigExportResult> {
  const base = sanitizeName(o.name)
  const { rig, skins } = prepareRig(o.rig, o.skins, o.naming ?? 'default')
  const vertices = o.meshes.reduce((a, m) => a + m.geometry.getAttribute('position').count, 0)
  const summary = { bones: rig.bones.length, meshes: o.meshes.length, vertices, format: o.format }

  if (o.format === 'glb') {
    const out = await gltfJson(o, rig, skins, true)
    if (!(out instanceof ArrayBuffer)) throw new RigExportError('The GLB writer did not produce binary data.')
    const parts = readGlb(out)
    parts.json.asset = { ...parts.json.asset, generator: 'Creature Auto Rigger (three.js GLTFExporter)' }
    const data = writeGlb(parts.json, parts.bin !== null ? new Uint8Array(parts.bin) : null)
    const report = inspectGlb(data)
    if (!report.ok) throw new RigExportError(`The file failed validation: ${report.errors.join(' ')}`)
    return { fileName: `${base}.glb`, data: new Uint8Array(data), summary, report }
  }

  if (o.format === 'gltf') {
    // Write a GLB first to validate exactly the same data, then the separate-files version.
    const glb = await gltfJson(o, rig, skins, true)
    if (!(glb instanceof ArrayBuffer)) throw new RigExportError('The glTF writer did not produce data.')
    const report = inspectGlb(glb)
    if (!report.ok) throw new RigExportError(`The file failed validation: ${report.errors.join(' ')}`)
    const json = await gltfJson(o, rig, skins, false) as Record<string, any>
    json.asset = { ...json.asset, generator: 'Creature Auto Rigger (three.js GLTFExporter)' }
    const zip = new JSZip()
    ;(json.buffers ?? []).forEach((b: any, i: number) => {
      if (typeof b.uri === 'string' && b.uri.startsWith('data:')) {
        const name = i === 0 ? `${base}.bin` : `${base}_${i}.bin`
        zip.file(name, decodeDataUri(b.uri).bytes)
        b.uri = name
      }
    })
    ;(json.images ?? []).forEach((img: any, i: number) => {
      if (typeof img.uri === 'string' && img.uri.startsWith('data:')) {
        const { mime, bytes } = decodeDataUri(img.uri)
        const ext = mime.includes('jpeg') ? 'jpg' : mime.includes('webp') ? 'webp' : 'png'
        const name = `${base}_texture${i}.${ext}`
        zip.file(name, bytes)
        img.uri = name
      }
    })
    zip.file(`${base}.gltf`, JSON.stringify(json, null, 1))
    const data = await zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' })
    return { fileName: `${base}_gltf.zip`, data, summary, report }
  }

  const data = await exportFbx({ name: base, meshes: o.meshes, rig, skins, textureBytes: o.textureBytes })
  verifyFbx(data, rig, o.meshes.length)
  return { fileName: `${base}.fbx`, data, summary }
}
