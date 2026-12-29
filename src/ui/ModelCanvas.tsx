import { useEffect, useRef, useState, type ReactElement } from 'react'
import { Studio } from '../viewer/Studio'
import { openForViewing, type ModelFacts, type ViewedModel } from '../core/import/viewModel'
import { ImportError, type ImportSource } from '../core/import/ModelImporter'

export interface CanvasLoad { facts: ModelFacts, warnings: string[] }

/**
 * A 3D view that shows one model as it is: drag to turn, scroll to zoom. `load` is called again when
 * `modelKey` changes. `compact` is the small version on the Create tab's result card.
 */
export function ModelCanvas ({ modelKey, load, compact = false, onLoad }: {
  modelKey: string | number
  load: () => Promise<ImportSource[]>
  compact?: boolean
  onLoad?: (r: CanvasLoad | null) => void
}): ReactElement {
  const host = useRef<HTMLDivElement>(null)
  const studio = useRef<Studio | null>(null)
  const [state, setState] = useState<'loading' | 'ready' | 'error'>('loading')
  const [error, setError] = useState('')
  const margin = compact ? 0.85 : 0.95
  const [bones, setBones] = useState(0)
  const [skeleton, setSkeleton] = useState(false)
  const [plain, setPlain] = useState(false)
  const [wire, setWire] = useState(false)
  const [spin, setSpin] = useState(false)

  useEffect(() => {
    if (host.current === null) return
    try {
      studio.current = new Studio(host.current)
      studio.current.setInteraction('none')
      studio.current.setBonesVisible(false)
    } catch (e) {
      setState('error')
      setError(`The 3D view could not start (${e instanceof Error ? e.message : String(e)}). Updating the graphics driver usually fixes this.`)
    }
    return () => { studio.current?.dispose(); studio.current = null }
  }, [])

  useEffect(() => {
    const s = studio.current
    if (s === null) return
    let gone = false
    let model: ViewedModel | null = null
    setState('loading')
    onLoad?.(null)
    void (async () => {
      try {
        const opened = await openForViewing(await load(), () => {
          if (gone || model === null) return
          s.requestRender()
          onLoad?.({ facts: model.facts(), warnings: model.warnings })
        })
        if (gone) { opened.dispose(); return }
        model = opened
        s.showObject(opened.root)
        s.frame(compact ? 'front' : 'persp', margin)
        setBones(opened.facts().bones)
        setState('ready')
        onLoad?.({ facts: opened.facts(), warnings: opened.warnings })
      } catch (e) {
        if (gone) return
        setState('error')
        setError(e instanceof ImportError && e.detail !== undefined ? `${e.message} ${e.detail}` : e instanceof Error ? e.message : String(e))
      }
    })()
    return () => { gone = true; s.showStatic([], null); model?.dispose() }
    // The model is loaded again only when it is another one.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [modelKey])

  useEffect(() => { studio.current?.setBonesVisible(skeleton && bones > 0 && state === 'ready') }, [skeleton, bones, state])
  useEffect(() => { studio.current?.setPlain(plain) }, [plain])
  useEffect(() => { studio.current?.setWireframe(wire) }, [wire])
  useEffect(() => { studio.current?.setSpin(spin) }, [spin])

  const view = (v: 'persp' | 'front' | 'back' | 'side' | 'top') => () => studio.current?.frame(v, margin)
  const toggle = (label: string, on: boolean, set: (v: boolean) => void, id: string, title: string): ReactElement => (
    <button className={`tbtn ${on ? 'on' : ''}`} aria-pressed={on} title={title} onClick={() => set(!on)} data-testid={`mv-${id}`}>{label}</button>
  )
  return (
    <div className={`model-canvas ${compact ? 'compact' : ''}`} data-testid="model-canvas" data-state={state}>
      <div className="viewport" ref={host} />
      {state === 'loading' && <div className="busy"><div className="spinner" /><span>Opening the model…</span></div>}
      {state === 'error' && <div className="error-banner" data-testid="mv-error">{error}</div>}
      <div className="view-toolbar">
        <button className="tbtn" onClick={view('front')}>Front</button>
        <button className="tbtn" onClick={view('side')}>Side</button>
        <button className="tbtn" onClick={view('back')} data-testid="mv-back">Back</button>
        {!compact && <button className="tbtn" onClick={view('top')}>Top</button>}
        {!compact && <button className="tbtn" onClick={view('persp')}>Frame</button>}
        <span className="sep" />
        {toggle('Spin', spin, setSpin, 'spin', 'Turn the model slowly around')}
        {toggle('Plain', plain, setPlain, 'plain', 'Hide the textures to judge the shape')}
        {!compact && toggle('Wireframe', wire, setWire, 'wire', 'Show the triangles')}
        {!compact && bones > 0 && toggle('Skeleton', skeleton, setSkeleton, 'skeleton', 'Show the skeleton that is in the file')}
      </div>
    </div>
  )
}
