import { useEffect, useRef, useState } from 'react'
import { useStudio } from '../state/store'
import { saveProject, openProjectFile, importAny, addCurrentToQueue } from '../state/projects'
import { PROJECT_EXTENSION } from '../core/project/projectFile'

const MODEL_ACCEPT = '.glb,.gltf,.fbx,.obj,.bin,.mtl,.png,.jpg,.jpeg,.webp,.tga,.bmp'

/** Project menu: save / open .creature files and add several models to the creature queue. */
export function ProjectMenu () {
  const [open, setOpen] = useState(false)
  const model = useStudio(s => s.model)
  const dirty = useStudio(s => s.dirty)
  const queueLen = useStudio(s => s.queue.length)
  const openRef = useRef<HTMLInputElement>(null)
  const multiRef = useRef<HTMLInputElement>(null)
  const rootRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!open) return
    const close = (e: MouseEvent) => { if (rootRef.current !== null && !rootRef.current.contains(e.target as Node)) setOpen(false) }
    window.addEventListener('mousedown', close)
    return () => window.removeEventListener('mousedown', close)
  }, [open])

  // Ctrl+S saves the project.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') { e.preventDefault(); void saveProject() }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  const item = (label: string, onClick: () => void, opts: { disabled?: boolean, hint?: string, testId?: string } = {}) => (
    <button className="menu-item" disabled={opts.disabled} onClick={() => { setOpen(false); onClick() }} data-testid={opts.testId}>
      <span>{label}</span>{opts.hint !== undefined && <span className="menu-hint">{opts.hint}</span>}
    </button>
  )

  return (
    <div className="menu-root" ref={rootRef}>
      <button className="btn small" onClick={() => setOpen(!open)} data-testid="project-menu">
        Project{dirty && model !== null ? ' •' : ''} ▾
      </button>
      {open && (
        <div className="menu-pop" data-testid="project-menu-pop">
          {item('Save project', () => { void saveProject() }, { disabled: model === null, hint: 'Ctrl+S', testId: 'project-save' })}
          {item('Open project…', () => openRef.current?.click(), { hint: PROJECT_EXTENSION, testId: 'project-open' })}
          <div className="menu-sep" />
          {item('Add models to queue…', () => multiRef.current?.click(), { hint: 'several files', testId: 'queue-add-files' })}
          {item('Put this creature in the queue', addCurrentToQueue, { disabled: model === null || queueLen > 0, testId: 'queue-add-current' })}
        </div>
      )}
      <input
        ref={openRef} type="file" accept={`${PROJECT_EXTENSION},.zip`} hidden data-testid="project-file-input"
        onChange={e => { const f = e.target.files?.[0]; e.target.value = ''; if (f !== undefined) void openProjectFile(f) }}
      />
      <input
        ref={multiRef} type="file" multiple accept={MODEL_ACCEPT} hidden data-testid="queue-file-input"
        onChange={e => {
          const f = [...(e.target.files ?? [])]; e.target.value = ''
          if (f.length === 0) return
          if (useStudio.getState().queue.length === 0 && useStudio.getState().model !== null) addCurrentToQueue()
          if (f.length > 0) void importAny(f)
        }}
      />
    </div>
  )
}
