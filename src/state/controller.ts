import { Matrix4, Vector3, type AnimationClip, type Mesh } from 'three'
import { useStudio, toast, defaultAnimSettings, type AnimSetting, type Step } from './store'
import type { Studio } from '../viewer/Studio'
import { importModelFiles, importModelFromSources, type ImportedModel, type ImportSource } from '../core/import/ModelImporter'
import { ImportError } from '../core/import/errors'
import { bakeTransform, centeringOffset, computeBounds, fitScale, transformMatrix } from '../core/import/prepareModel'
import { IDENTITY_TRANSFORM, type ModelTransform, type Vec3 } from '../core/types'
import { CollisionMesh } from '../core/util/CollisionMesh'
import { getTemplate } from '../core/rig/templates'
import { suggestMarkers, enforceSymmetry } from '../core/rig/suggest'
import { buildRig, requiredMarkers } from '../core/rig/RigBuilder'
import type { BodyTypeId, MarkerPositions, RigData } from '../core/rig/types'
import { buildSkinnedCreature, type SkinData, type SkinnedCreature } from '../core/rig/creature'
import { computeSkinAsync, skinRequestFromMeshes } from '../core/skin/skinClient'
import { applyBrush } from '../core/skin/paint'
import { analyzeRig, type RigInfo } from '../core/anim/rigInfo'
import { buildClip } from '../core/anim/clipBuilder'
import { templateById, animAvailable } from '../core/anim/library/templates'
import type { BodyTemplate } from '../core/rig/types'

function isAvailable (id: string, body: BodyTemplate): boolean {
  const t = templateById(id)
  return t !== undefined && animAvailable(t, body)
}
import { exportCreatureGlb, ExportError, type ExportResult } from '../core/export/glbExport'
import { History } from '../core/history'
import { weightColors } from '../viewer/weightColors'

/** Heavy, non-serializable objects for the current creature. */
interface Session {
  imported: ImportedModel | null
  baked: Mesh[]
  collision: CollisionMesh | null
  rig: RigData | null
  info: RigInfo | null
  skins: SkinData[] | null
  creature: SkinnedCreature | null
  clips: Map<string, AnimationClip>
}

export const session: Session = { imported: null, baked: [], collision: null, rig: null, info: null, skins: null, creature: null, clips: new Map() }
let studio: Studio | null = null
const history = new History(150, () => useStudio.setState({ canUndo: history.canUndo, canRedo: history.canRedo }))
const get = useStudio.getState
const set = useStudio.setState

// ============================================================================ wiring

export function attachStudio (s: Studio): () => void {
  studio = s
  s.callbacks = {
    onMarkerDrag: handleMarkerDrag,
    onMarkerHover: id => { if (get().hoveredMarker !== id) set({ hoveredMarker: id }) },
    onMarkerSelect: id => set({ selectedMarker: id }),
    onPaint: handlePaint,
    onBonePick: i => selectBone(i),
    onTime: (t, running) => {
      const st = get()
      if (Math.abs(st.time - t) > 1 / 120 || st.playing !== running) set({ time: t, playing: running })
    }
  }
  const unsub = useStudio.subscribe((st, prev) => syncStudio(st, prev))
  syncStudio(get(), null)
  refreshDisplay()
  return () => { unsub(); studio = null }
}

function syncStudio (st: ReturnType<typeof get>, prev: ReturnType<typeof get> | null): void {
  if (studio === null) return
  const tpl = getTemplate(st.bodyType)
  const markerStage = st.step === 'markers' || studio.displayMode === 'static'
  if (prev === null || st.markers !== prev.markers || st.selectedMarker !== prev.selectedMarker || st.hoveredMarker !== prev.hoveredMarker ||
    st.view.markers !== prev.view.markers || st.bodyType !== prev.bodyType || st.step !== prev.step) {
    studio.setMarkers(tpl.markers, st.markers, st.selectedMarker, st.hoveredMarker, st.view.markers && markerStage && st.model !== null)
  }
  if (prev === null || st.markers !== prev.markers || st.view.skeleton !== prev.view.skeleton || st.bodyType !== prev.bodyType || st.step !== prev.step) {
    if (studio.displayMode === 'static') studio.setPreviewRig(previewRig(), st.view.skeleton && st.model !== null && st.step !== 'import')
    else studio.setLiveSkeleton(session.rig, st.view.skeleton)
  }
  if (prev === null || st.step !== prev.step || st.transform !== prev.transform || st.model !== prev.model) studio.setForwardArrow(st.step === 'import' && st.model !== null)
  if (prev === null || st.view.xray !== prev.view.xray) studio.setXray(st.view.xray)
  if (prev === null || st.view.wireframe !== prev.view.wireframe) studio.setWireframe(st.view.wireframe)
  if (prev === null || st.view.grid !== prev.view.grid) studio.setGridVisible(st.view.grid)
  if (prev === null || st.snapToMesh !== prev.snapToMesh) studio.snapToMesh = st.snapToMesh
  if (prev === null || st.paint.radius !== prev.paint.radius) studio.brushRadius = st.paint.radius * (session.collision?.diag ?? 1)
  if (prev === null || st.view.weights !== prev.view.weights || st.selectedBone !== prev.selectedBone) updateWeightView()
  if (prev === null || st.selectedBone !== prev.selectedBone) studio.setHighlightBone(st.selectedBone)
  if (prev === null || st.paint.active !== prev.paint.active || st.step !== prev.step || st.view.weights !== prev.view.weights) {
    const mode = st.step === 'markers' ? 'markers' : st.paint.active && studio.displayMode === 'skinned' ? 'paint' : studio.displayMode === 'skinned' && st.view.weights ? 'bones' : 'none'
    studio.setInteraction(mode)
  }
}

/** Picks what the viewport shows: the static mesh with markers, or the skinned creature. */
function refreshDisplay (): void {
  if (studio === null) return
  const st = get()
  const wantSkinned = session.creature !== null && (st.step === 'skin' || st.step === 'animate')
  if (wantSkinned && studio.displayMode !== 'skinned') {
    studio.showCreature(session.creature!, session.collision)
    studio.setLiveSkeleton(session.rig, st.view.skeleton)
    updateWeightView()
    if (st.step === 'animate' && st.activeAnim !== null) playActive()
  } else if (!wantSkinned && (studio.displayMode !== 'static' || session.creature === null)) {
    studio.showStatic(session.baked, session.collision)
  }
  syncStudio(get(), null)
}

function previewRig (): RigData | null {
  const st = get()
  if (session.collision === null) return null
  const tpl = getTemplate(st.bodyType)
  const missing = requiredMarkers(tpl).filter(id => st.markers[id] === undefined)
  if (missing.length > 0) return null
  try { return buildRig(tpl, st.markers, { size: session.collision.diag }) } catch { return null }
}

// ============================================================================ import

export async function importFiles (files: File[]): Promise<void> {
  if (files.length === 0) return
  await runImport(async () => await importModelFiles(files))
}

export async function importSources (sources: ImportSource[]): Promise<ImportedModel | null> {
  return await runImport(async () => await importModelFromSources(sources))
}

export async function loadSample (file: string): Promise<void> {
  await runImport(async () => {
    const res = await fetch(`${import.meta.env.BASE_URL}samples/${file}`)
    if (!res.ok) throw new ImportError(`Could not load sample "${file}" (HTTP ${res.status}).`)
    return await importModelFromSources([{ name: file, data: await res.arrayBuffer() }])
  })
}

async function runImport (load: () => Promise<ImportedModel>): Promise<ImportedModel | null> {
  set({ busy: 'Loading model…' })
  try {
    const model = await load()
    setImportedModel(model)
    toast('success', `Imported "${model.name}"`, `${model.stats.vertices.toLocaleString()} vertices, ${model.stats.meshes} mesh(es), ${model.stats.materials} material(s).`)
    for (const w of model.warnings) toast('warning', w, undefined, 8000)
    return model
  } catch (err) {
    const e = err as ImportError
    toast('error', e.message ?? 'Import failed', e.detail ?? (err instanceof Error ? err.stack?.split('\n')[0] : String(err)))
    return null
  } finally {
    set({ busy: null })
  }
}

/** Installs a freshly imported model as the current creature (resets rig and markers). */
export function setImportedModel (model: ImportedModel, transform?: ModelTransform, markers?: MarkerPositions): void {
  disposeCreature()
  session.imported = model
  const t: ModelTransform = transform ?? { ...IDENTITY_TRANSFORM }
  if (transform === undefined) {
    // Auto-fit absurd scales (e.g. FBX in centimeters) and put the model on the ground.
    const box = computeBounds(model.meshes)
    const maxDim = box.getSize(new Vector3()).length()
    if (maxDim > 100 || maxDim < 0.01) t.scale = fitScale(model.meshes, 1.5)
    t.offset = centeringOffset(model.meshes, t)
  }
  history.clear()
  set({
    model: { name: model.name, format: model.format, stats: model.stats, warnings: model.warnings },
    transform: t,
    rig: { status: 'none', progress: 0, label: '' },
    selectedBone: null,
    activeAnim: null,
    playing: false,
    time: 0,
    duration: 0,
    projectName: get().projectId === null ? model.name : get().projectName,
    step: 'import',
    dirty: true
  })
  rebake()
  if (markers !== undefined) set({ markers, confirmed: Object.fromEntries(Object.keys(markers).map(k => [k, true])) })
  else resetMarkers(false)
  studio?.frame('persp')
}

function rebake (): void {
  if (session.imported === null) return
  session.baked = bakeTransform(session.imported.meshes, get().transform)
  session.collision = new CollisionMesh(session.baked)
  const box = computeBounds(session.baked)
  studio?.setSceneSize(box.getSize(new Vector3()).length(), box.getCenter(new Vector3()))
  if (studio !== null) {
    studio.showStatic(session.baked, session.collision)
    syncStudio(get(), null)
  }
}

export function updateTransform (patch: Partial<ModelTransform>, recenter = true): void {
  if (session.imported === null) return
  const prev = get().transform
  const next: ModelTransform = { ...prev, ...patch }
  if (recenter && patch.offset === undefined) next.offset = centeringOffset(session.imported.meshes, next)
  // Move markers along with the model so placements survive orientation tweaks.
  const delta = transformMatrix(next).multiply(transformMatrix(prev).invert())
  const moved: MarkerPositions = {}
  for (const [k, v] of Object.entries(get().markers)) {
    const p = new Vector3(...v).applyMatrix4(delta)
    moved[k] = [p.x, p.y, p.z]
  }
  invalidateRig()
  set({ transform: next, markers: moved, dirty: true })
  rebake()
}

export function rotateBy (axis: 0 | 1 | 2, degrees: number): void {
  const r = [...get().transform.rotation] as Vec3
  r[axis] = ((r[axis] + degrees) % 360 + 360) % 360
  updateTransform({ rotation: r })
}

export function resetTransform (): void {
  if (session.imported === null) return
  updateTransform({ ...IDENTITY_TRANSFORM, offset: undefined as unknown as Vec3 })
}

export function fitSize (target = 1.5): void {
  if (session.imported === null) return
  updateTransform({ scale: fitScale(session.imported.meshes, target) })
  studio?.frame('persp')
}

// ============================================================================ markers

export function setBodyType (id: BodyTypeId): void {
  if (id === get().bodyType) return
  invalidateRig(true)
  set({ bodyType: id, selectedMarker: null })
  resetMarkers(false)
}

export function resetMarkers (record = true): void {
  if (session.collision === null) return
  const before = get().markers
  const after = suggestMarkers(getTemplate(get().bodyType), session.collision)
  set({ markers: after, confirmed: {} })
  markRigStale()
  if (record) pushMarkerHistory('Reset markers', before, after)
}

let dragStart: MarkerPositions | null = null

function handleMarkerDrag (id: string, pos: Vec3, phase: 'start' | 'move' | 'end'): void {
  const st = get()
  if (phase === 'start') { dragStart = st.markers; return }
  const next = applyMarkerMove(st.markers, id, pos)
  set({ markers: next, confirmed: { ...st.confirmed, [id]: true, ...mirrorConfirm(id) } })
  if (phase === 'end' && dragStart !== null) {
    pushMarkerHistory('Move marker', dragStart, next)
    dragStart = null
    markRigStale()
  }
}

function mirrorConfirm (id: string): Record<string, boolean> {
  if (!get().symmetry) return {}
  const def = getTemplate(get().bodyType).markers.find(m => m.id === id)
  return def?.mirror !== undefined ? { [def.mirror]: true } : {}
}

/** Moves one marker; with symmetry on, center markers stay on the mid-plane and pairs mirror. */
export function applyMarkerMove (markers: MarkerPositions, id: string, pos: Vec3): MarkerPositions {
  const st = get()
  const tpl = getTemplate(st.bodyType)
  const def = tpl.markers.find(m => m.id === id)
  const next = { ...markers }
  const p: Vec3 = [...pos]
  if (st.symmetry && def?.side === 'C') p[0] = 0
  next[id] = p
  if (st.symmetry && def?.mirror !== undefined) next[def.mirror] = [-p[0], p[1], p[2]]
  return next
}

export function setMarkerPosition (id: string, pos: Vec3): void {
  const before = get().markers
  const after = applyMarkerMove(before, id, pos)
  set({ markers: after, confirmed: { ...get().confirmed, [id]: true } })
  pushMarkerHistory('Move marker', before, after)
  markRigStale()
}

export function mirrorLeftToRight (): void {
  const before = get().markers
  const after = { ...before }
  enforceSymmetry(getTemplate(get().bodyType), after, 0)
  set({ markers: after })
  pushMarkerHistory('Mirror markers', before, after)
  markRigStale()
}

/** Replaces all markers at once (e.g. a saved layout), as one undoable step. */
export function replaceMarkers (after: MarkerPositions, label: string): void {
  const before = get().markers
  set({ markers: after, confirmed: {} })
  markRigStale()
  pushMarkerHistory(label, before, after)
}

export function confirmMarker (id: string, value = true): void {
  set({ confirmed: { ...get().confirmed, [id]: value } })
}

function pushMarkerHistory (label: string, before: MarkerPositions, after: MarkerPositions): void {
  history.push({
    label,
    undo: () => { set({ markers: before }); markRigStale() },
    redo: () => { set({ markers: after }); markRigStale() }
  })
  set({ dirty: true })
}

export function undo (): void { const c = history.undo(); if (c !== null) toast('info', `Undo: ${c.label}`, undefined, 1500) }
export function redo (): void { const c = history.redo(); if (c !== null) toast('info', `Redo: ${c.label}`, undefined, 1500) }

// ============================================================================ rig + skin

function markRigStale (): void {
  if (get().rig.status === 'ready') set({ rig: { ...get().rig, status: 'stale' } })
}

function invalidateRig (clearCreature = true): void {
  if (clearCreature) disposeCreature()
  set({ rig: { status: 'none', progress: 0, label: '' }, activeAnim: null, playing: false })
}

function disposeCreature (): void {
  studio?.stop()
  session.creature?.meshes.forEach(m => m.geometry.dispose())
  session.creature = null
  session.rig = null
  session.info = null
  session.skins = null
  session.clips.clear()
}

export async function generateRig (): Promise<boolean> {
  const st = get()
  if (session.collision === null || session.imported === null) { toast('error', 'Import a model first.'); return false }
  const tpl = getTemplate(st.bodyType)
  const missing = requiredMarkers(tpl).filter(id => st.markers[id] === undefined)
  if (missing.length > 0) { toast('error', 'Some markers are missing.', missing.join(', ')); return false }
  set({ rig: { status: 'generating', progress: 0, label: 'Building skeleton' }, busy: null })
  try {
    const rig = buildRig(tpl, st.markers, { size: session.collision.diag, collision: session.collision })
    const spine = st.markers.spine ?? st.markers.pelvis ?? st.markers.body
    const halfWidth = spine !== undefined ? session.collision.thicknessAlong(spine, [1, 0, 0]) / 2 : undefined
    rig.metrics = { bodyHalfWidth: halfWidth !== undefined && halfWidth > 0 ? halfWidth : undefined }
    const res = await computeSkinAsync(skinRequestFromMeshes(session.baked, rig), (fraction, label) => {
      set({ rig: { status: 'generating', progress: fraction, label } })
    })
    disposeCreature()
    session.rig = rig
    session.info = analyzeRig(rig, rig.metrics?.bodyHalfWidth !== undefined ? { bodyHalfWidth: rig.metrics.bodyHalfWidth } : undefined)
    session.skins = res.perMesh
    session.creature = buildSkinnedCreature(session.baked, rig, res.perMesh, sanitizeForScene(get().projectName))
    set({
      rig: { status: 'ready', progress: 1, label: 'Done', stats: { bones: rig.bones.length, vertices: res.stats.vertices, ms: res.stats.ms, invisible: res.stats.invisibleVertices } },
      step: get().step === 'markers' || get().step === 'import' ? 'skin' : get().step,
      selectedBone: null,
      dirty: true
    })
    if (get().activeAnim === null) set({ activeAnim: 'idle' })
    refreshDisplay()
    toast('success', 'Rig generated', `${rig.bones.length} bones, weights computed for ${res.stats.vertices.toLocaleString()} vertices in ${(res.stats.ms / 1000).toFixed(1)} s.`)
    return true
  } catch (err) {
    set({ rig: { status: 'none', progress: 0, label: '' } })
    toast('error', 'Rig generation failed', err instanceof Error ? err.message : String(err))
    return false
  }
}

/**
 * Installs a rig and weights computed elsewhere (a project file or a batch job) on the current
 * model. Returns false when the weights do not match the model's meshes.
 */
export function installRig (rig: RigData, skins: SkinData[]): boolean {
  if (session.baked.length !== skins.length) return false
  for (let i = 0; i < skins.length; i++) {
    if (skins[i].indices.length !== session.baked[i].geometry.getAttribute('position').count * 4) return false
  }
  disposeCreature()
  session.rig = rig
  session.info = analyzeRig(rig, rig.metrics?.bodyHalfWidth !== undefined ? { bodyHalfWidth: rig.metrics.bodyHalfWidth } : undefined)
  session.skins = skins
  session.creature = buildSkinnedCreature(session.baked, rig, skins, sanitizeForScene(get().projectName))
  const vertices = skins.reduce((a, s) => a + s.indices.length / 4, 0)
  set({ rig: { status: 'ready', progress: 1, label: 'Done', stats: { bones: rig.bones.length, vertices, ms: 0, invisible: 0 } }, selectedBone: null })
  history.clear()
  refreshDisplay()
  return true
}

function sanitizeForScene (name: string): string {
  return name.replace(/[^A-Za-z0-9_-]+/g, '_') || 'Creature'
}

export function setStep (step: Step): void {
  const st = get()
  if ((step === 'markers' || step === 'skin' || step === 'animate') && st.model === null) { toast('info', 'Import a creature first.'); return }
  if (step === 'animate' && session.creature === null) { toast('info', 'Generate the rig first (step 3).'); return }
  if (step !== 'skin' && st.paint.active) set({ paint: { ...st.paint, active: false } })
  set({ step })
  if (step === 'skin' || step === 'markers') studio?.stop()
  refreshDisplay()
  if (step === 'animate') {
    if (get().activeAnim === null) set({ activeAnim: 'idle' })
    playActive()
  }
}

export function selectBone (i: number | null): void { set({ selectedBone: i }) }

function updateWeightView (): void {
  if (studio === null) return
  const st = get()
  if (!st.view.weights || session.skins === null || studio.displayMode !== 'skinned') { studio.setWeightColors(null); return }
  studio.setWeightColors(session.skins.map(s => weightColors(s, st.selectedBone)))
}

let strokeBefore: SkinData[] | null = null
function handlePaint (point: Vec3, phase: 'start' | 'move' | 'end'): void {
  if (session.skins === null || session.creature === null) return
  const st = get()
  if (phase === 'end') {
    if (strokeBefore !== null) {
      const before = strokeBefore
      const after = session.skins.map(s => ({ indices: s.indices.slice(), weights: s.weights.slice() }))
      history.push({ label: 'Paint weights', undo: () => restoreSkins(before), redo: () => restoreSkins(after) })
      strokeBefore = null
      set({ dirty: true })
    }
    return
  }
  if (st.selectedBone === null && st.paint.mode !== 'smooth') {
    if (phase === 'start') toast('info', 'Pick a bone first', 'Click a bone in the viewport or choose one from the list.')
    return
  }
  if (phase === 'start') strokeBefore = session.skins.map(s => ({ indices: s.indices.slice(), weights: s.weights.slice() }))
  const radius = st.paint.radius * (session.collision?.diag ?? 1)
  session.baked.forEach((m, i) => {
    const pos = m.geometry.getAttribute('position').array as Float32Array
    const changed = applyBrush(pos, session.skins![i], { center: point, radius, bone: st.selectedBone ?? 0, mode: st.paint.mode, strength: st.paint.strength * 0.35 })
    if (changed.length > 0) pushSkinToGpu(i)
  })
  updateWeightView()
}

function pushSkinToGpu (i: number): void {
  const sm = session.creature?.meshes[i]
  if (sm === undefined || session.skins === null) return
  const idx = sm.geometry.getAttribute('skinIndex')
  const w = sm.geometry.getAttribute('skinWeight')
  ;(idx.array as Uint16Array).set(session.skins[i].indices)
  ;(w.array as Float32Array).set(session.skins[i].weights)
  idx.needsUpdate = true
  w.needsUpdate = true
  studio?.requestRender()
}

function restoreSkins (data: SkinData[]): void {
  if (session.skins === null) return
  data.forEach((d, i) => { session.skins![i].indices.set(d.indices); session.skins![i].weights.set(d.weights); pushSkinToGpu(i) })
  updateWeightView()
}

/** Re-runs automatic weights (discarding manual paint) without changing the skeleton. */
export async function recomputeWeights (): Promise<void> { await generateRig() }

// ============================================================================ animation

function clipKey (a: AnimSetting): string { return `${a.id}|${a.intensity.toFixed(3)}` }

function clipFor (a: AnimSetting, speed = 1): AnimationClip | null {
  if (session.info === null) return null
  const tpl = templateById(a.id)
  if (tpl === undefined) return null
  if (speed === 1) {
    const key = clipKey(a)
    const cached = session.clips.get(key)
    if (cached !== undefined) return cached
    const clip = buildClip(session.info, tpl.create(session.info, { intensity: a.intensity }), a.name)
    session.clips.set(key, clip)
    return clip
  }
  return buildClip(session.info, tpl.create(session.info, { intensity: a.intensity }), a.name, { speed })
}

export function playActive (startTime = 0): void {
  const st = get()
  if (studio === null || session.creature === null || st.activeAnim === null) return
  const a = st.anims.find(x => x.id === st.activeAnim)
  if (a === undefined) return
  const clip = clipFor(a)
  if (clip === null) return
  if (studio.displayMode !== 'skinned') refreshDisplay()
  studio.play(clip, a.loop, a.speed * st.globalSpeed, startTime)
  set({ duration: clip.duration, time: startTime, playing: true })
}

export function selectAnimation (id: string): void {
  if (session.creature === null) { toast('info', 'Generate the rig first to preview animations.'); return }
  if (get().step !== 'animate') set({ step: 'animate' })
  set({ activeAnim: id })
  refreshDisplay()
  playActive()
}

export function updateAnim (id: string, patch: Partial<AnimSetting>): void {
  const anims = get().anims.map(a => (a.id === id ? { ...a, ...patch } : a))
  set({ anims, dirty: true })
  if (id !== get().activeAnim || studio === null) return
  const a = anims.find(x => x.id === id)!
  if (patch.intensity !== undefined) playActive(get().time)
  if (patch.speed !== undefined) studio.setTimeScale(a.speed * get().globalSpeed)
  if (patch.loop !== undefined) studio.setLoop(a.loop)
}

export function setAllSelected (selected: boolean): void {
  const body = getTemplate(get().bodyType)
  set({ anims: get().anims.map(a => ({ ...a, selected: selected && isAvailable(a.id, body) })), dirty: true })
}

export function togglePlay (): void {
  if (studio === null) return
  const st = get()
  if (st.activeAnim === null) { if (session.creature !== null) selectAnimation('idle'); return }
  if (studio.isPlaying) { studio.setPaused(true); set({ playing: false }) } else {
    if (studio.displayMode !== 'skinned' || st.step !== 'animate') { setStep('animate'); return }
    studio.setPaused(false); set({ playing: true })
  }
}

export function seek (t: number): void {
  if (studio === null) return
  studio.setPaused(true)
  studio.seek(t)
  set({ time: t, playing: false })
}

export function setGlobalSpeed (s: number): void {
  set({ globalSpeed: s })
  const a = get().anims.find(x => x.id === get().activeAnim)
  if (a !== undefined) studio?.setTimeScale(a.speed * s)
}

// ---- presets (stored in the browser)

export interface AnimPreset { name: string, anims: AnimSetting[] }
const PRESET_KEY = 'cas.animPresets.v1'

export function listPresets (): AnimPreset[] {
  try { return JSON.parse(localStorage.getItem(PRESET_KEY) ?? '[]') as AnimPreset[] } catch { return [] }
}

export function savePreset (name: string): void {
  const presets = listPresets().filter(p => p.name !== name)
  presets.push({ name, anims: get().anims })
  localStorage.setItem(PRESET_KEY, JSON.stringify(presets))
  toast('success', `Saved preset "${name}"`)
}

export function applyPreset (name: string): void {
  const p = listPresets().find(x => x.name === name)
  if (p === undefined) return
  const defaults = defaultAnimSettings()
  // Merge so presets saved before new templates existed still work.
  set({ anims: defaults.map(d => ({ ...d, ...(p.anims.find(a => a.id === d.id) ?? {}) })), dirty: true })
  session.clips.clear()
  if (get().activeAnim !== null) playActive()
  toast('info', `Applied preset "${name}"`)
}

export function deletePreset (name: string): void {
  localStorage.setItem(PRESET_KEY, JSON.stringify(listPresets().filter(p => p.name !== name)))
}

// ============================================================================ export

/** Builds the export clips (speed baked in) for the selected animations. */
export function exportClips (): Array<{ clip: AnimationClip, name: string, loop: boolean }> {
  const body = getTemplate(get().bodyType)
  return get().anims.filter(a => a.selected && isAvailable(a.id, body)).map(a => ({ clip: clipFor(a, a.speed)!, name: a.name, loop: a.loop })).filter(c => c.clip !== null)
}

export async function exportCurrentGlb (download = true): Promise<ExportResult | null> {
  const st = get()
  if (session.rig === null || session.skins === null) { toast('error', 'Nothing to export yet', 'Generate the rig first.'); return null }
  if (st.rig.status === 'stale') toast('warning', 'Markers changed since the rig was generated', 'Exporting the last generated rig. Click "Generate Rig" to apply your changes.')
  set({ busy: 'Exporting GLB…' })
  try {
    const res = await exportCreatureGlb({
      name: st.projectName,
      meshes: session.baked,
      rig: session.rig,
      skins: session.skins,
      clips: exportClips(),
      loopNaming: st.exportState.loopNaming
    })
    if (download) downloadBlob(new Blob([res.data], { type: 'model/gltf-binary' }), res.fileName)
    set({ exportState: { ...get().exportState, lastReport: res.report, lastFile: res.fileName } })
    toast('success', `Exported ${res.fileName}`, `${res.report.joints} bones, ${res.report.animations.length} animations, ${(res.report.fileSize / 1024).toFixed(0)} KB — validated.`)
    return res
  } catch (err) {
    const e = err as ExportError
    set({ exportState: { ...get().exportState, lastReport: e.report ?? null } })
    toast('error', 'Export failed', e.message)
    return null
  } finally {
    set({ busy: null })
  }
}

export function downloadBlob (blob: Blob, name: string): void {
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = name
  document.body.appendChild(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 10000)
}

export function frameView (view: 'persp' | 'front' | 'side' | 'top'): void { studio?.frame(view) }
export function getStudio (): Studio | null { return studio }

/** Rotation matrix used when markers need to follow a transform (exported for tests). */
export function deltaMatrix (a: ModelTransform, b: ModelTransform): Matrix4 {
  return transformMatrix(b).multiply(transformMatrix(a).invert())
}
