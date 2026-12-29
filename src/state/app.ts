import { create } from 'zustand'
import JSZip from 'jszip'
import { Vector3, type Mesh, type Texture } from 'three'
import type { Studio } from '../viewer/Studio'
import { importModelFiles, type ImportedModel } from '../core/import/ModelImporter'
import { bakeTransform, centeringOffset, computeBounds, sanitizeName } from '../core/import/prepareModel'
import { IDENTITY_TRANSFORM, type ModelTransform, type Vec3 } from '../core/types'
import type { CollisionMesh } from '../core/util/CollisionMesh'
import { getTemplate } from '../core/rig/templates'
import { buildRig, requiredMarkers } from '../core/rig/RigBuilder'
import type { BodyTypeId, MarkerPositions, RigData } from '../core/rig/types'
import { buildSkinnedCreature, type SkinData, type SkinnedCreature } from '../core/rig/creature'
import { initialTransform, detectAndOrient, placeJoints, placeStraightened, rigAndSkin, type Rigged } from '../core/autorig/pipeline'
import type { Detection } from '../core/detect/detect'
import { exportRig, FORMAT_INFO, mixamoAvailable, type BoneNaming, type ExportFormat } from '../core/export/rigExport'
import type { FbxTextureBytes } from '../core/export/fbx/fbxExport'
import { weightColors } from '../viewer/weightColors'

// ============================================================================ types

export type ItemStatus = 'loading' | 'detecting' | 'rigging' | 'rigged' | 'needs-rig' | 'error'

/** One imported character (serializable part; heavy objects live in `heavy`). */
export interface Item {
  id: string
  name: string
  format: string
  vertices: number
  warnings: string[]
  status: ItemStatus
  progress: number
  label: string
  error?: string
  bodyType: BodyTypeId
  /** The user picked the body type by hand (detection then only orients the model). */
  typeLocked: boolean
  detection: Detection | null
  transform: ModelTransform
  markers: MarkerPositions
  /** Joints were moved by hand since the last automatic placement. */
  jointsEdited: boolean
  stats: Rigged['stats'] | null
  /** Where (or as what) the current rig was last saved; null when not saved since rigging. */
  saved: string | null
  /** How the model's pose was handled at the last automatic joint placement. */
  pose: PoseInfo | null
  /** The user chose to keep the model's own pose (no straightening). */
  keepPose: boolean
  /** Already put in a symmetric pose as this body type when it was created. */
  posedAs?: BodyTypeId
}

/** What straightening did (pose/straighten.ts). */
export interface PoseInfo {
  /** The pose was made symmetric when the model was created from a photo. */
  created?: boolean
  straightened: boolean
  tpose: boolean
  evened: boolean
  /** Share of the model that mirrors onto itself, before (0..1). */
  symmetry: number | null
  /** Why the pose was kept (when not straightened). */
  reason?: string
}

export interface Toast { id: number, kind: 'info' | 'success' | 'warning' | 'error', text: string, detail?: string, path?: string }

interface AppState {
  items: Item[]
  activeId: string | null
  /** names: joint name tags next to the joint dots while adjusting joints. */
  view: { skeleton: boolean, weights: boolean, xray: boolean, names: boolean }
  /** Joint adjustment mode for the active character. */
  adjusting: boolean
  /** Joint positions before adjustment started (to cancel). */
  adjustBackup: MarkerPositions | null
  symmetry: boolean
  selectedMarker: string | null
  hoveredMarker: string | null
  selectedBone: number | null
  pose: number
  format: ExportFormat
  naming: BoneNaming
  autoRig: boolean
  saving: boolean
  toasts: Toast[]
}

export const useApp = create<AppState>(() => ({
  items: [],
  activeId: null,
  view: { skeleton: true, weights: false, xray: false, names: true },
  adjusting: false,
  adjustBackup: null,
  symmetry: true,
  selectedMarker: null,
  hoveredMarker: null,
  selectedBone: null,
  pose: 0,
  format: 'glb',
  naming: 'default',
  autoRig: true,
  saving: false,
  toasts: []
}))

const get = useApp.getState
const set = useApp.setState

interface Heavy {
  model: ImportedModel
  baked: Mesh[] | null
  collision: CollisionMesh | null
  rig: RigData | null
  skins: SkinData[] | null
  creature: SkinnedCreature | null
  /** Incremented on every run; results of older runs are dropped. */
  run: number
  /** For a model made from a photo: direction toward the photo's camera (file axes). */
  camera?: [number, number, number]
  /** The model straightened into a symmetric pose (creature space), or null for its own pose. */
  straight: Mesh[] | null
}
const heavy = new Map<string, Heavy>()
let studio: Studio | null = null
let nextItem = 1

// ============================================================================ desktop bridge

interface DesktopBridge {
  saveFile: (defaultName: string, data: Uint8Array, filterName: string, extensions: string[]) => Promise<string | null>
  chooseFolder: () => Promise<string | null>
  writeFiles: (folder: string, files: Array<{ name: string, data: Uint8Array }>) => Promise<string[]>
  showInFolder: (path: string) => Promise<void>
}
export const desktop: DesktopBridge | null = (globalThis as any).desktop ?? null

// ============================================================================ helpers

let toastId = 1
export function toast (kind: Toast['kind'], text: string, detail?: string, opts: { ms?: number, path?: string } = {}): void {
  const id = toastId++
  set(s => ({ toasts: [...s.toasts, { id, kind, text, detail, path: opts.path }].slice(-3) }))
  const ms = opts.ms ?? (kind === 'error' ? 10000 : 5000)
  if (ms > 0) setTimeout(() => dismissToast(id), ms)
}
export function dismissToast (id: number): void { set(s => ({ toasts: s.toasts.filter(t => t.id !== id) })) }

function patch (id: string, p: Partial<Item>): void {
  set(s => ({ items: s.items.map(it => (it.id === id ? { ...it, ...p } : it)) }))
}
export function itemById (id: string | null): Item | undefined { return get().items.find(i => i.id === id) }
export function activeItem (): Item | undefined { return itemById(get().activeId) }
const frame = async (): Promise<void> => await new Promise(resolve => setTimeout(resolve, 16))

function errorText (e: unknown): string { return e instanceof Error ? e.message : String(e) }

// ============================================================================ viewport wiring

export function attachStudio (s: Studio): () => void {
  studio = s
  s.callbacks = {
    onMarkerDrag: handleMarkerDrag,
    onMarkerHover: id => { if (get().hoveredMarker !== id) set({ hoveredMarker: id }) },
    onMarkerSelect: id => set({ selectedMarker: id }),
    onBonePick: i => set({ selectedBone: i })
  }
  const unsub = useApp.subscribe((st, prev) => sync(st, prev))
  refreshDisplay(true)
  return () => { unsub(); studio = null }
}

function sync (st: AppState, prev: AppState): void {
  if (studio === null) return
  const item = st.items.find(i => i.id === st.activeId)
  const pitem = prev.items.find(i => i.id === prev.activeId)
  if (st.activeId !== prev.activeId) { refreshDisplay(true); return }
  if (item !== pitem && (item?.status !== pitem?.status || item?.transform !== pitem?.transform || item?.bodyType !== pitem?.bodyType)) { refreshDisplay(item?.transform !== pitem?.transform); return }
  if (st.adjusting !== prev.adjusting) { refreshDisplay(false); return }
  if (item?.markers !== pitem?.markers || st.selectedMarker !== prev.selectedMarker || st.hoveredMarker !== prev.hoveredMarker || st.view.skeleton !== prev.view.skeleton) syncOverlays()
  if (st.view.xray !== prev.view.xray) studio.setXray(st.view.xray)
  if (st.view.names !== prev.view.names) studio.setJointNames(st.view.names)
  if (st.view.weights !== prev.view.weights || st.selectedBone !== prev.selectedBone) syncWeights()
  if (st.pose !== prev.pose) studio.setTestPose(heavy.get(st.activeId ?? '')?.rig ?? null, st.pose)
}

/** Shows the active character: skinned when rigged (and not adjusting), static otherwise. */
function refreshDisplay (reframe: boolean): void {
  if (studio === null) return
  const st = get()
  const item = activeItem()
  const h = item !== undefined ? heavy.get(item.id) : undefined
  if (item === undefined || h === undefined) {
    studio.showStatic([], null)
    studio.setMarkers([], {}, null, null, false)
    studio.setPreviewRig(null, false)
    studio.setLiveSkeleton(null, false)
    studio.setForwardArrow(false)
    return
  }
  if (h.baked === null) {
    h.baked = h.straight ?? bakeTransform(h.model.meshes, item.transform)
    h.collision = null
  }
  if (h.creature !== null && !st.adjusting && item.status === 'rigged') {
    studio.showCreature(h.creature, h.collision)
    studio.setTestPose(h.rig, st.pose)
  } else {
    studio.showStatic(h.baked, h.collision)
  }
  studio.setXray(st.view.xray)
  studio.setJointNames(st.view.names)
  studio.setInteraction(st.adjusting ? 'markers' : item.status === 'rigged' && st.view.weights ? 'bones' : 'none')
  if (reframe) {
    const box = computeBounds(h.baked)
    studio.setSceneSize(box.getSize(new Vector3()).length(), box.getCenter(new Vector3()))
    studio.frame('persp')
  }
  studio.setForwardArrow(true)
  syncOverlays()
  syncWeights()
}

function previewRig (item: Item): RigData | null {
  const h = heavy.get(item.id)
  if (h?.collision == null) return null
  const tpl = getTemplate(item.bodyType)
  if (requiredMarkers(tpl).some(id => item.markers[id] === undefined)) return null
  try { return buildRig(tpl, item.markers, { size: h.collision.diag }) } catch { return null }
}

function syncOverlays (): void {
  if (studio === null) return
  const st = get()
  const item = activeItem()
  if (item === undefined) return
  const h = heavy.get(item.id)
  const showMarkers = st.adjusting
  studio.setMarkers(getTemplate(item.bodyType).markers, item.markers, st.selectedMarker, st.hoveredMarker, showMarkers)
  if (studio.displayMode === 'skinned') studio.setLiveSkeleton(h?.rig ?? null, st.view.skeleton)
  else studio.setPreviewRig(st.adjusting ? previewRig(item) : null, st.view.skeleton && st.adjusting)
}

function syncWeights (): void {
  if (studio === null) return
  const st = get()
  const h = heavy.get(st.activeId ?? '')
  if (!st.view.weights || h?.skins == null || studio.displayMode !== 'skinned') { studio.setWeightColors(null); studio.setHighlightBone(null); return }
  studio.setWeightColors(h.skins.map(s => weightColors(s, st.selectedBone)))
  studio.setHighlightBone(st.selectedBone)
}

export function frameView (view: 'persp' | 'front' | 'side' | 'top'): void { studio?.frame(view) }

// ============================================================================ import

const MODEL_EXT = /\.(glb|gltf|fbx|obj)$/i

/** Groups dropped files into separate models: each main file plus the shared companion files. */
export function groupModelFiles (files: File[]): File[][] {
  const mains = files.filter(f => MODEL_EXT.test(f.name))
  const companions = files.filter(f => !MODEL_EXT.test(f.name))
  return mains.map(m => (/\.(gltf|obj)$/i.test(m.name) ? [m, ...companions] : [m]))
}

export interface ImportOptions {
  /** The model was made from a photo taken from this direction (model file axes). */
  camera?: [number, number, number]
  /** The model was already put in a symmetric pose, as this body type (core/pose/symmetricModel.ts). */
  posedAs?: BodyTypeId
}

export async function importFiles (files: File[], opts: ImportOptions = {}): Promise<void> {
  const groups = groupModelFiles(files)
  if (groups.length === 0) { toast('error', 'No 3D model found', 'Choose .glb, .gltf, .fbx or .obj files (with their .bin / texture files).'); return }
  for (const group of groups) {
    const id = `c${nextItem++}`
    const item: Item = {
      id, name: group[0].name.replace(/\.[^.]+$/, ''), format: group[0].name.split('.').pop()!.toUpperCase(), vertices: 0, warnings: [],
      status: 'loading', progress: 0, label: 'Reading file…', bodyType: 'humanoid', typeLocked: false, detection: null,
      transform: { rotation: [0, 0, 0], forwardYaw: 0, scale: 1, offset: [0, 0, 0] }, markers: {}, jointsEdited: false, stats: null, saved: null, pose: null, keepPose: false, posedAs: opts.posedAs
    }
    set(s => ({ items: [...s.items, item], activeId: s.activeId ?? id }))
    try {
      await frame()
      const model = await importModelFiles(group)
      heavy.set(id, { model, baked: null, collision: null, rig: null, skins: null, creature: null, run: 0, camera: opts.camera, straight: null })
      const transform = initialTransform(model.meshes)
      const warnings = [...model.warnings]
      if (transform.scale !== 1) {
        const tall = computeBounds(bakeTransform(model.meshes, transform)).getSize(new Vector3()).y
        warnings.push(transform.scale === 0.01
          ? `Converted from centimeters to meters (${tall.toFixed(2)} m tall).`
          : `The model's units were unusual, so it was scaled to ${tall.toFixed(2)} m tall.`)
      }
      patch(id, { name: model.name, vertices: model.stats.vertices, warnings, transform, status: 'needs-rig', label: '' })
      if (get().activeId === id) refreshDisplay(true)
      // A model posed on creation already faces +Z: its facing is known, only its type is detected.
      const orient = opts.posedAs === undefined
      if (get().autoRig) await autoRig(id, orient)
      else await detect(id, orient)
    } catch (e) {
      patch(id, { status: 'error', error: errorText(e), label: '' })
      toast('error', `Could not open ${group[0].name}`, errorText(e))
    }
  }
}

export function selectItem (id: string): void {
  if (get().adjusting) cancelAdjust()
  set({ activeId: id, selectedBone: null, selectedMarker: null, pose: 0 })
}

export function removeItem (id: string): void {
  const h = heavy.get(id)
  if (h !== undefined) h.run++
  heavy.delete(id)
  set(s => {
    const items = s.items.filter(i => i.id !== id)
    return { items, activeId: s.activeId === id ? (items[0]?.id ?? null) : s.activeId, adjusting: s.activeId === id ? false : s.adjusting }
  })
}

// ============================================================================ detect + rig

/** Detects the character type (and, with `orient`, its facing). Does not rig. */
async function detect (id: string, orient: boolean): Promise<boolean> {
  const h = heavy.get(id); const item = itemById(id)
  if (h === undefined || item === undefined) return false
  const run = ++h.run
  patch(id, { status: 'detecting', label: 'Detecting the character…', progress: 0 })
  await frame()
  try {
    const { transform, detection } = detectAndOrient(h.model.meshes, item.transform, orient, h.camera)
    if (h.run !== run) return false
    h.baked = null; h.collision = null; h.creature = null; h.rig = null; h.skins = null; h.straight = null
    patch(id, { transform, detection, bodyType: item.typeLocked ? item.bodyType : detection.bodyType, status: 'needs-rig', label: '', jointsEdited: false })
    return true
  } catch (e) {
    patch(id, { status: 'error', error: errorText(e), label: '' })
    return false
  }
}

/** Builds the skeleton and skin. Joints are placed automatically unless `keepJoints`. */
export async function rig (id: string, keepJoints = false): Promise<void> {
  const h = heavy.get(id); const item = itemById(id)
  if (h === undefined || item === undefined) return
  const run = ++h.run
  patch(id, { status: 'rigging', progress: 0, label: 'Placing joints…', error: undefined })
  if (get().activeId === id) set({ pose: 0, selectedBone: null })
  await frame()
  try {
    if (h.baked === null || h.collision === null || !keepJoints) {
      let placed
      if (!item.keepPose && item.posedAs === item.bodyType) {
        placed = placeJoints(h.model.meshes, item.transform, item.bodyType)
        h.straight = null
        patch(id, { pose: { straightened: false, tpose: false, evened: false, symmetry: null, created: true } })
      } else if (item.keepPose) {
        placed = placeJoints(h.model.meshes, item.transform, item.bodyType)
        h.straight = null
        patch(id, { pose: { straightened: false, tpose: false, evened: false, symmetry: null, reason: 'you chose to keep the model\'s own pose' } })
      } else {
        // Straightened into a symmetric pose first where that is safe (pose/straighten.ts).
        const sp = await placeStraightened(h.model.meshes, item.transform, item.bodyType, (f, label) => {
          if (h.run === run) patch(id, { progress: f * 0.5, label })
        })
        if (h.run !== run) return
        placed = sp.placed
        h.straight = sp.straight
        const r = sp.result
        patch(id, { pose: { straightened: sp.straight !== null, tpose: sp.straight !== null && r?.tpose === true, evened: sp.straight !== null && r?.evened === true, symmetry: r?.symmetry ?? null, reason: sp.reason } })
      }
      h.baked = placed.baked; h.collision = placed.collision
      if (!keepJoints) patch(id, { markers: placed.markers, jointsEdited: false })
    }
    const markers = itemById(id)!.markers
    let last = 0
    const base = itemById(id)!.pose?.straightened === true && !keepJoints ? 0.5 : 0
    const res = await rigAndSkin(h.baked, h.collision, item.bodyType, markers, (f, label) => {
      if (h.run === run && (f - last > 0.02 || f >= 1)) { last = f; patch(id, { progress: base + f * (1 - base), label }) }
    })
    if (h.run !== run) return
    h.rig = res.rig; h.skins = res.skins
    h.creature = buildSkinnedCreature(h.baked, res.rig, res.skins, sanitizeName(item.name))
    patch(id, { status: 'rigged', progress: 1, label: '', stats: res.stats, saved: null })
  } catch (e) {
    if (h.run !== run) return
    patch(id, { status: 'error', error: errorText(e), label: '' })
    toast('error', `Rigging "${item.name}" failed`, errorText(e))
  }
}

/** The one-click flow: detect type and facing, place joints, rig and skin. */
export async function autoRig (id: string, orient = true): Promise<void> {
  if (await detect(id, orient)) await rig(id)
}

export async function rigAll (): Promise<void> {
  for (const it of get().items) if (it.status === 'needs-rig' || it.status === 'error') await autoRig(it.id)
}

// ============================================================================ user corrections

export function setBodyType (id: string, bodyType: BodyTypeId): void {
  const item = itemById(id)
  if (item === undefined || item.bodyType === bodyType) return
  patch(id, { bodyType, typeLocked: true })
  void rig(id)
}

/** Keeps the model's own pose, or straightens it again (re-rigs either way). */
export function setKeepPose (id: string, keep: boolean): void {
  const item = itemById(id); const h = heavy.get(id)
  if (item === undefined || h === undefined || item.keepPose === keep) return
  h.baked = null; h.collision = null; h.creature = null; h.rig = null; h.skins = null; h.straight = null
  patch(id, { keepPose: keep })
  void rig(id)
}

export type Turn = 'left' | 'right' | 'around' | 'tip-forward' | 'tip-back' | 'roll' | 'upside-down' | 'reset'

/**
 * Corrects the orientation. Turning (left/right/around) keeps the detected type and just
 * re-rigs; standing the model up differently re-runs detection with automatic facing.
 */
export function turn (id: string, how: Turn): void {
  const item = itemById(id); const h = heavy.get(id)
  if (item === undefined || h === undefined) return
  if (get().adjusting) cancelAdjust()
  const t: ModelTransform = { ...item.transform, rotation: [...item.transform.rotation] as Vec3 }
  let reorient = false
  switch (how) {
    case 'left': t.forwardYaw = (t.forwardYaw + 90) % 360; break
    case 'right': t.forwardYaw = (t.forwardYaw + 270) % 360; break
    case 'around': t.forwardYaw = (t.forwardYaw + 180) % 360; break
    case 'tip-forward': t.rotation[0] = (t.rotation[0] + 90) % 360; t.forwardYaw = 0; reorient = true; break
    case 'tip-back': t.rotation[0] = (t.rotation[0] + 270) % 360; t.forwardYaw = 0; reorient = true; break
    case 'roll': t.rotation[2] = (t.rotation[2] + 90) % 360; t.forwardYaw = 0; reorient = true; break
    case 'upside-down': t.rotation[0] = (t.rotation[0] + 180) % 360; t.forwardYaw = 0; reorient = true; break
    case 'reset': t.rotation = [0, 0, 0]; t.forwardYaw = 0; reorient = true; break
  }
  t.offset = centeringOffset(h.model.meshes, t)
  h.baked = null; h.collision = null; h.creature = null; h.rig = null; h.skins = null; h.straight = null
  patch(id, { transform: t })
  void autoRig(id, reorient)
}

// ---- joint adjustment

export function startAdjust (): void {
  const item = activeItem()
  if (item === undefined || (item.status !== 'rigged' && item.status !== 'needs-rig')) return
  set({ adjusting: true, adjustBackup: item.markers, pose: 0, selectedMarker: null })
}

export function cancelAdjust (): void {
  const item = activeItem()
  const backup = get().adjustBackup
  if (item !== undefined && backup !== null) patch(item.id, { markers: backup })
  set({ adjusting: false, adjustBackup: null, selectedMarker: null })
}

export async function applyAdjust (): Promise<void> {
  const item = activeItem()
  if (item === undefined) return
  set({ adjusting: false, adjustBackup: null, selectedMarker: null })
  await rig(item.id, true)
}

export function resetJoints (): void {
  const item = activeItem(); const h = heavy.get(item?.id ?? '')
  if (item === undefined || h === undefined) return
  const placed = h.straight !== null
    ? placeJoints(h.straight, IDENTITY_TRANSFORM, item.bodyType)
    : placeJoints(h.model.meshes, item.transform, item.bodyType)
  h.baked = placed.baked; h.collision = placed.collision
  patch(item.id, { markers: placed.markers, jointsEdited: false })
}

function handleMarkerDrag (id: string, pos: Vec3, phase: 'start' | 'move' | 'end'): void {
  if (phase === 'start') return
  const item = activeItem()
  if (item === undefined) return
  const def = getTemplate(item.bodyType).markers.find(m => m.id === id)
  const next = { ...item.markers }
  const p: Vec3 = [...pos]
  const sym = get().symmetry
  if (sym && def?.side === 'C') p[0] = 0
  next[id] = p
  if (sym && def?.mirror !== undefined) next[def.mirror] = [-p[0], p[1], p[2]]
  patch(item.id, { markers: next, jointsEdited: true })
}

// ============================================================================ view

export function setView (p: Partial<AppState['view']>): void { set(s => ({ view: { ...s.view, ...p } })) }
export function setPose (v: number): void { set({ pose: v }) }

// ============================================================================ export / save

let texCounter = 0
/** Encodes a texture as PNG for embedding in FBX files (browser canvas). */
async function textureBytes (tex: Texture): Promise<FbxTextureBytes | null> {
  const img = tex.image as (CanvasImageSource & { width: number, height: number }) | null
  if (img == null || !(img.width > 0) || typeof document === 'undefined') return null
  const canvas = document.createElement('canvas')
  canvas.width = img.width; canvas.height = img.height
  const ctx = canvas.getContext('2d')
  if (ctx === null) return null
  ctx.drawImage(img, 0, 0)
  const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/png'))
  if (blob === null) return null
  texCounter++
  return { data: new Uint8Array(await blob.arrayBuffer()), fileName: `${sanitizeName(tex.name !== '' ? tex.name : 'texture')}_${texCounter}.png` }
}

export function setFormat (format: ExportFormat): void { set({ format }) }
export function setNaming (naming: BoneNaming): void { set({ naming }) }
export function canUseMixamo (item: Item | undefined): boolean { return item?.bodyType === 'humanoid' && item.status === 'rigged' }

async function exportItem (id: string): Promise<{ fileName: string, data: Uint8Array }> {
  const item = itemById(id); const h = heavy.get(id)
  if (item === undefined || h === undefined || h.rig === null || h.skins === null || h.baked === null) throw new Error('Rig the character first.')
  const st = get()
  const naming = st.naming === 'mixamo' && mixamoAvailable(h.rig) ? 'mixamo' : 'default'
  texCounter = 0
  const res = await exportRig({ name: item.name, meshes: h.baked, rig: h.rig, skins: h.skins, format: st.format, naming, textureBytes })
  return { fileName: res.fileName, data: res.data }
}

export function download (fileName: string, data: Uint8Array): void {
  const url = URL.createObjectURL(new Blob([data as BlobPart], { type: 'application/octet-stream' }))
  const a = document.createElement('a')
  a.href = url; a.download = fileName
  document.body.appendChild(a); a.click(); a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 10000)
}

/** Saves the active character: native Save dialog in the desktop app, a download in a browser. */
export async function saveActive (): Promise<void> {
  const item = activeItem()
  if (item === undefined || get().saving) return
  set({ saving: true })
  try {
    const { fileName, data } = await exportItem(item.id)
    const info = FORMAT_INFO[get().format]
    if (desktop !== null) {
      const path = await desktop.saveFile(fileName, data, info.label, [info.ext])
      if (path === null) return
      patch(item.id, { saved: path })
      toast('success', `Saved ${path.split(/[\\/]/).pop()}`, path, { path })
    } else {
      download(fileName, data)
      patch(item.id, { saved: fileName })
      toast('success', `Downloaded ${fileName}`, `${(data.length / 1024 / 1024).toFixed(2)} MB`)
    }
  } catch (e) {
    toast('error', 'Could not save', errorText(e))
  } finally {
    set({ saving: false })
  }
}

/** Saves every rigged character: into a chosen folder (desktop) or as one ZIP download. */
export async function saveAll (): Promise<void> {
  const rigged = get().items.filter(i => i.status === 'rigged')
  if (rigged.length === 0 || get().saving) return
  set({ saving: true })
  try {
    const folder = desktop !== null ? await desktop.chooseFolder() : null
    if (desktop !== null && folder === null) return
    const files: Array<{ name: string, data: Uint8Array }> = []
    const used = new Set<string>()
    for (const it of rigged) {
      const f = await exportItem(it.id)
      let name = f.fileName
      for (let n = 2; used.has(name.toLowerCase()); n++) name = f.fileName.replace(/(\.[^.]+)$/, `_${n}$1`)
      used.add(name.toLowerCase())
      files.push({ name, data: f.data })
    }
    if (desktop !== null && folder !== null) {
      const written = await desktop.writeFiles(folder, files)
      rigged.forEach((it, i) => patch(it.id, { saved: written[i] }))
      toast('success', `Saved ${written.length} file(s)`, folder, { path: written[0] })
    } else {
      const zip = new JSZip()
      for (const f of files) zip.file(f.name, f.data)
      const data = await zip.generateAsync({ type: 'uint8array' })
      download('rigged_characters.zip', data)
      rigged.forEach(it => patch(it.id, { saved: 'rigged_characters.zip' }))
      toast('success', `Downloaded ${files.length} character(s) as a ZIP`)
    }
  } catch (e) {
    toast('error', 'Could not save', errorText(e))
  } finally {
    set({ saving: false })
  }
}

export function showInFolder (path: string): void { void desktop?.showInFolder(path) }

/** True when a rigged character has not been saved since it was rigged. */
export function hasUnsaved (): boolean { return get().items.some(i => i.status === 'rigged' && i.saved === null) }
