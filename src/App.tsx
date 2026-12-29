import { useEffect } from 'react'
import { Header } from './ui/Header'
import { CharacterList } from './ui/CharacterList'
import { Viewport } from './ui/Viewport'
import { SidePanel } from './ui/SidePanel'
import { Toasts } from './ui/Toasts'
import { CreateFromPhoto } from './ui/CreateFromPhoto'
import { ModelViewer } from './ui/ModelViewer'
import { frameView, hasUnsaved, importFiles } from './state/app'
import { useCreate } from './state/create'
import { viewFiles } from './state/view'

export function App () {
  const mode = useCreate(s => s.mode)
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      const tag = (e.target as HTMLElement)?.tagName
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || useCreate.getState().mode !== 'rig') return
      if (e.key.toLowerCase() === 'f') frameView('persp')
    }
    // Dropping files anywhere in the window opens them (in the viewer, only to look at them).
    const onDragOver = (e: DragEvent): void => { e.preventDefault() }
    const onDrop = (e: DragEvent): void => {
      e.preventDefault()
      const mode = useCreate.getState().mode
      const files = Array.from(e.dataTransfer?.files ?? [])
      if (files.length === 0 || mode === 'create') return
      if (mode === 'view') viewFiles(files)
      else void importFiles(files)
    }
    const onBeforeUnload = (e: BeforeUnloadEvent): void => { if (hasUnsaved()) e.preventDefault() }
    window.addEventListener('keydown', onKey)
    window.addEventListener('dragover', onDragOver)
    window.addEventListener('drop', onDrop)
    window.addEventListener('beforeunload', onBeforeUnload)
    return () => {
      window.removeEventListener('keydown', onKey)
      window.removeEventListener('dragover', onDragOver)
      window.removeEventListener('drop', onDrop)
      window.removeEventListener('beforeunload', onBeforeUnload)
    }
  }, [])

  return (
    <div className="app">
      <Header />
      {/* The rigger stays mounted (its 3D view keeps its state) and is hidden on the other tabs. */}
      <div className="workspace" style={mode === 'rig' ? undefined : { display: 'none' }}>
        <CharacterList />
        <Viewport />
        <SidePanel />
      </div>
      {mode === 'create' && <CreateFromPhoto />}
      {mode === 'view' && <ModelViewer />}
      <Toasts />
    </div>
  )
}
