import { useEffect } from 'react'
import { TopBar } from './ui/TopBar'
import { LeftPanel } from './ui/LeftPanel'
import { RightPanel } from './ui/RightPanel'
import { Timeline } from './ui/Timeline'
import { Viewport } from './ui/Viewport'
import { Toasts } from './ui/Toasts'
import { undo, redo, togglePlay, frameView } from './state/controller'
import { useStudio } from './state/store'

export function App () {
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      const tag = (e.target as HTMLElement)?.tagName
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return
      const mod = e.ctrlKey || e.metaKey
      if (mod && e.key.toLowerCase() === 'z' && !e.shiftKey) { e.preventDefault(); undo() } else if (mod && (e.key.toLowerCase() === 'y' || (e.key.toLowerCase() === 'z' && e.shiftKey))) { e.preventDefault(); redo() } else if (e.key === ' ') { e.preventDefault(); togglePlay() } else if (e.key.toLowerCase() === 'f') frameView('persp')
    }
    window.addEventListener('keydown', onKey)
    const onBeforeUnload = (e: BeforeUnloadEvent): void => { if (useStudio.getState().dirty && useStudio.getState().model !== null) e.preventDefault() }
    window.addEventListener('beforeunload', onBeforeUnload)
    return () => { window.removeEventListener('keydown', onKey); window.removeEventListener('beforeunload', onBeforeUnload) }
  }, [])

  return (
    <div className="app">
      <TopBar />
      <div className="workspace">
        <LeftPanel />
        <main className="center">
          <Viewport />
          <Timeline />
        </main>
        <RightPanel />
      </div>
      <Toasts />
    </div>
  )
}
