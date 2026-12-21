/**
 * Projects and the bulk workflow: save / open .creature project files, reusable marker layouts,
 * a queue of several creatures, batch auto-rigging and batch export.
 */
import JSZip from 'jszip'
import { useStudio, toast, defaultAnimSettings, type QueueItem } from './store'
import { session, importFiles, setImportedModel, installRig, downloadBlob, setStep, replaceMarkers } from './controller'
import type { ImportSource } from '../core/import/ModelImporter'
import { importModelFromSources } from '../core/import/ModelImporter'
import { loadProjectFile, saveProjectFile, PROJECT_EXTENSION, type ProjectData } from '../core/project/projectFile'
import { autoRigProject, exportProject, newProject } from '../core/project/batch'
import { applyLayout, makeLayout, type MarkerLayout } from '../core/rig/layout'
import { getTemplate } from '../core/rig/templates'
import type { AnimSetting } from '../core/anim/settings'

const get = useStudio.getState
const set = useStudio.setState

// ============================================================================ capture / restore

/** Snapshot of the creature being edited, or null when no model is loaded. */
export function captureProject (): ProjectData | null {
  const st = get()
  if (session.imported === null) return null
  const rigged = session.rig !== null && session.skins !== null
  return {
    name: st.projectName,
    bodyType: st.bodyType,
    transform: { ...st.transform },
    markers: { ...st.markers },
    confirmed: { ...st.confirmed },
    anims: st.anims.map(a => ({ ...a })),
    loopNaming: st.exportState.loopNaming,
    rig: rigged ? session.rig : null,
    skins: rigged ? session.skins : null,
    sources: session.imported.sources
  }
}

/** Merges saved animation settings with the current library (new templates get defaults). */
function mergeAnims (saved: AnimSetting[]): AnimSetting[] {
  return defaultAnimSettings().map(d => ({ ...d, ...(saved.find(a => a.id === d.id) ?? {}) }))
}

/** Loads a project into the editor. */
export async function loadProjectData (p: ProjectData): Promise<boolean> {
  set({ busy: `Opening ${p.name}…` })
  try {
    const model = await importModelFromSources(p.sources)
    // Body type first, so the viewport shows the right marker set for the restored markers.
    set({ bodyType: p.bodyType, selectedMarker: null })
    setImportedModel(model, p.transform, p.markers)
    set({
      confirmed: { ...p.confirmed },
      anims: mergeAnims(p.anims),
      exportState: { ...get().exportState, loopNaming: p.loopNaming, lastReport: null, lastFile: null },
      projectName: p.name
    })
    let rigOk = false
    if (p.rig !== null && p.skins !== null) {
      rigOk = installRig(p.rig, p.skins)
      if (!rigOk) toast('warning', 'The saved weights do not match the model', 'Click "Generate rig" to compute them again.')
    }
    setStep(rigOk ? 'animate' : 'markers')
    if (rigOk && get().activeAnim === null) set({ activeAnim: 'idle' })
    set({ dirty: false })
    return true
  } catch (err) {
    toast('error', `Could not open "${p.name}"`, err instanceof Error ? err.message : String(err))
    return false
  } finally {
    set({ busy: null })
  }
}

// ============================================================================ project files

function fileNameFor (name: string): string {
  return `${name.replace(/[^A-Za-z0-9_ -]+/g, '_').trim() || 'Creature'}${PROJECT_EXTENSION}`
}

/** Saves the current creature as a .creature project file (download). */
export async function saveProject (): Promise<Uint8Array | null> {
  const p = captureProject()
  if (p === null) { toast('error', 'Nothing to save', 'Import a model first.'); return null }
  set({ busy: 'Saving project…' })
  try {
    const data = await saveProjectFile(p)
    downloadBlob(new Blob([data as BlobPart], { type: 'application/zip' }), fileNameFor(p.name))
    set({ dirty: false })
    toast('success', `Saved ${fileNameFor(p.name)}`, p.rig !== null ? 'Includes the rig, weights and animation settings.' : 'Includes markers and settings (no rig generated yet).')
    return data
  } finally {
    set({ busy: null })
  }
}

/** Opens a .creature project file. */
export async function openProjectFile (file: File): Promise<void> {
  set({ busy: 'Reading project…' })
  let p: ProjectData
  try {
    p = await loadProjectFile(await file.arrayBuffer())
  } catch (err) {
    set({ busy: null })
    toast('error', 'Could not open the project', err instanceof Error ? err.message : String(err))
    return
  }
  set({ busy: null })
  await replacingCurrent(async () => { if (await loadProjectData(p)) toast('success', `Opened "${p.name}"`) })
}

// ============================================================================ marker layouts

const LAYOUT_KEY = 'cas.markerLayouts.v1'

export function listLayouts (): MarkerLayout[] {
  try { return JSON.parse(localStorage.getItem(LAYOUT_KEY) ?? '[]') } catch { return [] }
}

/** Saves the current markers as a reusable layout (scaled to the model, stored in the browser). */
export function saveLayout (name: string): void {
  if (session.collision === null) return
  const layouts = listLayouts().filter(l => !(l.name === name && l.bodyType === get().bodyType))
  layouts.push(makeLayout(name, getTemplate(get().bodyType), get().markers, session.collision))
  localStorage.setItem(LAYOUT_KEY, JSON.stringify(layouts))
  toast('success', `Saved marker layout "${name}"`, 'Apply it to other models of the same body type.')
}

export function deleteLayout (name: string, bodyType: string): void {
  localStorage.setItem(LAYOUT_KEY, JSON.stringify(listLayouts().filter(l => !(l.name === name && l.bodyType === bodyType))))
}

/** Places a saved layout on the current model. */
export function useLayout (name: string): void {
  const l = listLayouts().find(x => x.name === name && x.bodyType === get().bodyType)
  if (l === undefined || session.collision === null) return
  const markers = applyLayout(l, getTemplate(get().bodyType), session.collision)
  replaceMarkers(markers, `Apply layout "${name}"`)
  toast('info', `Applied layout "${name}"`, 'Check the markers, then generate the rig.')
}

// ============================================================================ queue

/** Full data of queued creatures (the store only holds a light summary). */
const queueData = new Map<string, ProjectData>()
let nextId = 1

const MODEL_EXT = /\.(glb|gltf|fbx|obj)$/i

/** Groups dropped files into separate models: each main file plus the shared companion files. */
export function groupModelFiles (files: File[]): File[][] {
  const mains = files.filter(f => MODEL_EXT.test(f.name))
  const companions = files.filter(f => !MODEL_EXT.test(f.name))
  return mains.map(m => /\.(gltf|obj)$/i.test(m.name) ? [m, ...companions] : [m])
}

/**
 * Imports dropped / chosen files. One model opens directly; several models (or any model while
 * a queue exists) go into the creature queue.
 */
export async function importAny (files: File[]): Promise<void> {
  const groups = groupModelFiles(files)
  if (groups.length <= 1 && get().queue.length === 0) { await importFiles(files); return }
  if (groups.length === 0) { toast('error', 'No 3D model found', 'Choose .glb, .gltf, .fbx or .obj files.'); return }
  // The creature being edited joins the queue first, so nothing is lost.
  if (get().queue.length === 0 && session.imported !== null) addCurrentToQueue()
  let added = 0
  for (let i = 0; i < groups.length; i++) {
    set({ busy: `Adding models ${i + 1} / ${groups.length}…` })
    try {
      const sources: ImportSource[] = await Promise.all(groups[i].map(async f => ({ name: f.name, data: await f.arrayBuffer() })))
      const p = await newProject(sources, get().bodyType, get().anims, get().exportState.loopNaming)
      addToQueue(p)
      added++
    } catch (err) {
      toast('error', `Could not import ${groups[i][0].name}`, err instanceof Error ? err.message : String(err))
    }
  }
  set({ busy: null })
  if (added > 0) toast('success', `Added ${added} model(s) to the creature queue`, 'Open one to check it, or use "Auto-rig all".')
  if (get().activeQueueId === null && get().queue.length > 0) await openQueued(get().queue[0].id)
}

function summary (id: string, p: ProjectData, status?: QueueItem['status'], note?: string): QueueItem {
  return { id, name: p.name, bodyType: p.bodyType, status: status ?? (p.rig !== null ? 'rigged' : 'new'), note }
}

export function addToQueue (p: ProjectData): string {
  const id = `q${nextId++}`
  queueData.set(id, p)
  set({ queue: [...get().queue, summary(id, p)] })
  return id
}

/** Puts the creature being edited into the queue and makes it the active entry. */
export function addCurrentToQueue (): void {
  const p = captureProject()
  if (p === null) return
  const id = addToQueue(p)
  set({ activeQueueId: id })
}

/** Writes the editor's state back into the active queue entry. */
function stashActive (): void {
  const id = get().activeQueueId
  if (id === null) return
  const p = captureProject()
  if (p === null) return
  queueData.set(id, p)
  set({ queue: get().queue.map(q => (q.id === id ? summary(id, p) : q)) })
}

/**
 * Runs something that replaces the creature on screen (a sample, an opened project). When a
 * queue exists, the creature being edited is saved back into it first and the new one is added.
 */
export async function replacingCurrent (load: () => Promise<unknown>): Promise<void> {
  const queued = get().queue.length > 0
  if (queued) { stashActive(); set({ activeQueueId: null }) }
  await load()
  if (queued && session.imported !== null && get().activeQueueId === null) addCurrentToQueue()
}

export async function openQueued (id: string): Promise<void> {
  if (id === get().activeQueueId) return
  const p = queueData.get(id)
  if (p === undefined) return
  stashActive()
  if (await loadProjectData(p)) set({ activeQueueId: id })
}

export function removeFromQueue (id: string): void {
  queueData.delete(id)
  set({ queue: get().queue.filter(q => q.id !== id), activeQueueId: get().activeQueueId === id ? null : get().activeQueueId })
}

export function clearQueue (): void {
  queueData.clear()
  set({ queue: [], activeQueueId: null })
}

/**
 * Rigs every queued creature that has no rig yet. With `useCurrentLayout`, the markers of the
 * creature being edited are scaled onto each model of the same body type; otherwise each model
 * gets automatic marker suggestions.
 */
export async function autoRigAll (useCurrentLayout: boolean): Promise<void> {
  stashActive()
  const layout = useCurrentLayout && session.collision !== null ? makeLayout('current', getTemplate(get().bodyType), get().markers, session.collision) : null
  const todo = get().queue.filter(q => q.status !== 'rigged')
  let ok = 0
  for (let i = 0; i < todo.length; i++) {
    const q = todo[i]
    const p = queueData.get(q.id)
    if (p === undefined) continue
    set({ busy: `Auto-rigging ${i + 1} / ${todo.length}: ${q.name}` })
    try {
      const keep = q.id === get().activeQueueId
      const sameBody = layout !== null && layout.bodyType === p.bodyType
      const rigged = await autoRigProject(p, { layout: sameBody ? layout : null, keepMarkers: keep })
      queueData.set(q.id, rigged)
      set({ queue: get().queue.map(x => (x.id === q.id ? summary(q.id, rigged, 'rigged') : x)) })
      ok++
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      set({ queue: get().queue.map(x => (x.id === q.id ? { ...x, status: 'error', note: msg } : x)) })
    }
  }
  set({ busy: null })
  // Show the result for the creature on screen.
  const active = get().activeQueueId
  if (active !== null && todo.some(t => t.id === active)) {
    const p = queueData.get(active)
    if (p !== undefined) { set({ activeQueueId: null }); await loadProjectData(p); set({ activeQueueId: active }) }
  }
  const failed = todo.length - ok
  if (failed > 0) toast('warning', `Rigged ${ok} of ${todo.length} creatures`, 'Open the ones marked with an error and place their markers by hand.')
  else toast('success', `Rigged ${ok} creature(s)`, 'Open each one to check the markers and weights before exporting.')
}

export interface BatchExportResult { zip: Uint8Array, files: string[], skipped: string[], failed: Array<{ name: string, error: string }> }

/**
 * Exports every rigged creature in the queue as a validated GLB, using the current animation
 * settings, and downloads them together as one ZIP.
 */
export async function exportAll (download = true): Promise<BatchExportResult | null> {
  stashActive()
  const items = get().queue
  if (items.length === 0) return null
  const zip = new JSZip()
  const files: string[] = []
  const skipped: string[] = []
  const failed: Array<{ name: string, error: string }> = []
  const used = new Set<string>()
  for (let i = 0; i < items.length; i++) {
    const q = items[i]
    const p = queueData.get(q.id)
    if (p === undefined) continue
    if (p.rig === null) { skipped.push(q.name); continue }
    set({ busy: `Exporting ${i + 1} / ${items.length}: ${q.name}` })
    try {
      const res = await exportProject(p, get().anims, get().exportState.loopNaming)
      let name = res.fileName
      for (let n = 2; used.has(name.toLowerCase()); n++) name = res.fileName.replace(/\.glb$/i, `_${n}.glb`)
      used.add(name.toLowerCase())
      zip.file(name, res.data)
      files.push(name)
    } catch (err) {
      failed.push({ name: q.name, error: err instanceof Error ? err.message : String(err) })
    }
  }
  set({ busy: null })
  if (files.length === 0) {
    toast('error', 'Nothing was exported', skipped.length > 0 ? `Rig these first: ${skipped.join(', ')}` : failed.map(f => `${f.name}: ${f.error}`).join(' · '))
    return { zip: new Uint8Array(), files, skipped, failed }
  }
  const data = await zip.generateAsync({ type: 'uint8array' })
  if (download) downloadBlob(new Blob([data as BlobPart], { type: 'application/zip' }), 'creatures.zip')
  const extra = [skipped.length > 0 ? `Skipped (no rig): ${skipped.join(', ')}` : '', failed.length > 0 ? `Failed: ${failed.map(f => f.name).join(', ')}` : ''].filter(x => x !== '').join(' · ')
  toast(failed.length > 0 ? 'warning' : 'success', `Exported ${files.length} creature(s) to creatures.zip`, extra !== '' ? extra : 'Every file was validated before it was added.')
  return { zip: data, files, skipped, failed }
}
