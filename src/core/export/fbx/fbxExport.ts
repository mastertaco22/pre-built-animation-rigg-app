import { Color, Euler, Matrix4, Vector3, type BufferAttribute, type Material, type Mesh, type Texture } from 'three'
import type { RigData } from '../../rig/types'
import type { SkinData } from '../../rig/creature'
import { createSkeleton } from '../../rig/skeleton'
import { node, nameClass, encodeFbx, I, L, D, S, R, Ad, Ai, C, FILE_ID, CREATION_TIME, type FbxNode, type FbxProp, type Deflate, canDeflate, platformDeflate } from './encode'

/**
 * Writes a rigged character as a binary FBX 7.4 file: mesh(es) with normals, UVs and materials,
 * a LimbNode skeleton, a Skin deformer with one Cluster per bone, and a BindPose.
 * Units: meters (UnitScaleFactor 100 = 100 cm per unit), Y up, character facing +Z.
 */

export interface FbxTextureBytes { data: Uint8Array, fileName: string }

export interface FbxExportOptions {
  name: string
  meshes: Mesh[]
  rig: RigData
  skins: SkinData[]
  /** Bone names to write (defaults to the rig's names). */
  boneNames?: string[]
  /** Encodes a material texture for embedding (null: texture is skipped). */
  textureBytes?: (tex: Texture) => Promise<FbxTextureBytes | null>
  /**
   * Whether a mesh's UVs use glTF's top-left origin (flip V for FBX's bottom-left origin).
   * Defaults to: textures with flipY === false (glTF) are flipped.
   */
  flipV?: (mesh: Mesh) => boolean
  deflate?: Deflate | null
}

let nextId = 0
function uid (): bigint { nextId++; return BigInt(2000000000 + nextId) }

/** Properties70 entry. */
function P (name: string, type: string, type2: string, flags: string, ...values: FbxProp[]): FbxNode {
  return node('P', [S(name), S(type), S(type2), S(flags), ...values])
}
const P_int = (n: string, v: number): FbxNode => P(n, 'int', 'Integer', '', I(v))
const P_enum = (n: string, v: number): FbxNode => P(n, 'enum', '', '', I(v))
const P_double = (n: string, v: number): FbxNode => P(n, 'double', 'Number', '', D(v))
const P_number = (n: string, v: number): FbxNode => P(n, 'Number', '', 'A', D(v))
const P_color = (n: string, c: [number, number, number]): FbxNode => P(n, 'Color', '', 'A', D(c[0]), D(c[1]), D(c[2]))
const P_string = (n: string, v: string): FbxNode => P(n, 'KString', '', '', S(v))

function props70 (...ps: FbxNode[]): FbxNode { return node('Properties70', [], ps) }

/** FBX's default rotation order eEulerXYZ is R = Rz·Ry·Rx, which three.js calls 'ZYX'. */
function fbxEulerDegrees (m: Matrix4): [number, number, number] {
  const e = new Euler().setFromRotationMatrix(m, 'ZYX')
  const k = 180 / Math.PI
  return [e.x * k, e.y * k, e.z * k]
}

function matrixArray (m: Matrix4): number[] { return Array.from(m.elements) }

function materialList (mesh: Mesh): Material[] {
  return Array.isArray(mesh.material) ? mesh.material : [mesh.material]
}

function baseColor (m: Material): [number, number, number] {
  const c = (m as any).color
  return c instanceof Color ? [c.r, c.g, c.b] : [0.8, 0.8, 0.8]
}

export async function exportFbx (o: FbxExportOptions): Promise<Uint8Array> {
  nextId = 0
  if (o.skins.length !== o.meshes.length) throw new Error('Skin data does not match the meshes.')
  const names = o.boneNames ?? o.rig.bones.map(b => b.name)
  const built = createSkeleton(o.rig)
  built.root.updateMatrixWorld(true)
  const objects: FbxNode[] = []
  const conns: FbxNode[] = []
  const OO = (child: bigint, parent: bigint | number): void => { conns.push(node('C', [S('OO'), L(child), L(parent)])) }
  const OP = (child: bigint, parent: bigint, prop: string): void => { conns.push(node('C', [S('OP'), L(child), L(parent), S(prop)])) }
  const counts = { Model: 0, NodeAttribute: 0, Geometry: 0, Material: 0, Texture: 0, Video: 0, Deformer: 0, Pose: 0 }

  const modelProps = (t: [number, number, number], r: [number, number, number]): FbxNode => props70(
    P('Lcl Translation', 'Lcl Translation', '', 'A', D(t[0]), D(t[1]), D(t[2])),
    P('Lcl Rotation', 'Lcl Rotation', '', 'A', D(r[0]), D(r[1]), D(r[2])),
    P('Lcl Scaling', 'Lcl Scaling', '', 'A', D(1), D(1), D(1)),
    P_int('DefaultAttributeIndex', 0),
    P_enum('InheritType', 1)
  )
  const model = (id: bigint, name: string, type: string, t: [number, number, number], r: [number, number, number]): FbxNode => {
    counts.Model++
    return node('Model', [L(id), S(nameClass(name, 'Model')), S(type)], [
      node('Version', [I(232)]),
      modelProps(t, r),
      node('Shading', [C(true)]),
      node('Culling', [S('CullingOff')])
    ])
  }

  // ---- Skeleton: an "Armature" null with the bones under it.
  const armatureId = uid()
  objects.push(model(armatureId, `${o.name}_Rig`, 'Null', [0, 0, 0], [0, 0, 0]))
  counts.NodeAttribute++
  const armAttr = uid()
  objects.push(node('NodeAttribute', [L(armAttr), S(nameClass(`${o.name}_Rig`, 'NodeAttribute')), S('Null')], [node('TypeFlags', [S('Null')])]))
  OO(armAttr, armatureId)
  OO(armatureId, 0)

  const boneIds = built.bones.map(() => uid())
  const boneWorld = built.bones.map(b => b.matrixWorld.clone())
  const size = Math.max(...o.rig.bones.map(b => Math.hypot(...b.head)), 1e-3)
  built.bones.forEach((bone, i) => {
    const local = new Matrix4().compose(bone.position, bone.quaternion, new Vector3(1, 1, 1))
    objects.push(model(boneIds[i], names[i], 'LimbNode', [bone.position.x, bone.position.y, bone.position.z], fbxEulerDegrees(local)))
    const attr = uid()
    counts.NodeAttribute++
    objects.push(node('NodeAttribute', [L(attr), S(nameClass(names[i], 'NodeAttribute')), S('LimbNode')], [
      node('TypeFlags', [S('Skeleton')]),
      props70(P_double('Size', size * 2))
    ]))
    OO(attr, boneIds[i])
    const parent = o.rig.bones[i].parent
    OO(boneIds[i], parent >= 0 ? boneIds[parent] : armatureId)
  })

  // ---- Materials (shared between meshes when the same three.js material is reused).
  const materialIds = new Map<Material, bigint>()
  const textureIds = new Map<Texture, bigint>()
  const deflate = o.deflate === undefined ? (canDeflate() ? platformDeflate : null) : o.deflate
  for (const mesh of o.meshes) {
    for (const mat of materialList(mesh)) {
      if (materialIds.has(mat)) continue
      const id = uid()
      materialIds.set(mat, id)
      counts.Material++
      const c = baseColor(mat)
      const opacity = mat.transparent ? (mat.opacity ?? 1) : 1
      objects.push(node('Material', [L(id), S(nameClass(mat.name !== '' ? mat.name : `Material_${counts.Material}`, 'Material')), S('')], [
        node('Version', [I(102)]),
        node('ShadingModel', [S('Phong')]),
        node('MultiLayer', [I(0)]),
        props70(
          P_string('ShadingModel', 'Phong'),
          P_color('DiffuseColor', c),
          P_number('DiffuseFactor', 1),
          P_color('AmbientColor', [0, 0, 0]),
          P_color('SpecularColor', [0.2, 0.2, 0.2]),
          P_number('SpecularFactor', 0.2),
          P_number('Shininess', 20),
          P_number('ShininessExponent', 20),
          P_number('Opacity', opacity),
          P_number('TransparencyFactor', 1 - opacity)
        )
      ]))
      const map = (mat as any).map as Texture | null | undefined
      if (map != null && o.textureBytes !== undefined) {
        let texId = textureIds.get(map)
        if (texId === undefined) {
          const bytes = await o.textureBytes(map)
          if (bytes !== null) {
            texId = uid()
            const vidId = uid()
            textureIds.set(map, texId)
            counts.Texture++; counts.Video++
            objects.push(node('Video', [L(vidId), S(nameClass(bytes.fileName, 'Video')), S('Clip')], [
              node('Type', [S('Clip')]),
              props70(P('Path', 'KString', 'XRefUrl', '', S(bytes.fileName))),
              node('UseMipMap', [I(0)]),
              node('Filename', [S(bytes.fileName)]),
              node('RelativeFilename', [S(bytes.fileName)]),
              node('Content', [R(bytes.data)])
            ]))
            objects.push(node('Texture', [L(texId), S(nameClass(bytes.fileName, 'Texture')), S('')], [
              node('Type', [S('TextureVideoClip')]),
              node('Version', [I(202)]),
              node('TextureName', [S(nameClass(bytes.fileName, 'Texture'))]),
              props70(P_enum('CurrentMappingType', 0), P('UseMaterial', 'bool', '', '', I(1))),
              node('Media', [S(nameClass(bytes.fileName, 'Video'))]),
              node('FileName', [S(bytes.fileName)]),
              node('RelativeFilename', [S(bytes.fileName)])
            ]))
            OO(vidId, texId)
          }
        }
        if (texId !== undefined) OP(texId, id, 'DiffuseColor')
      }
    }
  }

  // ---- Meshes with skin deformers.
  const meshIds: bigint[] = []
  o.meshes.forEach((mesh, mi) => {
    const g = mesh.geometry
    const pos = g.getAttribute('position') as BufferAttribute
    const nor = g.getAttribute('normal') as BufferAttribute | undefined
    const uv = g.getAttribute('uv') as BufferAttribute | undefined
    const count = pos.count
    const index = g.index !== null ? g.index.array : null
    const triCount = (index !== null ? index.length : count) / 3
    const tri = (t: number, k: number): number => (index !== null ? index[t * 3 + k] : t * 3 + k)

    const verts = new Float64Array(count * 3)
    for (let i = 0; i < count; i++) { verts[i * 3] = pos.getX(i); verts[i * 3 + 1] = pos.getY(i); verts[i * 3 + 2] = pos.getZ(i) }
    const pvi = new Int32Array(triCount * 3)
    for (let t = 0; t < triCount; t++) {
      pvi[t * 3] = tri(t, 0); pvi[t * 3 + 1] = tri(t, 1); pvi[t * 3 + 2] = ~tri(t, 2) // last index of a polygon is stored as -(i+1)
    }
    const geomChildren: FbxNode[] = [
      node('Properties70'),
      node('GeometryVersion', [I(124)]),
      node('Vertices', [Ad(verts)]),
      node('PolygonVertexIndex', [Ai(pvi)])
    ]
    const layer: FbxNode[] = [node('Version', [I(100)])]
    if (nor !== undefined) {
      const n = new Float64Array(triCount * 9)
      for (let t = 0; t < triCount; t++) {
        for (let k = 0; k < 3; k++) { const v = tri(t, k); n[(t * 3 + k) * 3] = nor.getX(v); n[(t * 3 + k) * 3 + 1] = nor.getY(v); n[(t * 3 + k) * 3 + 2] = nor.getZ(v) }
      }
      geomChildren.push(node('LayerElementNormal', [I(0)], [
        node('Version', [I(101)]), node('Name', [S('')]),
        node('MappingInformationType', [S('ByPolygonVertex')]), node('ReferenceInformationType', [S('Direct')]),
        node('Normals', [Ad(n)])
      ]))
      layer.push(node('LayerElement', [], [node('Type', [S('LayerElementNormal')]), node('TypedIndex', [I(0)])]))
    }
    if (uv !== undefined) {
      const flip = o.flipV !== undefined ? o.flipV(mesh) : materialList(mesh).some(m => (m as any).map?.flipY === false)
      const u = new Float64Array(count * 2)
      for (let i = 0; i < count; i++) { u[i * 2] = uv.getX(i); u[i * 2 + 1] = flip ? 1 - uv.getY(i) : uv.getY(i) }
      const uvIndex = new Int32Array(triCount * 3)
      for (let t = 0; t < triCount; t++) for (let k = 0; k < 3; k++) uvIndex[t * 3 + k] = tri(t, k)
      geomChildren.push(node('LayerElementUV', [I(0)], [
        node('Version', [I(101)]), node('Name', [S('UVMap')]),
        node('MappingInformationType', [S('ByPolygonVertex')]), node('ReferenceInformationType', [S('IndexToDirect')]),
        node('UV', [Ad(u)]), node('UVIndex', [Ai(uvIndex)])
      ]))
      layer.push(node('LayerElement', [], [node('Type', [S('LayerElementUV')]), node('TypedIndex', [I(0)])]))
    }
    const mats = materialList(mesh)
    if (mats.length > 1 && g.groups.length > 0) {
      const perTri = new Int32Array(triCount)
      for (const grp of g.groups) {
        for (let t = Math.floor(grp.start / 3); t < Math.min(triCount, Math.floor((grp.start + grp.count) / 3)); t++) perTri[t] = Math.min(grp.materialIndex ?? 0, mats.length - 1)
      }
      geomChildren.push(node('LayerElementMaterial', [I(0)], [
        node('Version', [I(101)]), node('Name', [S('')]),
        node('MappingInformationType', [S('ByPolygon')]), node('ReferenceInformationType', [S('IndexToDirect')]),
        node('Materials', [Ai(perTri)])
      ]))
    } else {
      geomChildren.push(node('LayerElementMaterial', [I(0)], [
        node('Version', [I(101)]), node('Name', [S('')]),
        node('MappingInformationType', [S('AllSame')]), node('ReferenceInformationType', [S('IndexToDirect')]),
        node('Materials', [Ai([0])])
      ]))
    }
    layer.push(node('LayerElement', [], [node('Type', [S('LayerElementMaterial')]), node('TypedIndex', [I(0)])]))
    geomChildren.push(node('Layer', [I(0)], layer))

    const meshName = mesh.name !== '' ? mesh.name : `${o.name}_Mesh${mi + 1}`
    const geomId = uid()
    counts.Geometry++
    objects.push(node('Geometry', [L(geomId), S(nameClass(meshName, 'Geometry')), S('Mesh')], geomChildren))
    const modelId = uid()
    meshIds.push(modelId)
    objects.push(model(modelId, meshName, 'Mesh', [0, 0, 0], [0, 0, 0]))
    OO(geomId, modelId)
    OO(modelId, 0)
    for (const m of mats) OO(materialIds.get(m)!, modelId)

    // Skin: one cluster per deforming bone, listing the vertices it moves.
    const skinId = uid()
    counts.Deformer++
    objects.push(node('Deformer', [L(skinId), S(nameClass(`${meshName}_Skin`, 'Deformer')), S('Skin')], [
      node('Version', [I(101)]),
      node('Link_DeformAcuracy', [D(50)])
    ]))
    OO(skinId, geomId)
    const perBone: Array<{ idx: number[], w: number[] }> = o.rig.bones.map(() => ({ idx: [], w: [] }))
    const sk = o.skins[mi]
    for (let v = 0; v < count; v++) {
      for (let k = 0; k < 4; k++) {
        const w = sk.weights[v * 4 + k]
        if (w > 0) { const b = sk.indices[v * 4 + k]; perBone[b].idx.push(v); perBone[b].w.push(w) }
      }
    }
    const meshWorld = new Matrix4() // meshes are stored in character space
    o.rig.bones.forEach((b, i) => {
      if (!b.deform && perBone[i].idx.length === 0) return
      const cid = uid()
      counts.Deformer++
      const children: FbxNode[] = [node('Version', [I(100)]), node('UserData', [S(''), S('')])]
      if (perBone[i].idx.length > 0) {
        children.push(node('Indexes', [Ai(perBone[i].idx)]))
        children.push(node('Weights', [Ad(perBone[i].w)]))
      }
      children.push(node('Transform', [Ad(matrixArray(boneWorld[i].clone().invert().multiply(meshWorld)))]))
      children.push(node('TransformLink', [Ad(matrixArray(boneWorld[i]))]))
      objects.push(node('Deformer', [L(cid), S(nameClass(names[i], 'SubDeformer')), S('Cluster')], children))
      OO(cid, skinId)
      OO(boneIds[i], cid)
    })
  })

  // ---- Bind pose: the rest pose every mesh was skinned in.
  const poseNodes: FbxNode[] = []
  meshIds.forEach(id => poseNodes.push(node('PoseNode', [], [node('Node', [L(id)]), node('Matrix', [Ad(matrixArray(new Matrix4()))])])))
  poseNodes.push(node('PoseNode', [], [node('Node', [L(armatureId)]), node('Matrix', [Ad(matrixArray(new Matrix4()))])]))
  boneIds.forEach((id, i) => poseNodes.push(node('PoseNode', [], [node('Node', [L(id)]), node('Matrix', [Ad(matrixArray(boneWorld[i]))])])))
  counts.Pose++
  objects.push(node('Pose', [L(uid()), S(nameClass(`${o.name}_BindPose`, 'Pose')), S('BindPose')], [
    node('Type', [S('BindPose')]),
    node('Version', [I(100)]),
    node('NbPoseNodes', [I(poseNodes.length)]),
    ...poseNodes
  ]))

  // ---- File.
  const defs: FbxNode[] = [node('Version', [I(100)]), node('Count', [I(1 + Object.values(counts).reduce((a, b) => a + b, 0))]),
    node('ObjectType', [S('GlobalSettings')], [node('Count', [I(1)])])]
  for (const [type, n] of Object.entries(counts)) if (n > 0) defs.push(node('ObjectType', [S(type)], [node('Count', [I(n)])]))

  const creator = 'Creature Auto Rigger'
  const now = new Date()
  const top: FbxNode[] = [
    node('FBXHeaderExtension', [], [
      node('FBXHeaderVersion', [I(1003)]),
      node('FBXVersion', [I(7400)]),
      node('EncryptionType', [I(0)]),
      node('CreationTimeStamp', [], [
        node('Version', [I(1000)]), node('Year', [I(now.getFullYear())]), node('Month', [I(now.getMonth() + 1)]), node('Day', [I(now.getDate())]),
        node('Hour', [I(now.getHours())]), node('Minute', [I(now.getMinutes())]), node('Second', [I(now.getSeconds())]), node('Millisecond', [I(0)])
      ]),
      node('Creator', [S(creator)]),
      node('SceneInfo', [S(nameClass('GlobalInfo', 'SceneInfo')), S('UserData')], [
        node('Type', [S('UserData')]),
        node('Version', [I(100)]),
        node('MetaData', [], [node('Version', [I(100)]), node('Title', [S('')]), node('Subject', [S('')]), node('Author', [S('')]), node('Keywords', [S('')]), node('Revision', [S('')]), node('Comment', [S('')])]),
        props70(
          P('DocumentUrl', 'KString', 'Url', '', S(`/${o.name}.fbx`)),
          P('SrcDocumentUrl', 'KString', 'Url', '', S(`/${o.name}.fbx`)),
          P('Original', 'Compound', '', ''),
          P('Original|ApplicationVendor', 'KString', '', '', S(creator)),
          P('Original|ApplicationName', 'KString', '', '', S(creator)),
          P('Original|ApplicationVersion', 'KString', '', '', S('1.0')),
          P('Original|DateTime_GMT', 'DateTime', '', '', S('01/01/1970 00:00:00.000')),
          P('Original|FileName', 'KString', '', '', S(`/${o.name}.fbx`)),
          P('LastSaved', 'Compound', '', ''),
          P('LastSaved|ApplicationVendor', 'KString', '', '', S(creator)),
          P('LastSaved|ApplicationName', 'KString', '', '', S(creator)),
          P('LastSaved|ApplicationVersion', 'KString', '', '', S('1.0')),
          P('LastSaved|DateTime_GMT', 'DateTime', '', '', S('01/01/1970 00:00:00.000'))
        )
      ])
    ]),
    node('FileId', [R(FILE_ID)]),
    node('CreationTime', [S(CREATION_TIME)]),
    node('Creator', [S(creator)]),
    node('GlobalSettings', [], [
      node('Version', [I(1000)]),
      props70(
        P_int('UpAxis', 1), P_int('UpAxisSign', 1),
        P_int('FrontAxis', 2), P_int('FrontAxisSign', 1),
        P_int('CoordAxis', 0), P_int('CoordAxisSign', 1),
        P_int('OriginalUpAxis', 1), P_int('OriginalUpAxisSign', 1),
        P_double('UnitScaleFactor', 100), P_double('OriginalUnitScaleFactor', 100),
        P('AmbientColor', 'ColorRGB', 'Color', '', D(0), D(0), D(0)),
        P_string('DefaultCamera', 'Producer Perspective'),
        P_enum('TimeMode', 11),
        P('TimeSpanStart', 'KTime', 'Time', '', L(0)),
        P('TimeSpanStop', 'KTime', 'Time', '', L(46186158000)),
        P_double('CustomFrameRate', 24)
      )
    ]),
    node('Documents', [], [
      node('Count', [I(1)]),
      node('Document', [L(1000000000n), S('Scene'), S('Scene')], [
        props70(P('SourceObject', 'object', '', ''), P_string('ActiveAnimStackName', '')),
        node('RootNode', [L(0)])
      ])
    ]),
    node('References'),
    node('Definitions', [], defs),
    node('Objects', [], objects),
    node('Connections', [], conns),
    node('Takes', [], [node('Current', [S('')])])
  ]
  return await encodeFbx(top, deflate)
}
