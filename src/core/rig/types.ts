import type { Side, Vec3 } from '../types'

export type BodyTypeId =
  | 'quadruped' | 'humanoid' | 'biped' | 'dragon' | 'bird'
  | 'serpent' | 'insect' | 'spider' | 'fish' | 'blob'

/** Semantic role of a bone; animation templates are written against roles, not names. */
export type BoneRole =
  | 'root' | 'pelvis' | 'spine' | 'chest' | 'neck' | 'head' | 'jaw'
  | 'tail' | 'limb' | 'body' | 'antenna' | 'ear'

export type LimbKind = 'leg' | 'arm' | 'wing' | 'fin'
/** Where a limb sits along the body: used for gait phases. */
export type LimbGroup = 'front' | 'mid' | 'rear' | 'arm' | 'wing' | 'fin'

export interface MarkerDef {
  id: string
  label: string
  /** Checklist group shown in the UI ("Body", "Front legs", ...). */
  group: string
  side: Side
  /** Id of the mirrored marker on the other side (for symmetric placement). */
  mirror?: string
  color: string
  hint: string
  /**
   * Initial guess, normalized to the model's bounding box:
   *  x: -1..1 of half-width (+ = creature's left), y: 0..1 of height, z: -1..1 of half-length (+ = front)
   */
  guess: Vec3
  /**
   * Axes along which the automatic suggestion re-centers this marker inside the mesh.
   * Defaults: center markers -> 'y', side markers -> none.
   */
  snap?: Array<'x' | 'y' | 'z'>
}

/** How a bone's tail is found when it does not end at another marker. */
export interface TailSpec {
  /** Start point marker (defaults to the bone's head marker). */
  from?: string
  /** Direction in creature space, or 'continue' to keep going in the parent bone's direction. */
  dir: Vec3 | 'continue'
  /** Length as a fraction of the parent bone length (or of creature size when there is no parent). */
  scale: number
}

export type PointRef = string | { lerp: [string, string, number] }

export interface LimbInfo {
  id: string
  kind: LimbKind
  group: LimbGroup
  /** Ordering within its group (e.g. spider legs 0..3 front-to-back). */
  order: number
}

export interface BoneDef {
  name: string
  parent: string | null
  head: PointRef
  tail: PointRef | TailSpec
  role: BoneRole
  side: Side
  limb?: LimbInfo
  /** Split the bone into N equal bones named name_1..name_N (spines, necks, tails, tentacles). */
  segments?: number
  /** Re-center intermediate joints of a segmented bone inside the mesh (good for curved tails/necks). */
  centerSegments?: boolean
  deform?: boolean
}

export interface BodyTemplate {
  id: BodyTypeId
  name: string
  description: string
  icon: string
  /** True when the template is fully implemented and tested end-to-end. */
  ready: boolean
  markers: MarkerDef[]
  bones: BoneDef[]
  /** Which locomotion family the animation library uses. */
  locomotion: 'quadruped' | 'biped' | 'serpent' | 'flyer' | 'swimmer' | 'multileg' | 'blob'
  /** Suggested sample model in /samples for trying this body type. */
  sample?: string
}

/** Serializable generated rig (rest pose) in creature space. */
export interface RigBone {
  name: string
  parent: number
  head: Vec3
  tail: Vec3
  role: BoneRole
  side: Side
  limb?: LimbInfo
  /** Index within its limb (0 = closest to body). */
  limbSegment?: number
  /** Name of the chain this bone belongs to (e.g. "tail", "neck", "spine"). */
  chain?: string
  chainIndex?: number
  deform: boolean
}

export interface RigData {
  templateId: BodyTypeId
  bones: RigBone[]
  /** Measurements of the mesh taken when the rig was generated (used to keep poses above the floor). */
  metrics?: { bodyHalfWidth?: number }
}

export type MarkerPositions = Record<string, Vec3>
