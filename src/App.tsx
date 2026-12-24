import { useEffect } from 'react'
import { Header } from './ui/Header'
import { CharacterList } from './ui/CharacterList'
import { Viewport } from './ui/Viewport'
import { SidePanel } from './ui/SidePanel'
import { Toasts } from './ui/Toasts'
import { frameView, hasUnsaved, importFiles } from './state/app'

export function App () {
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      const tag = (e.target as HTMLElement)?.tagName
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return
      if (e.key.toLowerCase() === 'f') frameView('persp')
    }
    // Dropping files anywhere in the window imports them.
    const onDragOver = (e: DragEvent): void => { e.preventDefault() }
    const onDrop = (e: DragEvent): void => {
      e.preventDefault()
      const files = Array.from(e.dataTransfer?.files ?? [])
      if (files.length > 0) void importFiles(files)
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
      <div className="workspace">
        <CharacterList />
        <Viewport />
        <SidePanel />
      </div>
      <Toasts />
    </div>
  )
}
