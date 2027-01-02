// "Create from photo" mode: talks to the photo-to-3D engine through the desktop bridge
// (electron/engine.cjs). In a plain browser there is no engine and the mode explains that.
import { create } from 'zustand'
import { desktop, importFiles, toast } from './app'
import { symmetricModel, withSides, type Posed, type Sides } from '../core/pose/symmetricModel'

export interface EngineResult<T> { ok: boolean, value?: T, code?: string, error?: string }

export interface GpuAssessment { ok: boolean, gpu: { name: string, vramGB: number, driver: string } | null, lowMemory?: boolean, reason: string }

export interface EngineStatus {
  platform: string
  gpu: GpuAssessment
  installed: boolean
  installing: boolean
  modelsPresent: boolean
  /** The shape model for side and back pictures is downloaded. */
  viewsPresent?: boolean
  engineDir: string
  freeGB: number | null
  ramGB: number
  sizesGB: { packages: number, models: number, views?: number }
  nativeAvailable: boolean
  versions: { torch: string, hunyuan3d: string }
}

export interface GenerateStats {
  vertices: number
  triangles: number
  highTriangles: number
  textured: boolean
  seconds: number
  times: Record<string, number>
  peakMB: number | null
  /** How the photo was used for the texture (engine/photo_bake.py); absent from older engines. */
  photo?: PhotoUse
  /** A second pair of legs, repeated from the back picture, was left out, going by a side picture or by
   * the front photo alone (engine/double_legs.py); null: nothing to correct. */
  legsCorrected?: 'side' | 'front' | null
}

export interface PhotoUse {
  used?: 'projected' | 'colours' | 'no'
  overlap?: number
  elevation?: number
  azimuth?: number
  agreement?: number
  likeness?: number
  reason?: string
  color_error_before?: number
  color_error_after?: number
  /** Share of the hidden texels painted from their mirror image (photo_bake.mirror_hidden_side). */
  mirrored?: number
  /** Share of the half seen at a slant that took the other half's markings (photo_bake.match_halves). */
  matched?: number
  /** How strong the photo's perspective is (0: flat). */
  perspective?: number
  /** Share of the model that is mirror-symmetric. */
  symmetric?: number
  /** The side and back pictures (photo_bake.add_views). */
  views?: Array<{ name: ViewName, used: boolean, overlap: number, azimuth: number }>
}

/** The extra pictures of a creature. Left and right are its own; its left side looks left in the picture. */
export type ViewName = 'left' | 'back' | 'right'
export const VIEWS: ReadonlyArray<{ name: ViewName, label: string, hint: string }> = [
  { name: 'left', label: 'Side, looking left', hint: 'From the side, with its nose pointing to the left of the picture' },
  { name: 'back', label: 'Back', hint: 'From straight behind' },
  { name: 'right', label: 'Side, looking right', hint: 'From the side, with its nose pointing to the right of the picture' }
]

/** One line for the result card: what the texture took from the photo and the side and back pictures. */
export function describePhotoUse (p: PhotoUse | undefined): string {
  const names = (used: boolean): string => (p?.views ?? []).filter(v => v.used === used)
    .map(v => v.name === 'back' ? 'back' : `${v.name} side`).join(', ')
  const on = names(true); const off = names(false)
  return describeMainPhoto(p) + (on !== '' ? `; also painted on: ${on}` : '') +
    (off !== '' ? `; did not fit the shape, so not painted on: ${off}` : '')
}

function describeMainPhoto (p: PhotoUse | undefined): string {
  const pct = (x: number | undefined): string => `${Math.round((x ?? 0) * 100)} %`
  if (p?.used === undefined) return 'painted from generated views only'
  const fit = `outline match ${pct(p.overlap)}`
  if (p.used === 'no') return `photo not used, Hunyuan3D's own texture kept (${p.reason ?? fit}). Another Variation may fit better.`
  const mirror = (p.matched ?? 0) > 0.5
    ? '; both sides matched to the photo\'s best side'
    : (p.mirrored ?? 0) > 0 ? '; hidden side mirrored from the photo\'s side' : ''
  if (p.used === 'colours') return `colours matched to the photo (${fit}, too low to paint the photo on)${mirror}`
  const az = Math.round(p.azimuth ?? 0)
  const side = az === 0 ? 'from the front' : `${Math.abs(az)}° to the ${az > 0 ? 'side' : 'other side'}`
  return `photo painted on (taken ${side}, ${fit}, agrees on ${pct(p.agreement)})${mirror}`
}

/** A finding of the photo preparation (engine/photo_prep.py). */
export interface PrepNote { level: 'info' | 'warn', text: string }

export interface EngineProgress {
  phase?: string
  step?: string
  stage?: string
  message?: string
  downloadedMB?: number
  totalMB?: number | null
}

export interface EngineBridge {
  status: () => Promise<EngineResult<EngineStatus>>
  install: () => Promise<EngineResult<EngineStatus>>
  downloadModels: (views?: boolean) => Promise<EngineResult<EngineStatus>>
  cutout: (data: Uint8Array, name: string, keepBackground: boolean, upscale: boolean, tidy: boolean, view?: ViewName) => Promise<EngineResult<{ png: Uint8Array, source: Uint8Array, coverage: number, notes: PrepNote[] }>>
  setCutout: (png: Uint8Array, view?: ViewName) => Promise<EngineResult<boolean>>
  generate: (o: { faces: number, texture: number, textured: boolean, seed: number, photoMatch: boolean, cleanColors: boolean, mirrorHidden: boolean, views: ViewName[] }) => Promise<EngineResult<{ glb: Uint8Array, stats: GenerateStats }>>
  cancel: () => Promise<EngineResult<boolean>>
  openFolder: () => Promise<EngineResult<string>>
  log: () => Promise<EngineResult<string>>
  uninstall: () => Promise<EngineResult<boolean>>
  onProgress: (cb: (p: EngineProgress) => void) => () => void
}

export const engine: EngineBridge | null = (desktop as unknown as { engine?: EngineBridge } | null)?.engine ?? null

export type Busy = null | 'status' | 'install' | 'models' | 'cutout' | 'generate'

/** Triangle presets: Meshy's low-poly models are around 3,000-3,500 triangles. */
export const DETAIL_PRESETS = [
  { faces: 1500, label: 'Very low (1,500)' },
  { faces: 3400, label: 'Low poly (3,400)' },
  { faces: 8000, label: 'Medium (8,000)' },
  { faces: 20000, label: 'High (20,000)' }
] as const

export interface CreateResult {
  name: string
  /** The model as generated, in the photo's pose. */
  original: Uint8Array
  /** The model in a symmetric pose (core/pose/symmetricModel.ts); null when that failed. */
  posed: Posed | null
  /** Why there is no symmetric version. */
  poseError?: string
  /** The user asked for the photo's pose instead. */
  keepPose: boolean
  /** Which versions were changed in the editor. */
  edited?: { original?: true, posed?: true }
  stats: GenerateStats
}

/** The app's tabs. */
export type AppMode = 'rig' | 'create' | 'view'

/** A prepared side or back picture. */
export interface ViewPicture {
  file: { data: Uint8Array, name: string }
  cutoutUrl: string
  sourceUrl: string
  notes: PrepNote[]
  touchedUp: boolean
}

interface CreateState {
  mode: AppMode
  status: EngineStatus | null
  busy: Busy
  progress: EngineProgress | null
  startedAt: number | null
  error: { code: string, text: string } | null
  photoName: string | null
  photoUrl: string | null
  cutoutUrl: string | null
  /** The picture behind the cut-out (same square, not cut), for the touch-up brush's restore. */
  sourceUrl: string | null
  prepNotes: PrepNote[]
  /** True once the touch-up brush changed the cut-out. */
  touchedUp: boolean
  /** Side and back pictures of the same creature (optional). */
  views: Partial<Record<ViewName, ViewPicture>>
  /** The view whose picture is being prepared. */
  preparing: ViewName | null
  keepBackground: boolean
  /** Make small subjects 4x bigger (Real-ESRGAN) before the models see them. */
  upscale: boolean
  /** Remove parts of the cut-out not attached to the subject. */
  tidy: boolean
  faces: number
  texture: 1024 | 2048
  textured: boolean
  /** Bake the photo itself into the texture (engine/photo_bake.py); off = Tencent's bake. */
  photoMatch: boolean
  /** Flatten blotches into clean colour regions and lift saturation (photo_bake.clean_texture). */
  cleanColors: boolean
  /** Paint the side the photo does not show from its mirror image (photo_bake.mirror_sides). */
  mirrorHidden: boolean
  seed: number
  result: CreateResult | null
  licenseAccepted: boolean
}

const LICENSE_KEY = 'car.hunyuanLicenseAccepted'

export const useCreate = create<CreateState>(() => ({
  mode: 'rig',
  status: null,
  busy: null,
  progress: null,
  startedAt: null,
  error: null,
  photoName: null,
  photoUrl: null,
  cutoutUrl: null,
  sourceUrl: null,
  prepNotes: [],
  touchedUp: false,
  views: {},
  preparing: null,
  keepBackground: false,
  upscale: true,
  tidy: true,
  faces: 3400,
  texture: 2048,
  textured: true,
  photoMatch: true,
  cleanColors: true,
  mirrorHidden: true,
  seed: 1234,
  result: null,
  licenseAccepted: readLicense()
}))

const get = useCreate.getState
const set = useCreate.setState

function readLicense (): boolean {
  try { return globalThis.localStorage?.getItem(LICENSE_KEY) === '1' } catch { return false }
}

export function acceptLicense (): void {
  try { globalThis.localStorage?.setItem(LICENSE_KEY, '1') } catch {}
  set({ licenseAccepted: true })
}

export function setMode (mode: AppMode): void {
  set({ mode })
  if (mode === 'create' && engine !== null && get().status === null) void refreshStatus()
}

let unsubscribe: (() => void) | null = null
function listen (): void {
  if (engine === null || unsubscribe !== null) return
  unsubscribe = engine.onProgress(p => set({ progress: p }))
}

async function runBusy<T> (busy: Busy, fn: () => Promise<EngineResult<T>>): Promise<T | null> {
  if (get().busy !== null) return null
  listen()
  set({ busy, progress: null, error: null, startedAt: Date.now() })
  try {
    const r = await fn()
    if (!r.ok) {
      if (r.code !== 'cancelled') set({ error: { code: r.code ?? 'error', text: r.error ?? 'Something went wrong.' } })
      return null
    }
    return r.value as T
  } catch (e) {
    set({ error: { code: 'error', text: e instanceof Error ? e.message : String(e) } })
    return null
  } finally {
    set({ busy: null, progress: null, startedAt: null })
  }
}

export async function refreshStatus (): Promise<void> {
  if (engine === null) return
  const s = await runBusy('status', () => engine.status())
  if (s !== null) set({ status: s })
}

export async function installEngine (): Promise<void> {
  if (engine === null) return
  const s = await runBusy('install', () => engine.install())
  if (s !== null) { set({ status: s }); toast('success', 'Engine installed', 'Next: download the models.') }
}

export async function downloadModels (): Promise<void> {
  if (engine === null) return
  const s = await runBusy('models', () => engine.downloadModels())
  if (s !== null) { set({ status: s }); toast('success', 'Models downloaded', 'You can create models from photos now.') }
}

/** Downloads the shape model for side and back pictures. */
export async function downloadViewModel (): Promise<void> {
  if (engine === null) return
  const s = await runBusy('models', () => engine.downloadModels(true))
  if (s !== null) { set({ status: s }); toast('success', 'Model downloaded', 'Side and back pictures can be used now.') }
}

export async function cancel (): Promise<void> {
  await engine?.cancel()
}

function revoke (url: string | null): void { if (url !== null) URL.revokeObjectURL(url) }

export async function choosePhoto (file: File): Promise<void> {
  if (engine === null) return
  const data = new Uint8Array(await file.arrayBuffer())
  revoke(get().photoUrl); revoke(get().cutoutUrl); revoke(get().sourceUrl)
  for (const { name } of VIEWS) removeView(name) // another creature
  set({ photoName: file.name, photoUrl: URL.createObjectURL(file), cutoutUrl: null, sourceUrl: null, prepNotes: [], touchedUp: false, result: null })
  await makeCutout(data, file.name)
}

let lastPhoto: { data: Uint8Array, name: string } | null = null
async function makeCutout (data: Uint8Array, name: string): Promise<void> {
  if (engine === null) return
  lastPhoto = { data, name }
  const { keepBackground, upscale, tidy } = get()
  const r = await runBusy('cutout', () => engine.cutout(data, name, keepBackground, upscale, tidy))
  if (r !== null) {
    revoke(get().cutoutUrl); revoke(get().sourceUrl)
    set({
      cutoutUrl: URL.createObjectURL(new Blob([r.png as Uint8Array<ArrayBuffer>], { type: 'image/png' })),
      sourceUrl: URL.createObjectURL(new Blob([r.source as Uint8Array<ArrayBuffer>], { type: 'image/png' })),
      prepNotes: r.notes,
      touchedUp: false
    })
  }
}

/** Adds a side or back picture: its background is removed like the photo's. */
export async function chooseView (view: ViewName, file: File): Promise<void> {
  if (get().busy !== null) return
  await prepareView(view, { data: new Uint8Array(await file.arrayBuffer()), name: file.name })
}

async function prepareView (view: ViewName, file: ViewPicture['file']): Promise<void> {
  if (engine === null) return
  const { keepBackground, upscale, tidy } = get()
  set({ preparing: view })
  const r = await runBusy('cutout', () => engine.cutout(file.data, file.name, keepBackground, upscale, tidy, view))
  set({ preparing: null })
  // A picture that could not be prepared is not used: an older one in the same place would be a surprise.
  removeView(view)
  if (r === null) return
  const url = (png: Uint8Array): string => URL.createObjectURL(new Blob([png as Uint8Array<ArrayBuffer>], { type: 'image/png' }))
  set({ views: { ...get().views, [view]: { file, cutoutUrl: url(r.png), sourceUrl: url(r.source), notes: r.notes, touchedUp: false } } })
}

export function removeView (view: ViewName): void {
  const { [view]: gone, ...views } = get().views
  if (gone === undefined) return
  revoke(gone.cutoutUrl); revoke(gone.sourceUrl)
  set({ views })
}

/** Prepares every picture again, after a preparation option changed. */
async function prepareAgain (): Promise<void> {
  if (lastPhoto !== null) await makeCutout(lastPhoto.data, lastPhoto.name)
  for (const { name } of VIEWS) {
    const v = get().views[name]
    if (v !== undefined) await prepareView(name, v.file)
  }
}

export async function setKeepBackground (keep: boolean): Promise<void> {
  set({ keepBackground: keep })
  await prepareAgain()
}

/** Changes a preparation option and prepares the photo again (this drops touch-ups). */
export async function setPrep (p: Partial<Pick<CreateState, 'upscale' | 'tidy'>>): Promise<void> {
  set(p)
  await prepareAgain()
}

/** Saves the touch-up brush's result as the cut-out the models will see. */
export async function saveTouchUp (png: Uint8Array, view?: ViewName): Promise<boolean> {
  if (engine === null) return false
  const r = await engine.setCutout(png, view)
  if (r.ok && view !== undefined) {
    const v = get().views[view]
    if (v === undefined) return true
    revoke(v.cutoutUrl)
    const cutoutUrl = URL.createObjectURL(new Blob([png as Uint8Array<ArrayBuffer>], { type: 'image/png' }))
    set({ views: { ...get().views, [view]: { ...v, cutoutUrl, touchedUp: true } } })
    return true
  }
  if (r.ok) {
    revoke(get().cutoutUrl)
    set({ cutoutUrl: URL.createObjectURL(new Blob([png as Uint8Array<ArrayBuffer>], { type: 'image/png' })), touchedUp: true, result: null })
    return true
  }
  set({ error: { code: r.code ?? 'error', text: r.error ?? 'Could not save the touched-up picture.' } })
  return false
}

export function setOptions (p: Partial<Pick<CreateState, 'faces' | 'texture' | 'textured' | 'photoMatch' | 'cleanColors' | 'mirrorHidden' | 'seed'>>): void { set(p) }

export function baseName (photoName: string | null): string {
  const b = (photoName ?? 'model').replace(/\.[^.]+$/, '').replace(/[^\w\- ]+/g, '').trim()
  return b === '' ? 'model' : b
}

export async function generate (): Promise<void> {
  if (engine === null || get().cutoutUrl === null) return
  const { faces, texture, textured, photoMatch, cleanColors, mirrorHidden, seed } = get()
  const name = baseName(get().photoName)
  const views = VIEWS.map(v => v.name).filter(v => get().views[v] !== undefined)
  const r = await runBusy('generate', async () => {
    const made = await engine.generate({ faces, texture, textured, photoMatch, cleanColors, mirrorHidden, seed, views })
    if (!made.ok || made.value === undefined) return { ok: false, code: made.code, error: made.error }
    const { glb, stats } = made.value
    const result: CreateResult = { name, original: glb, posed: null, keepPose: false, stats }
    try {
      set({ progress: { message: 'Putting the model in a symmetrical pose…' } })
      result.posed = await symmetricModel(glb, name, photoCamera(stats.photo), (_f, label) => set({ progress: { message: `Symmetrical pose: ${label}` } }), mirrorHidden, shownFrom(stats.photo))
    } catch (e) {
      // The generated model is still good: keep it, and say so.
      result.poseError = e instanceof Error ? e.message : String(e)
    }
    return { ok: true, value: result }
  })
  if (r !== null) {
    set({ result: r })
    toast('success', 'Model created', `${r.stats.triangles.toLocaleString()} triangles in ${formatSeconds(r.stats.seconds)}`)
  }
}

/**
 * Direction from the generated model toward the camera that took the photo, in the model's
 * axes. Hunyuan3D builds the shape as seen from the front (+Z); when the texture step matched
 * the photo to a slightly different view, that view's azimuth is used (azimuth 90 = camera
 * on +X of the saved model, engine/photo_bake.py).
 */
export function photoCamera (p: PhotoUse | undefined): [number, number, number] {
  const matched = p?.used === 'projected' || p?.used === 'colours'
  const az = (matched ? p?.azimuth ?? 0 : 0) * Math.PI / 180
  return [Math.sin(az), 0, Math.cos(az)]
}

/**
 * Where the pictures together show the creature from: the photo's direction, drawn toward a side
 * that has its own picture. Decides which side is cloned.
 */
export function shownFrom (p: PhotoUse | undefined): [number, number, number] {
  const sum = photoCamera(p)
  for (const v of p?.views ?? []) {
    if (!v.used || v.name === 'back') continue
    sum[0] += Math.sin(v.azimuth * Math.PI / 180); sum[2] += Math.cos(v.azimuth * Math.PI / 180)
  }
  const length = Math.hypot(sum[0], sum[2])
  return length > 1e-3 ? [sum[0] / length, 0, sum[2] / length] : photoCamera(p)
}

/** The model to rig or save: in the symmetric pose, unless there is none or the user wants the photo's pose. */
export function finishedModel (r: CreateResult): { glb: Uint8Array, camera: [number, number, number] } {
  // The posed model is turned to face straight ahead (+Z).
  return r.posed !== null && !r.keepPose ? { glb: r.posed.glb, camera: [0, 0, 1] } : { glb: r.original, camera: photoCamera(r.stats.photo) }
}

export function setKeepPhotoPose (keepPose: boolean): void {
  const res = get().result
  if (res !== null) set({ result: { ...res, keepPose } })
}

let sidesAsked = 0
/** Clones the other side, or none. Starts from the model as it was made, so edits to the shown one are lost. */
export async function setSides (sides: Sides): Promise<void> {
  const res = get().result
  if (res === null || res.posed === null || res.posed.sides === sides) return
  const asked = ++sidesAsked
  try {
    const posed = await withSides(res.posed, res.name, sides)
    if (asked !== sidesAsked || get().result !== res) return // something else was chosen or made meanwhile
    set({ result: { ...res, posed, edited: { ...res.edited, posed: undefined } } })
  } catch (e) {
    toast('error', 'Could not clone that side', e instanceof Error ? e.message : String(e))
  }
}

/** Size of the model that is shown. */
export function shownSize (r: CreateResult): { triangles: number, vertices: number } {
  return r.posed !== null && !r.keepPose ? r.posed : r.stats
}

/** Puts a model changed in the editor in place of the one that is shown. */
export function replaceFinished (r: CreateResult, glb: Uint8Array, triangles: number, vertices: number): void {
  if (get().result !== r) return // another model was made in the meantime
  set({
    result: r.posed !== null && !r.keepPose
      ? { ...r, posed: { ...r.posed, glb, triangles, vertices }, edited: { ...r.edited, posed: true } }
      : { ...r, stats: { ...r.stats, triangles, vertices }, original: glb, edited: { ...r.edited, original: true } }
  })
}

/** One line for the result card: how the pose was made symmetric. */
export function describePose (r: CreateResult): string {
  if (r.posed === null) return `as in the photo (making it symmetrical failed: ${r.poseError ?? 'unknown error'})`
  if (r.keepPose) return 'as in the photo'
  const { sides, pose: { tpose, straightened, before, after, reason, shapeKept } } = r.posed
  if (sides !== 'made') return `symmetrical${tpose ? ', T-pose' : ''}: its ${sides} side is cloned onto the ${sides === 'left' ? 'right' : 'left'}`
  if (r.posed.pose.broken === true) return 'as made: no clean cut through the middle was found, so nothing was cloned'
  if (shapeKept && !straightened) return 'already symmetrical, kept as made'
  const pct = (x: number): string => `${Math.round(x * 100)} %`
  const how = tpose ? 'T-pose' : straightened ? 'limbs evened out' : 'left and right evened out'
  const armless = !straightened && reason !== undefined && /arms|pair/.test(reason) ? `; no T-pose: ${reason}` : ''
  return `${after >= 0.9 ? 'symmetrical' : 'partly symmetrical'}, ${how} (${pct(before)} → ${pct(after)} of the surface mirrors)${armless}`
}

/** Sends the generated model to the rigger (where "Rig automatically" picks it up). */
export async function rigResult (): Promise<void> {
  const res = get().result
  if (res === null) return
  set({ mode: 'rig' })
  const { glb, camera } = finishedModel(res)
  await importFiles([new File([glb as Uint8Array<ArrayBuffer>], `${res.name}.glb`, { type: 'model/gltf-binary' })], { camera, posedAs: res.posed !== null && !res.keepPose ? res.posed.pose.bodyType : undefined })
}

export async function saveResult (): Promise<void> {
  const res = get().result
  if (res === null || desktop === null) return
  const path = await desktop.saveFile(`${res.name}.glb`, finishedModel(res).glb, 'GLB model', ['glb'])
  if (path !== null) toast('success', `Saved ${path.split(/[\\/]/).pop()}`, path, { path })
}

export function formatSeconds (s: number): string {
  if (s < 60) return `${Math.round(s)} s`
  const m = Math.floor(s / 60)
  return `${m} min ${Math.round(s - m * 60)} s`
}

/** Text for the progress line. */
export function progressText (busy: Busy, p: EngineProgress | null): string {
  const base = p?.message ?? ({ status: 'Checking…', install: 'Installing…', models: 'Downloading the models…', cutout: 'Preparing the picture…', generate: 'Starting…' } as Record<string, string>)[busy ?? ''] ?? ''
  if (p?.downloadedMB !== undefined) {
    const total = p.totalMB !== null && p.totalMB !== undefined ? ` of ${fmtMB(p.totalMB)}` : ''
    return `${base} ${fmtMB(p.downloadedMB)}${total}`
  }
  return base
}

function fmtMB (mb: number): string { return mb >= 1024 ? `${(mb / 1024).toFixed(1)} GB` : `${mb} MB` }

/** Advice for an error code from the engine. */
export function errorAdvice (code: string): string | null {
  switch (code) {
    case 'ram': return 'The engine stopped before Windows ran out of memory. With 16 GB, close other programs first; a 1024 texture also helps.'
    case 'memory': return 'Tip: a 1024 texture or turning off textures uses less graphics memory.'
    case 'offline': return 'The first install and the model download need the internet; after that it works offline.'
    case 'no-gpu': return 'You can still make an untextured shape: turn off "Paint texture".'
    case 'crashed': return 'Open the log for details. Restarting the app often helps after a driver problem.'
    default: return null
  }
}
