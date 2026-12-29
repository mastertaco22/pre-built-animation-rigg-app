import { useEffect, useRef, useState, type ReactElement } from 'react'
import { BufferAttribute, BufferGeometry, Mesh, MeshBasicMaterial, Raycaster, Vector2, Vector3 } from 'three'
import { Studio } from '../viewer/Studio'
import { ImportError } from '../core/import/ModelImporter'
import { openForViewing, type ViewedModel } from '../core/import/viewModel'
import { EditSession, type Brush, type PaintTool } from '../core/edit/EditSession'
import type { SurfaceHit } from '../core/edit/Surface'
import type { Pixels } from '../core/edit/TextureLayer'
import { closeEditor, useEdit, type EditJob } from '../state/edit'
import { toast } from '../state/app'
import { canvasIO, readImage } from './textureIO'

type Tool = 'move' | 'lasso' | 'select' | PaintTool

const TOOLS: Array<{ id: Tool, label: string, hint: string }> = [
  { id: 'lasso', label: 'Circle a part', hint: 'Draw a line around the part to remove, for example an extra leg. The whole part turns red, its back too. Turn the model to check, then press Remove.' },
  { id: 'select', label: 'Brush a part', hint: 'Brush over the part to remove, or tidy up what you circled.' },
  { id: 'paint', label: 'Paint', hint: 'Paint a colour on the model. Alt+click takes a colour from the model.' },
  { id: 'mirror', label: 'Copy other side', hint: 'Paint over the bad eye: it becomes the mirror image of the good eye on the other side.' },
  { id: 'clone', label: 'Copy a spot', hint: 'Alt+click the place to copy from, then paint where it should go.' },
  { id: 'picture', label: 'From picture', hint: 'Place the circle on the picture around what you want, for example an eye. Then click the model where it goes.' },
  { id: 'soften', label: 'Soften', hint: 'Evens out blotches and hard edges.' }
]
const SHAPE_TOOLS: Tool[] = ['lasso', 'select']
const PAINT_TOOLS: Tool[] = ['paint', 'mirror', 'clone', 'picture', 'soften']

const toHex = (c: number[]): string => '#' + c.map(v => Math.round(v).toString(16).padStart(2, '0')).join('')
const fromHex = (h: string): [number, number, number] => [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16)) as [number, number, number]
const message = (e: unknown): string => (e instanceof ImportError && e.detail !== undefined ? `${e.message} ${e.detail}` : e instanceof Error ? e.message : String(e))

export function ModelEditorHost (): ReactElement | null {
  const job = useEdit(s => s.job)
  return job === null ? null : <ModelEditor job={job} />
}

/** Everything that belongs to the opened model; lives outside React's state. */
interface Open { studio: Studio, session: EditSession, model: ViewedModel, overlay: Mesh }

function ModelEditor ({ job }: { job: EditJob }): ReactElement {
  const host = useRef<HTMLDivElement>(null)
  const line = useRef<SVGPolygonElement>(null)
  const ring = useRef<HTMLDivElement>(null)
  const open = useRef<Open | null>(null)
  const [state, setState] = useState<'loading' | 'ready' | 'error' | 'busy'>('loading')
  const [error, setError] = useState('')
  const [tool, setTool] = useState<Tool>('lasso')
  const [take, setTake] = useState(false) // the shape tools take away from the selection
  const [size, setSize] = useState(4) // brush radius, percent of the model's size
  const [hard, setHard] = useState(60)
  const [strength, setStrength] = useState(100)
  const [color, setColor] = useState('#2b2b2b')
  const [selected, setSelected] = useState(0)
  const [steps, setSteps] = useState({ undo: false, redo: false })
  const [note, setNote] = useState('')
  const [warn, setWarn] = useState('')
  const [canPaint, setCanPaint] = useState(true)
  const picture = useRef<(Pixels & { cx: number, cy: number, r: number, flip: boolean }) | null>(null)

  const refresh = (): void => {
    const o = open.current
    if (o === null) return
    o.session.show()
    // The selection, drawn over the model in red.
    const s = o.session.surface; const sel = o.session.selected
    const pos: number[] = []
    for (let t = 0; t < s.triCount; t++) {
      if (sel[t] === 0) continue
      for (let c = 0; c < 3; c++) { const v = s.index[t * 3 + c] * 3; pos.push(s.pos[v], s.pos[v + 1], s.pos[v + 2]) }
    }
    o.overlay.geometry.dispose()
    o.overlay.geometry = new BufferGeometry().setAttribute('position', new BufferAttribute(new Float32Array(pos), 3))
    o.overlay.visible = pos.length > 0
    setSelected(pos.length / 9)
    setSteps({ undo: o.session.canUndo, redo: o.session.canRedo })
    useEdit.setState({ changed: o.session.changed })
    o.studio.requestRender()
  }

  useEffect(() => {
    let gone = false
    let studio: Studio | null = null
    let model: ViewedModel | null = null
    void (async () => {
      try {
        let loaded: () => void = () => {}
        const textures = new Promise<void>(resolve => { loaded = resolve })
        model = await openForViewing(await job.load(), () => loaded())
        // Texture files next to an FBX or OBJ arrive after the model.
        const f = model.facts()
        if (f.textures > 0 && f.textureSize === null) await Promise.race([textures, new Promise(resolve => setTimeout(resolve, 5000))])
        if (gone || host.current === null) { model.dispose(); return }
        const session = new EditSession(model.root, model.clips, canvasIO)
        const paintable = session.paintable()
        studio = new Studio(host.current)
        studio.setInteraction('none')
        studio.setBonesVisible(false)
        studio.showObject(model.root)
        studio.frame('front', 1)
        session.refresh()
        const overlay = new Mesh(new BufferGeometry(), new MeshBasicMaterial({ color: 0xff3b3b, transparent: true, opacity: 0.55, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2, depthWrite: false }))
        overlay.frustumCulled = false
        studio.scene.add(overlay)
        open.current = { studio, session, model, overlay }
        setCanPaint(paintable)
        if (paintable && session.sharedTexture()) setWarn('Parts of this model share the same spots of its texture, so what you paint can show up in several places.')
        setState('ready')
        refresh()
      } catch (e) {
        if (gone) return
        setState('error'); setError(message(e))
      }
    })()
    return () => {
      gone = true
      const o = open.current
      open.current = null
      if (o !== null) { o.overlay.geometry.dispose(); (o.overlay.material as MeshBasicMaterial).dispose() }
      studio?.dispose()
      model?.dispose()
    }
    // One editor per job.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [job])

  // ------------------------------------------------------------------ mouse

  // The handlers read the current settings from here.
  const now = useRef({ tool, take, size, hard, strength, color, state })
  now.current = { tool, take, size, hard, strength, color, state }

  useEffect(() => {
    const o = open.current
    if (o === null || state !== 'ready') return
    const el = o.studio.renderer.domElement
    const caster = new Raycaster()
    let drawing: 'lasso' | 'select' | 'paint' | null = null
    let points: Array<[number, number]> = []
    let last: Vector3 | null = null

    const at = (e: PointerEvent): [number, number] => {
      const r = el.getBoundingClientRect()
      return [(e.clientX - r.left) / r.width * 2 - 1, 1 - (e.clientY - r.top) / r.height * 2]
    }
    const hitAt = (p: [number, number]): SurfaceHit | null => {
      o.studio.camera.updateMatrixWorld()
      caster.setFromCamera(new Vector2(...p), o.studio.camera)
      return o.session.hitTest(caster.ray)
    }
    const radius = (): number => o.session.surface.diag * now.current.size / 100
    const showLine = (): void => {
      line.current?.setAttribute('points', points.map(([x, y]) => `${(x + 1) / 2 * el.clientWidth},${(1 - y) / 2 * el.clientHeight}`).join(' '))
    }
    const showRing = (e: PointerEvent, hit: SurfaceHit | null): void => {
      const d = ring.current
      if (d === null) return
      const t = now.current.tool
      const on = hit !== null && t !== 'lasso' && t !== 'move'
      d.style.display = on ? 'block' : 'none'
      if (!on) return
      const cam = o.studio.camera
      const dist = hit.point.clone().sub(cam.position).dot(cam.getWorldDirection(new Vector3()))
      const px = radius() / (dist * Math.tan(cam.fov * Math.PI / 360)) * el.clientHeight / 2
      const r = el.getBoundingClientRect()
      Object.assign(d.style, { left: `${e.clientX - r.left}px`, top: `${e.clientY - r.top}px`, width: `${px * 2}px`, height: `${px * 2}px` })
    }
    const frame = (): { right: Vector3, up: Vector3 } => ({ right: new Vector3().setFromMatrixColumn(o.studio.camera.matrixWorld, 0), up: new Vector3().setFromMatrixColumn(o.studio.camera.matrixWorld, 1) })

    const down = (e: PointerEvent): void => {
      if (e.button !== 0) return
      const s = now.current
      const p = at(e)
      const hit = s.tool === 'move' ? null : hitAt(p)
      // Beside the model the left button turns the view (the lasso may start there, though).
      const turn = s.tool === 'move' || (s.tool !== 'lasso' && hit === null)
      o.studio.setEditControls(turn)
      if (turn) return
      el.setPointerCapture(e.pointerId)
      setNote('')
      if (s.tool === 'lasso') { drawing = 'lasso'; points = [p]; showLine(); return }
      if (hit === null) return
      if (s.tool === 'select') { drawing = 'select'; o.session.selectAround(hit, radius(), !(s.take || e.altKey)); last = hit.point; refresh(); return }
      if (e.altKey && s.tool === 'clone') { o.session.cloneFrom = { point: hit.point, normal: hit.normal }; setNote('Copying from there. Now paint where it should go.'); return }
      if (e.altKey) { const c = o.session.pickColor(hit); if (c !== null) { setColor(toHex(c)); setTool('paint') } return }
      const brush: Brush = { tool: s.tool as PaintTool, radius: radius(), hardness: s.hard / 100, strength: s.strength / 100, color: fromHex(s.color), picture: picture.current ?? undefined }
      if (brush.tool === 'picture' && brush.picture === undefined) { setNote('Choose a picture first.'); return }
      if (brush.tool === 'clone' && o.session.cloneFrom === null) { setNote('First Alt+click the place to copy from.'); return }
      if (brush.tool === 'mirror' && o.session.mirror.share < 0.5) { setNote('This model is not alike on both sides, so there is nothing to copy. Use "Copy a spot" instead.'); return }
      try {
        o.session.beginStroke(brush, hit, frame())
        drawing = 'paint'; last = hit.point
        refresh()
      } catch (err) { setNote(message(err)) }
    }
    const move = (e: PointerEvent): void => {
      const p = at(e)
      if (drawing === 'lasso') { points.push(p); showLine(); return }
      if (e.buttons !== 0 && drawing === null) { if (ring.current !== null) ring.current.style.display = 'none'; return }
      const hit = now.current.tool === 'move' ? null : hitAt(p)
      showRing(e, hit)
      if (hit === null || drawing === null || last === null) return
      if (drawing === 'select') { o.session.selectAround(hit, radius(), !(now.current.take || e.altKey)); refresh(); return }
      if (now.current.tool === 'picture' || hit.point.distanceTo(last) < radius() * 0.2) return
      // Points in between, so that a quick move leaves no gaps.
      const n = Math.min(12, Math.ceil(hit.point.distanceTo(last) / (radius() * 0.4)))
      for (let i = 1; i < n; i++) {
        const q = o.session.surface.closest(last.clone().lerp(hit.point, i / n))
        if (q !== null && q.distance < radius()) o.session.dab({ point: q.point.clone(), normal: o.session.surface.normal(q.tri), tri: q.tri, distance: 0 })
      }
      o.session.dab(hit)
      last = hit.point
      o.session.show(); o.studio.requestRender()
    }
    const up = (): void => {
      if (drawing === 'lasso') {
        o.studio.camera.updateMatrixWorld()
        const n = o.session.selectLasso(points, o.studio.camera, !now.current.take)
        if (points.length > 5 && n === 0) setNote('Nothing of the model is inside that line.')
        points = []; showLine(); refresh()
      } else if (drawing === 'paint') {
        const r = o.session.endStroke()
        if (now.current.tool === 'mirror' && r.missed > 0.3) setNote('Part of this spot has no counterpart on the other side, so it was left as it was.')
        refresh()
      }
      drawing = null; last = null
    }
    const leave = (): void => { if (ring.current !== null) ring.current.style.display = 'none' }
    // Before the view's own controls, which otherwise decide first what the left button does.
    el.addEventListener('pointerdown', down, true)
    el.addEventListener('pointermove', move)
    el.addEventListener('pointerup', up)
    el.addEventListener('pointercancel', up)
    el.addEventListener('pointerleave', leave)
    return () => {
      el.removeEventListener('pointerdown', down, true)
      el.removeEventListener('pointermove', move)
      el.removeEventListener('pointerup', up)
      el.removeEventListener('pointercancel', up)
      el.removeEventListener('pointerleave', leave)
    }
  }, [state])

  // ------------------------------------------------------------------ actions

  const remove = (): void => {
    const s = open.current?.session
    if (s === undefined || s.selectedCount === 0) return
    try {
      const r = s.removeSelected()
      setNote(r.leftOpen > 0
        ? 'Removed, but one hole could not be closed. Undo and select a slightly different area.'
        : r.closed > 0 ? 'Removed. The hole is closed and coloured like the surface around it.' : 'Removed.')
    } catch (e) { setNote(message(e)) }
    refresh()
  }
  const undo = (): void => { open.current?.session.undo(); setNote(''); refresh() }
  const redo = (): void => { open.current?.session.redo(); setNote(''); refresh() }
  const clear = (): void => { open.current?.session.clearSelection(); refresh() }
  const cancel = (): void => {
    if (open.current?.session.changed === true && !window.confirm('Close the editor without keeping your changes?')) return
    closeEditor()
  }
  const finish = async (): Promise<void> => {
    const s = open.current?.session
    if (s === undefined) return
    if (!s.changed) { closeEditor(); return }
    setState('busy')
    try {
      const glb = await s.exportGlb()
      const vertices = s.surface.parts.reduce((a, p) => a + p.vertCount, 0)
      job.done(glb, s.surface.triCount, vertices)
      closeEditor()
    } catch (e) {
      setState('ready')
      toast('error', 'Could not keep the changes', message(e))
    }
  }

  useEffect(() => {
    const key = (e: KeyboardEvent): void => {
      const field = (e.target as HTMLElement).tagName === 'INPUT' && (e.target as HTMLInputElement).type !== 'range'
      if (field || now.current.state !== 'ready') return
      const k = e.key.toLowerCase()
      if ((e.ctrlKey || e.metaKey) && k === 'z' && !e.shiftKey) { e.preventDefault(); undo() } else if ((e.ctrlKey || e.metaKey) && (k === 'y' || k === 'z')) { e.preventDefault(); redo() } else if (k === 'delete' || k === 'backspace') remove()
      else if (k === 'escape') clear()
      else if (k === '[') setSize(v => Math.max(0.5, v / 1.2))
      else if (k === ']') setSize(v => Math.min(15, v * 1.2))
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  })

  const shape = SHAPE_TOOLS.includes(tool); const paint = PAINT_TOOLS.includes(tool)
  const current = TOOLS.find(t => t.id === tool)
  const view = (v: 'front' | 'side' | 'back' | 'top') => () => open.current?.studio.frame(v, 1)
  const brushSize = <Slider label="Brush size (keys [ and ])" value={size} min={0.5} max={15} step={0.1} unit="" set={setSize} id="edit-size" />
  const toolButton = (id: Tool): ReactElement => (
    <button key={id} className={`btn tool ${tool === id ? 'on' : ''}`} aria-pressed={tool === id} disabled={state !== 'ready' || (PAINT_TOOLS.includes(id) && !canPaint)} onClick={() => { setTool(id); setNote('') }} data-testid={`edit-${id}`}>
      {TOOLS.find(t => t.id === id)!.label}
    </button>
  )

  return (
    <div className="editor" data-testid="editor" data-state={state}>
      <header className="editor-head">
        <strong>Edit model</strong><span className="editor-name">{job.name}</span>
        <button className="btn" disabled={!steps.undo || state !== 'ready'} onClick={undo} title="Ctrl+Z" data-testid="edit-undo">Undo</button>
        <button className="btn" disabled={!steps.redo || state !== 'ready'} onClick={redo} title="Ctrl+Y" data-testid="edit-redo">Redo</button>
        <span className="grow" />
        <button className="btn" onClick={cancel} disabled={state === 'busy'} data-testid="edit-cancel">Cancel</button>
        <button className="btn primary" onClick={() => { void finish() }} disabled={state !== 'ready'} data-testid="edit-done">{state === 'busy' ? 'Writing the model…' : 'Keep changes'}</button>
      </header>
      <div className="workspace">
        <main className="viewport-wrap">
          <div className={`viewport tool-${tool}`} ref={host} data-testid="edit-view" />
          <svg className="editor-line"><polygon ref={line} /></svg>
          <div className={`touchup-cursor ${shape ? (take ? 'restore' : 'erase') : ''}`} ref={ring} style={{ display: 'none' }} />
          {state === 'loading' && <div className="busy"><div className="spinner" /><span>Opening the model…</span></div>}
          {state === 'error' && <div className="error-banner" data-testid="edit-error">{error}</div>}
          <div className="view-toolbar">
            <button className="tbtn" onClick={view('front')}>Front</button>
            <button className="tbtn" onClick={view('side')}>Side</button>
            <button className="tbtn" onClick={view('back')}>Back</button>
            <button className="tbtn" onClick={view('top')}>Top</button>
          </div>
          <div className="view-hint" data-testid="edit-note">{note !== '' ? note : 'Right-drag turns the model, scroll zooms, middle-drag moves it.'}</div>
        </main>
        <aside className="side-panel">
          <div className="side-scroll">
            <section className="section">
              <h3>Remove a part</h3>
              <div className="tools">{SHAPE_TOOLS.map(toolButton)}</div>
              {shape && <p className="hint">{current!.hint}</p>}
              {tool === 'select' && brushSize}
              {shape && (
                <label className="check"><input type="checkbox" checked={take} onChange={e => setTake(e.target.checked)} data-testid="edit-take" />Take away from the selection</label>
              )}
              <button className="btn primary" disabled={selected === 0 || state !== 'ready'} onClick={remove} data-testid="edit-remove">Remove selected part</button>
              {selected > 0 && <button className="btn" onClick={clear} data-testid="edit-clear">Select nothing</button>}
            </section>
            <section className="section">
              <h3>Fix the texture</h3>
              <div className="tools">{PAINT_TOOLS.map(toolButton)}</div>
              {!canPaint && state === 'ready' && <p className="hint">This model has no texture to paint on.</p>}
              {paint && <p className="hint">{current!.hint}</p>}
              {warn !== '' && canPaint && <p className="hint warn">{warn}</p>}
              {paint && brushSize}
              {tool === 'paint' && (
                <label className="field inline"><span>Colour</span><input type="color" value={color} onChange={e => setColor(e.target.value)} data-testid="edit-color" /></label>
              )}
              {tool === 'picture' && <PicturePicker photoUrl={job.photoUrl} onChange={p => { picture.current = p }} />}
              {paint && <Slider label="Strength" value={strength} min={10} max={100} step={5} unit="%" set={setStrength} id="edit-strength" />}
              {paint && tool !== 'soften' && <Slider label="Edge" value={hard} min={0} max={95} step={5} unit="% hard" set={setHard} id="edit-hard" />}
            </section>
            <section className="section">
              <button className={`btn tool ${tool === 'move' ? 'on' : ''}`} aria-pressed={tool === 'move'} onClick={() => setTool('move')} data-testid="edit-move">Only look around</button>
            </section>
          </div>
        </aside>
      </div>
    </div>
  )
}

function Slider ({ label, value, min, max, step, unit, set, id }: { label: string, value: number, min: number, max: number, step: number, unit: string, set: (v: number) => void, id: string }): ReactElement {
  return (
    <label className="field">
      <span>{label}{unit !== '' && <em> {Math.round(value)}{unit}</em>}</span>
      <input type="range" min={min} max={max} step={step} value={value} onChange={e => set(Number(e.target.value))} data-testid={id} />
    </label>
  )
}

/** Shows a picture with a circle on it: what is inside the circle goes onto the model. */
function PicturePicker ({ photoUrl, onChange }: { photoUrl?: string, onChange: (p: (Pixels & { cx: number, cy: number, r: number, flip: boolean }) | null) => void }): ReactElement {
  const [url, setUrl] = useState<string | null>(photoUrl ?? null)
  const [pixels, setPixels] = useState<Pixels | null>(null)
  const [spot, setSpot] = useState({ x: 0.5, y: 0.5 })
  const [r, setR] = useState(10) // percent of the picture's width
  const [flip, setFlip] = useState(false)
  const input = useRef<HTMLInputElement>(null)
  const own = useRef<string | null>(null)
  useEffect(() => () => { if (own.current !== null) URL.revokeObjectURL(own.current) }, [])
  useEffect(() => {
    onChange(pixels === null ? null : { ...pixels, cx: spot.x * pixels.width, cy: spot.y * pixels.height, r: r / 100 * pixels.width, flip })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pixels, spot, r, flip])
  const place = (e: React.PointerEvent): void => {
    if (e.buttons === 0) return
    const b = e.currentTarget.getBoundingClientRect()
    setSpot({ x: Math.max(0, Math.min(1, (e.clientX - b.left) / b.width)), y: Math.max(0, Math.min(1, (e.clientY - b.top) / b.height)) })
  }
  return (
    <>
      <input
        ref={input} type="file" hidden accept="image/*" data-testid="edit-picture-input"
        onChange={e => {
          const f = e.target.files?.[0]; e.target.value = ''
          if (f === undefined) return
          if (own.current !== null) URL.revokeObjectURL(own.current)
          own.current = URL.createObjectURL(f); setPixels(null); setUrl(own.current)
        }}
      />
      {url !== null && (
        <div className="picture-pick" onPointerDown={place} onPointerMove={place} data-testid="edit-picture-area">
          <img
            src={url} alt="" draggable={false}
            onLoad={e => { const i = e.currentTarget; setPixels(readImage(i, i.naturalWidth, i.naturalHeight)) }}
            onError={() => { setUrl(null); toast('error', 'Could not open that picture') }}
          />
          <div className="picture-spot" style={{ left: `${spot.x * 100}%`, top: `${spot.y * 100}%`, width: `${r * 2}%` }} />
        </div>
      )}
      <button className="btn" onClick={() => input.current?.click()}>{url === null ? 'Choose a picture…' : 'Another picture…'}</button>
      {url !== null && <Slider label="Circle" value={r} min={1} max={50} step={0.5} unit="" set={setR} id="edit-circle" />}
      {url !== null && <label className="check"><input type="checkbox" checked={flip} onChange={e => setFlip(e.target.checked)} />Flip left and right (for the other eye)</label>}
    </>
  )
}
