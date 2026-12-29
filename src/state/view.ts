// "View models" mode: files opened only to look at them. Nothing here is changed, rigged or saved.
import { create } from 'zustand'
import { groupModelFiles, importFiles, toast } from './app'
import { setMode } from './create'
import type { ImportSource } from '../core/import/ModelImporter'

export interface ViewItem {
  id: number
  name: string
  format: string
  bytes: number
  /** The model file, with its .bin / .mtl / texture files. */
  files: File[]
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

/** Sends a viewed file to the rigger. */
export async function rigView (item: ViewItem): Promise<void> {
  setMode('rig')
  await importFiles(item.files)
}

export async function sourcesOf (files: File[]): Promise<ImportSource[]> {
  return await Promise.all(files.map(async f => ({ name: f.name, data: await f.arrayBuffer() })))
}
