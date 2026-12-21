import { create } from 'zustand'
import type { ModelTransform } from '../core/types'
import { IDENTITY_TRANSFORM } from '../core/types'
import type { BodyTypeId, MarkerPositions } from '../core/rig/types'
import type { ModelStats } from '../core/import/prepareModel'
import type { ImportFormat } from '../core/import/ModelImporter'
import type { GlbReport } from '../core/export/glbInspect'
import type { LoopNaming } from '../core/export/glbExport'
import { ANIMATION_TEMPLATES } from '../core/anim/library/templates'

export type Step = 'import' | 'markers' | 'skin' | 'animate'

export type { AnimSetting } from '../core/anim/settings'
import type { AnimSetting } from '../core/anim/settings'

export interface Toast { id: number, kind: 'info' | 'success' | 'warning' | 'error', text: string, detail?: string }

export interface RigState {
  status: 'none' | 'generating' | 'ready' | 'stale'
  progress: number
  label: string
  stats?: { bones: number, vertices: number, ms: number, invisible: number }
}

export interface ViewState {
  skeleton: boolean
  markers: boolean
  xray: boolean
  wireframe: boolean
  weights: boolean
  grid: boolean
}

export interface PaintState {
  active: boolean
  mode: 'add' | 'remove' | 'smooth'
  radius: number // fraction of creature size
  strength: number
}

export interface ExportState {
  loopNaming: LoopNaming
  lastReport: GlbReport | null
  lastFile: string | null
}

export function defaultAnimSettings (): AnimSetting[] {
  return ANIMATION_TEMPLATES.map(t => ({ id: t.id, name: t.name, selected: t.core === true, speed: 1, intensity: 1, loop: t.loop }))
}

/** A creature waiting in the batch queue (its full data lives in the controller). */
export interface QueueItem {
  id: string
  name: string
  bodyType: BodyTypeId
  status: 'new' | 'rigged' | 'error'
  note?: string
}

export interface StudioState {
  step: Step
  model: { name: string, format: ImportFormat, stats: ModelStats, warnings: string[] } | null
  transform: ModelTransform
  bodyType: BodyTypeId
  markers: MarkerPositions
  /** Markers the user has moved or confirmed (drives the checklist). */
  confirmed: Record<string, boolean>
  symmetry: boolean
  snapToMesh: boolean
  selectedMarker: string | null
  hoveredMarker: string | null
  rig: RigState
  selectedBone: number | null
  view: ViewState
  paint: PaintState
  anims: AnimSetting[]
  activeAnim: string | null
  playing: boolean
  time: number
  duration: number
  globalSpeed: number
  exportState: ExportState
  busy: string | null
  canUndo: boolean
  canRedo: boolean
  toasts: Toast[]
  projectName: string
  projectId: string | null
  /** Batch queue of creatures (empty when working on a single creature). */
  queue: QueueItem[]
  activeQueueId: string | null
  dirty: boolean
}

export const useStudio = create<StudioState>(() => ({
  step: 'import',
  model: null,
  transform: { ...IDENTITY_TRANSFORM },
  bodyType: 'quadruped',
  markers: {},
  confirmed: {},
  symmetry: true,
  snapToMesh: true,
  selectedMarker: null,
  hoveredMarker: null,
  rig: { status: 'none', progress: 0, label: '' },
  selectedBone: null,
  view: { skeleton: true, markers: true, xray: false, wireframe: false, weights: false, grid: true },
  paint: { active: false, mode: 'add', radius: 0.06, strength: 0.4 },
  anims: defaultAnimSettings(),
  activeAnim: null,
  playing: false,
  time: 0,
  duration: 0,
  globalSpeed: 1,
  exportState: { loopNaming: 'suffix', lastReport: null, lastFile: null },
  busy: null,
  canUndo: false,
  canRedo: false,
  toasts: [],
  projectName: 'Untitled creature',
  projectId: null,
  queue: [],
  activeQueueId: null,
  dirty: false
}))

let toastId = 1
export function toast (kind: Toast['kind'], text: string, detail?: string, ms = 4000): void {
  const id = toastId++
  useStudio.setState(s => ({ toasts: [...s.toasts, { id, kind, text, detail }].slice(-3) }))
  if (ms > 0) setTimeout(() => dismissToast(id), kind === 'error' ? Math.max(ms, 9000) : ms)
}
export function dismissToast (id: number): void {
  useStudio.setState(s => ({ toasts: s.toasts.filter(t => t.id !== id) }))
}
