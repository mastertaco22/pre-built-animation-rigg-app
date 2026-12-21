import { useEffect, useRef, useState } from 'react'
import { Studio } from '../viewer/Studio'
import { attachStudio, frameView, getStudio } from '../state/controller'
import { importAny } from '../state/projects'
import { useStudio } from '../state/store'
import { getTemplate } from '../core/rig/templates'

export function Viewport () {
  const hostRef = useRef<HTMLDivElement>(null)
  const model = useStudio(s => s.model)
  const view = useStudio(s => s.view)
  const step = useStudio(s => s.step)
  const hovered = useStudio(s => s.hoveredMarker)
  const selected = useStudio(s => s.selectedMarker)
  const bodyType = useStudio(s => s.bodyType)
  const rig = useStudio(s => s.rig)
  const paint = useStudio(s => s.paint)
  const markers = useStudio(s => s.markers)
  const [labelPos, setLabelPos] = useState<{ x: number, y: number } | null>(null)
  const [dragOver, setDragOver] = useState(false)

  useEffect(() => {
    const host = hostRef.current!
    const studio = new Studio(host)
    ;(window as any).__studio = studio // handy for debugging and automated tests
    const detach = attachStudio(studio)
    return () => { detach(); studio.dispose() }
  }, [])

  const labelId = hovered ?? selected
  useEffect(() => {
    if (labelId === null) { setLabelPos(null); return }
    let raf = 0
    const tick = (): void => {
      setLabelPos(getStudio()?.markerScreenPosition(labelId) ?? null)
      raf = requestAnimationFrame(tick)
    }
    tick()
    return () => cancelAnimationFrame(raf)
  }, [labelId, markers])

  const tpl = getTemplate(bodyType)
  const labelDef = tpl.markers.find(m => m.id === labelId)
  const setView = (patch: Partial<typeof view>): void => useStudio.setState({ view: { ...view, ...patch } })

  const hint = model === null
    ? null
    : step === 'import'
      ? 'Orient the creature so it stands on the grid facing the purple arrow.'
      : step === 'markers'
        ? 'Drag the colored markers onto the matching body parts. Left = blue, right = pink.'
        : step === 'skin'
          ? (paint.active ? 'Paint on the mesh to fix weights for the selected bone.' : view.weights ? 'Click a bone to see its influence.' : 'Turn on “Show weights” to inspect skinning, or go to Animate.')
          : 'Pick an animation on the right. Space = play / pause.'

  return (
    <div
      className={`viewport ${dragOver ? 'drag-over' : ''}`}
      onDragOver={e => { e.preventDefault(); setDragOver(true) }}
      onDragLeave={() => setDragOver(false)}
      onDrop={e => { e.preventDefault(); setDragOver(false); void importAny([...e.dataTransfer.files]) }}
      data-testid="viewport"
    >
      <div className="viewport-host" ref={hostRef} />
      {model !== null && (
        <div className="vp-toolbar">
          <button className={view.skeleton ? 'on' : ''} onClick={() => setView({ skeleton: !view.skeleton })} title="Show / hide bones" data-testid="vp-skeleton">🦴 Bones</button>
          <button className={view.markers ? 'on' : ''} onClick={() => setView({ markers: !view.markers })} title="Show / hide markers">● Markers</button>
          <button className={view.xray ? 'on' : ''} onClick={() => setView({ xray: !view.xray })} title="See-through mesh">◐ X-ray</button>
          <button className={view.wireframe ? 'on' : ''} onClick={() => setView({ wireframe: !view.wireframe })} title="Wireframe">▦ Wire</button>
          <button className={view.grid ? 'on' : ''} onClick={() => setView({ grid: !view.grid })} title="Ground grid">⊞ Grid</button>
          <span className="sep" />
          <button onClick={() => frameView('persp')} title="Frame model (F)">⤢ Frame</button>
          <button onClick={() => frameView('front')} title="Front view">Front</button>
          <button onClick={() => frameView('side')} title="Side view">Side</button>
          <button onClick={() => frameView('top')} title="Top view">Top</button>
        </div>
      )}
      {labelDef !== undefined && labelPos !== null && view.markers && (
        <div className="marker-label" style={{ left: labelPos.x, top: labelPos.y }}>
          <span className="dot" style={{ background: labelDef.color }} />{labelDef.label}
        </div>
      )}
      {model === null && (
        <div className="empty-state">
          <div className="empty-art">🐉</div>
          <h2>Bring a creature to life</h2>
          <p>Import a GLB, GLTF, FBX or OBJ model — or pick a sample on the left.</p>
          <ol>
            <li>Import & orient your model</li>
            <li>Drag a few colored markers onto its joints</li>
            <li>Generate the rig</li>
            <li>Choose animations and export a GLB for Godot 4</li>
          </ol>
        </div>
      )}
      {hint !== null && <div className="vp-hint">{hint}</div>}
      {rig.status === 'generating' && (
        <div className="vp-overlay">
          <div className="vp-overlay-card">
            <span className="spinner big" />
            <strong>{rig.label}</strong>
            <div className="progress"><div className="progress-fill" style={{ width: `${Math.round(rig.progress * 100)}%` }} /></div>
          </div>
        </div>
      )}
      {dragOver && <div className="vp-drop">Drop to import</div>}
    </div>
  )
}
