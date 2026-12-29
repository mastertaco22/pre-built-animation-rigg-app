// The model editor (ui/ModelEditor.tsx): opened over the whole window for one model at a time.
import { create } from 'zustand'
import type { ImportSource } from '../core/import/ModelImporter'

export interface EditJob {
  name: string
  load: () => Promise<ImportSource[]>
  /** Takes the edited model. */
  done: (glb: Uint8Array, triangles: number, vertices: number) => void
  /** The photo the model was made from, offered in the "From picture" tool. */
  photoUrl?: string
}

export const useEdit = create<{ job: EditJob | null, changed: boolean }>(() => ({ job: null, changed: false }))

export function openEditor (job: EditJob): void { useEdit.setState({ job, changed: false }) }
export function closeEditor (): void { useEdit.setState({ job: null, changed: false }) }
