import {
  BufferGeometry, Color, Float32BufferAttribute, Group, InstancedMesh, Matrix4, MeshBasicMaterial,
  Quaternion, SphereGeometry, Vector3, type Bone
} from 'three'
import type { RigData } from '../core/rig/types'

const UP = new Vector3(0, 1, 0)

/** Classic octahedral bone shape, from (0,0,0) to (0,1,0). */
function octahedron (): BufferGeometry {
  const w = 0.1
  const pts = [
    [0, 0, 0], [w, 0.1, w], [-w, 0.1, w], [-w, 0.1, -w], [w, 0.1, -w], [0, 1, 0]
  ]
  const faces = [
    [0, 2, 1], [0, 3, 2], [0, 4, 3], [0, 1, 4],
    [5, 1, 2], [5, 2, 3], [5, 3, 4], [5, 4, 1]
  ]
  const pos: number[] = []
  for (const f of faces) for (const i of f) pos.push(...pts[i])
  const g = new BufferGeometry()
  g.setAttribute('position', new Float32BufferAttribute(pos, 3))
  g.computeVertexNormals()
  return g
}

export interface BoneSegment { head: Vector3, tail: Vector3, color: Color }

/** Draws a skeleton overlay (always on top) for either preview rig data or live bones. */
export class BoneLayer {
  readonly group = new Group()
  private bones: InstancedMesh | null = null
  private joints: InstancedMesh | null = null
  private readonly boneGeom = octahedron()
  private readonly jointGeom = new SphereGeometry(1, 10, 8)
  private readonly boneMat = new MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.85, depthTest: false, vertexColors: false })
  private readonly jointMat = new MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.9, depthTest: false })
  private live: { bones: Bone[], rig: RigData } | null = null
  private readonly m = new Matrix4()
  private readonly q = new Quaternion()
  private readonly s = new Vector3()
  private highlight = -1
  private size = 1

  constructor () {
    this.group.renderOrder = 998
    this.group.name = 'BoneLayer'
  }

  setSize (size: number): void { this.size = size }

  private ensure (count: number): void {
    if (this.bones !== null && this.bones.count >= count && this.bones.instanceMatrix.count >= count) return
    this.bones?.dispose(); this.joints?.dispose()
    if (this.bones !== null) this.group.remove(this.bones)
    if (this.joints !== null) this.group.remove(this.joints)
    const cap = Math.max(8, count)
    this.bones = new InstancedMesh(this.boneGeom, this.boneMat, cap)
    this.joints = new InstancedMesh(this.jointGeom, this.jointMat, cap)
    this.bones.renderOrder = 998; this.joints.renderOrder = 999
    this.bones.frustumCulled = false; this.joints.frustumCulled = false
    this.group.add(this.bones, this.joints)
  }

  setHighlight (index: number): void { this.highlight = index }

  /** Static preview from rig data (marker stage). */
  showRig (rig: RigData | null): void {
    this.live = null
    if (rig === null) { this.draw([]); return }
    this.draw(rig.bones.filter(b => b.role !== 'root').map(b => ({ head: new Vector3(...b.head), tail: new Vector3(...b.tail), color: colorFor(b.side, b.role) })))
  }

  /** A skeleton from a file, as it stands: each bone is drawn to its children, an end bone as a short stub. */
  showSkeleton (bones: Bone[]): void {
    this.live = null
    const at = (b: Bone): Vector3 => new Vector3().setFromMatrixPosition(b.matrixWorld)
    const color = colorFor('C', 'body')
    this.draw(bones.flatMap(b => {
      const head = at(b)
      const next = b.children.filter((c): c is Bone => (c as Bone).isBone).map(c => at(c)).filter(p => p.distanceTo(head) > this.size * 1e-4)
      if (next.length > 0) return next.map(tail => ({ head, tail, color }))
      const dir = (b.parent as Bone | null)?.isBone === true ? head.clone().sub(at(b.parent as Bone)) : new Vector3(0, 1, 0)
      if (dir.length() < this.size * 1e-4) dir.set(0, 1, 0)
      return [{ head, tail: head.clone().addScaledVector(dir.normalize(), this.size * 0.03), color }]
    }))
  }

  /** Follow live (animated) bones. */
  follow (bones: Bone[] | null, rig: RigData | null): void {
    this.live = bones !== null && rig !== null ? { bones, rig } : null
    if (this.live === null) this.draw([])
    else this.update()
  }

  update (): void {
    if (this.live === null) return
    const { bones, rig } = this.live
    const segs: BoneSegment[] = []
    const lengths = rig.bones.map(b => new Vector3(...b.tail).distanceTo(new Vector3(...b.head)))
    bones.forEach((bone, i) => {
      if (rig.bones[i].role === 'root') return
      const head = new Vector3().setFromMatrixPosition(bone.matrixWorld)
      const dir = new Vector3(0, 1, 0).applyQuaternion(bone.getWorldQuaternion(new Quaternion()))
      const tail = head.clone().addScaledVector(dir, lengths[i])
      const c = colorFor(rig.bones[i].side, rig.bones[i].role)
      if (i === this.highlight) c.set(0xffffff)
      segs.push({ head, tail, color: c })
    })
    this.draw(segs)
  }

  private draw (segs: BoneSegment[]): void {
    this.ensure(segs.length)
    const bones = this.bones!
    const joints = this.joints!
    bones.count = segs.length
    joints.count = segs.length
    const jr = this.size * 0.006
    segs.forEach((sgm, i) => {
      const dir = sgm.tail.clone().sub(sgm.head)
      const len = Math.max(dir.length(), 1e-6)
      this.q.setFromUnitVectors(UP, dir.normalize())
      const width = Math.min(len, this.size * 0.08)
      this.s.set(width, len, width)
      this.m.compose(sgm.head, this.q, this.s)
      bones.setMatrixAt(i, this.m)
      bones.setColorAt(i, sgm.color)
      this.m.compose(sgm.head, this.q.identity(), this.s.set(jr, jr, jr))
      joints.setMatrixAt(i, this.m)
      joints.setColorAt(i, sgm.color)
    })
    bones.instanceMatrix.needsUpdate = true
    joints.instanceMatrix.needsUpdate = true
    if (bones.instanceColor !== null) bones.instanceColor.needsUpdate = true
    if (joints.instanceColor !== null) joints.instanceColor.needsUpdate = true
  }

  /** Index (into rig bones) of the bone closest to a screen point, or -1. */
  dispose (): void {
    this.boneGeom.dispose(); this.jointGeom.dispose(); this.boneMat.dispose(); this.jointMat.dispose()
    this.bones?.dispose(); this.joints?.dispose()
  }
}

export function colorFor (side: string, role: string): Color {
  if (role === 'tail') return new Color('#2dd4bf')
  if (role === 'head' || role === 'jaw') return new Color('#facc15')
  if (side === 'L') return new Color('#60a5fa')
  if (side === 'R') return new Color('#f472b6')
  return new Color('#a78bfa')
}
