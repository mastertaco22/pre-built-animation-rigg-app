// "View models" mode: files opened only to look at them. Nothing here is changed, rigged or saved.
import { create } from 'zustand'
import { desktop, download, groupModelFiles, importFiles, toast } from './app'
import { setMode } from './create'
import type { ImportSource } from '../core/import/ModelImporter'

export interface ViewItem {
  id: number
  name: string
  format: string
  bytes: number
  /** The model file, with its .bin / .mtl / texture files. */
  files: File[]
  /** Changed in the editor; the file on disk is still the old one. */
  edited?: { saved: boolean }
}

interface ViewState {
  items: ViewItem[]
  activeId: number | null
}

export const useView = create<ViewState>(() => ({ items: [], activeId: null }))

let nextId = 1

/** Adds files to the viewer and shows the first of them. */
export function viewFiles (files: File[]): void {
  const groups = groupModelFiles(files)
  if (groups.length === 0) { toast('error', 'No 3D model found', 'Choose .glb, .gltf, .fbx or .obj files (with their .bin / texture files).'); return }
  const added = groups.map(g => ({
    id: nextId++, name: g[0].name.replace(/\.[^.]+$/, ''), format: g[0].name.split('.').pop()!.toUpperCase(), bytes: g[0].size, files: g
  }))
  useView.setState(s => ({ items: [...s.items, ...added], activeId: added[0].id }))
}

export function showView (id: number): void { useView.setState({ activeId: id }) }

export function closeView (id: number): void {
  useView.setState(s => {
    const at = s.items.findIndex(i => i.id === id)
    const items = s.items.filter(i => i.id !== id)
    return { items, activeId: s.activeId !== id ? s.activeId : (items[Math.min(at, items.length - 1)]?.id ?? null) }
  })
}

/** Puts the edited model in the place of the viewed one (in the app only: the file on disk stays). */
export function replaceView (id: number, glb: Uint8Array): void {
  const next = nextId++
  useView.setState(s => ({
    items: s.items.map(i => {
      if (i.id !== id) return i
      const name = i.edited !== undefined ? i.name : `${i.name}_edited`
      return { id: next, name, format: 'GLB', bytes: glb.length, files: [new File([glb as Uint8Array<ArrayBuffer>], `${name}.glb`, { type: 'model/gltf-binary' })], edited: { saved: false } }
    }),
    activeId: s.activeId === id ? next : s.activeId
  }))
}

/** Saves an edited model as a new GLB file. */
export async function saveView (item: ViewItem): Promise<void> {
  const data = new Uint8Array(await item.files[0].arrayBuffer())
  try {
    if (desktop !== null) {
      const path = await desktop.saveFile(`${item.name}.glb`, data, 'GLB model', ['glb'])
      if (path === null) return
      toast('success', `Saved ${path.split(/[\\/]/).pop()}`, path, { path })
    } else {
      download(`${item.name}.glb`, data)
      toast('success', `Downloaded ${item.name}.glb`)
    }
    useView.setState(s => ({ items: s.items.map(i => (i.id === item.id ? { ...i, edited: { saved: true } } : i)) }))
  } catch (e) {
    toast('error', 'Could not save', e instanceof Error ? e.message : String(e))
  }
}

export function hasUnsavedViews (): boolean { return useView.getState().items.some(i => i.edited?.saved === false) }

/** Sends a viewed file to the rigger. */
export async function rigView (item: ViewItem): Promise<void> {
  setMode('rig')
  await importFiles(item.files)
}

export async function sourcesOf (files: File[]): Promise<ImportSource[]> {
  return await Promise.all(files.map(async f => ({ name: f.name, data: await f.arrayBuffer() })))
}
