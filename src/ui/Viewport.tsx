import { useEffect, useRef, useState } from 'react'
import { Studio } from '../viewer/Studio'
import { attachStudio, frameView, setView, useApp } from '../state/app'
import { useOpenFiles } from './Header'

export function Viewport () {
  const host = useRef<HTMLDivElement>(null)
  const view = useApp(s => s.view)
  const item = useApp(s => s.items.find(i => i.id === s.activeId))
  const adjusting = useApp(s => s.adjusting)
  const { input, open } = useOpenFiles('empty-file-input')
  const [noGl, setNoGl] = useState<string | null>(null)

  useEffect(() => {
    if (host.current === null) return
    let studio: Studio
    try {
      studio = new Studio(host.current)
    } catch (e) {
      // No WebGL (graphics driver problem): rigging and saving still work without the 3D view.
      setNoGl(e instanceof Error ? e.message : String(e))
      return
    }
    ;(window as any).__studio = studio
    const detach = attachStudio(studio)
    return () => { detach(); studio.dispose() }
  }, [])

  const busy = item !== undefined && (item.status === 'loading' || item.status === 'detecting' || item.status === 'rigging')
  const rigged = item?.status === 'rigged'

  return (
    <main className="viewport-wrap">
      <div className="viewport" ref={host} data-testid="viewport" />
      {item === undefined && (
        <div className="dropzone">
          <div className="dropzone-card">
            <div className="dropzone-icon">⤓</div>
            <h2>Drop a character model here</h2>
            <p>GLB, glTF, FBX or OBJ. The rigger works out what kind of character it is, which way it faces, places the joints and skins the mesh.</p>
            <button className="btn primary big" onClick={open}>Open models…</button>
            {input}
          </div>
        </div>
      )}
      {item !== undefined && (
        <div className="view-toolbar">
          <button className="tbtn" onClick={() => frameView('front')}>Front</button>
          <button className="tbtn" onClick={() => frameView('side')}>Side</button>
          <button className="tbtn" onClick={() => frameView('top')}>Top</button>
          <button className="tbtn" onClick={() => frameView('persp')} title="Frame (F)">Frame</button>
          <span className="sep" />
          <button className={`tbtn ${view.skeleton ? 'on' : ''}`} onClick={() => setView({ skeleton: !view.skeleton })}>Skeleton</button>
          <button className={`tbtn ${view.xray ? 'on' : ''}`} onClick={() => setView({ xray: !view.xray })}>X-ray</button>
          <button
            className={`tbtn ${view.names ? 'on' : ''}`} data-testid="names-toggle"
            title="Show each joint's name next to its dot while adjusting joints"
            onClick={() => setView({ names: !view.names })}
          >Names
          </button>
          <button
            className={`tbtn ${view.weights ? 'on' : ''}`} disabled={!rigged || adjusting} data-testid="weights-toggle"
            onClick={() => setView({ weights: !view.weights })}
          >Weights
          </button>
        </div>
      )}
      {view.weights && rigged && !adjusting && <div className="view-hint">Click a bone to see which part of the mesh it moves (red = fully, blue = not at all).</div>}
      {adjusting && <div className="view-hint">Drag the joint dots to where the real joints are. Each dot is labelled ("Left" is the character's own left). Paired joints move together while symmetry is on.</div>}
      {busy && (
        <div className="busy" data-testid="busy">
          <div className="spinner" />
          <span>{item.status === 'loading' ? 'Opening the model…' : item.status === 'detecting' ? 'Detecting the character…' : item.label}</span>
          {item.status === 'rigging' && <div className="bar wide"><div style={{ width: `${Math.max(3, item.progress * 100)}%` }} /></div>}
        </div>
      )}
      {item?.status === 'error' && <div className="error-banner">{item.error}</div>}
      {noGl !== null && (
        <div className="error-banner" data-testid="no-webgl">
          The 3D preview could not start ({noGl}). Updating the graphics driver usually fixes this. Rigging and saving still work.
        </div>
      )}
    </main>
  )
}
