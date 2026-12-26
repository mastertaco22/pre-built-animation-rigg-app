// "Create from photo" mode: talks to the photo-to-3D engine through the desktop bridge
// (electron/engine.cjs). In a plain browser there is no engine and the mode explains that.
import { create } from 'zustand'
import { desktop, importFiles, toast } from './app'

export interface EngineResult<T> { ok: boolean, value?: T, code?: string, error?: string }

export interface GpuAssessment { ok: boolean, gpu: { name: string, vramGB: number, driver: string } | null, lowMemory?: boolean, reason: string }

export interface EngineStatus {
  platform: string
  gpu: GpuAssessment
  installed: boolean
  installing: boolean
  modelsPresent: boolean
  engineDir: string
  freeGB: number | null
  ramGB: number
  sizesGB: { packages: number, models: number }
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
}

/** One line for the result card: what the texture took from the photo. */
export function describePhotoUse (p: PhotoUse | undefined): string {
  const pct = (x: number | undefined): string => `${Math.round((x ?? 0) * 100)} %`
  if (p?.used === undefined) return 'painted from generated views only'
  const fit = `outline match ${pct(p.overlap)}`
  if (p.used === 'no') return `photo not used, Hunyuan3D's own texture kept (${p.reason ?? fit}). Another Variation may fit better.`
  if (p.used === 'colours') return `colours matched to the photo (${fit}, too low to paint the photo on)`
  const az = Math.round(p.azimuth ?? 0)
  const side = az === 0 ? 'from the front' : `${Math.abs(az)}° to the ${az > 0 ? 'side' : 'other side'}`
  return `photo painted on (taken ${side}, ${fit}, agrees on ${pct(p.agreement)})`
}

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
  downloadModels: () => Promise<EngineResult<EngineStatus>>
  cutout: (data: Uint8Array, name: string, keepBackground: boolean) => Promise<EngineResult<{ png: Uint8Array, coverage: number }>>
  generate: (o: { faces: number, texture: number, textured: boolean, seed: number, photoMatch: boolean, cleanColors: boolean }) => Promise<EngineResult<{ glb: Uint8Array, stats: GenerateStats }>>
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

interface CreateState {
  mode: 'rig' | 'create'
  status: EngineStatus | null
  busy: Busy
  progress: EngineProgress | null
  startedAt: number | null
  error: { code: string, text: string } | null
  photoName: string | null
  photoUrl: string | null
  cutoutUrl: string | null
  keepBackground: boolean
  faces: number
  texture: 1024 | 2048
  textured: boolean
  /** Bake the photo itself into the texture (engine/photo_bake.py); off = Tencent's bake. */
  photoMatch: boolean
  /** Flatten blotches into clean colour regions and lift saturation (photo_bake.clean_texture). */
  cleanColors: boolean
  seed: number
  result: { name: string, glb: Uint8Array, stats: GenerateStats } | null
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
  keepBackground: false,
  faces: 3400,
  texture: 2048,
  textured: true,
  photoMatch: true,
  cleanColors: true,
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

export function setMode (mode: 'rig' | 'create'): void {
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

export async function cancel (): Promise<void> {
  await engine?.cancel()
}

function revoke (url: string | null): void { if (url !== null) URL.revokeObjectURL(url) }

export async function choosePhoto (file: File): Promise<void> {
  if (engine === null) return
  const data = new Uint8Array(await file.arrayBuffer())
  revoke(get().photoUrl); revoke(get().cutoutUrl)
  set({ photoName: file.name, photoUrl: URL.createObjectURL(file), cutoutUrl: null, result: null })
  await makeCutout(data, file.name)
}

let lastPhoto: { data: Uint8Array, name: string } | null = null
async function makeCutout (data: Uint8Array, name: string): Promise<void> {
  if (engine === null) return
  lastPhoto = { data, name }
  const r = await runBusy('cutout', () => engine.cutout(data, name, get().keepBackground))
  if (r !== null) {
    revoke(get().cutoutUrl)
    set({ cutoutUrl: URL.createObjectURL(new Blob([r.png as Uint8Array<ArrayBuffer>], { type: 'image/png' })) })
  }
}

export async function setKeepBackground (keep: boolean): Promise<void> {
  set({ keepBackground: keep })
  if (lastPhoto !== null) await makeCutout(lastPhoto.data, lastPhoto.name)
}

export function setOptions (p: Partial<Pick<CreateState, 'faces' | 'texture' | 'textured' | 'photoMatch' | 'cleanColors' | 'seed'>>): void { set(p) }

export function baseName (photoName: string | null): string {
  const b = (photoName ?? 'model').replace(/\.[^.]+$/, '').replace(/[^\w\- ]+/g, '').trim()
  return b === '' ? 'model' : b
}

export async function generate (): Promise<void> {
  if (engine === null || get().cutoutUrl === null) return
  const { faces, texture, textured, photoMatch, cleanColors, seed } = get()
  const r = await runBusy('generate', () => engine.generate({ faces, texture, textured, photoMatch, cleanColors, seed }))
  if (r !== null) {
    set({ result: { name: baseName(get().photoName), glb: r.glb, stats: r.stats } })
    toast('success', 'Model created', `${r.stats.triangles.toLocaleString()} triangles in ${formatSeconds(r.stats.seconds)}`)
  }
}

/** Sends the generated model to the rigger (where "Rig automatically" picks it up). */
export async function rigResult (): Promise<void> {
  const res = get().result
  if (res === null) return
  set({ mode: 'rig' })
  await importFiles([new File([res.glb as Uint8Array<ArrayBuffer>], `${res.name}.glb`, { type: 'model/gltf-binary' })])
}

export async function saveResult (): Promise<void> {
  const res = get().result
  if (res === null || desktop === null) return
  const path = await desktop.saveFile(`${res.name}.glb`, res.glb, 'GLB model', ['glb'])
  if (path !== null) toast('success', `Saved ${path.split(/[\\/]/).pop()}`, path, { path })
}

export function formatSeconds (s: number): string {
  if (s < 60) return `${Math.round(s)} s`
  const m = Math.floor(s / 60)
  return `${m} min ${Math.round(s - m * 60)} s`
}

/** Text for the progress line. */
export function progressText (busy: Busy, p: EngineProgress | null): string {
  const base = p?.message ?? ({ status: 'Checking…', install: 'Installing…', models: 'Downloading the models…', cutout: 'Removing the background…', generate: 'Starting…' } as Record<string, string>)[busy ?? ''] ?? ''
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
