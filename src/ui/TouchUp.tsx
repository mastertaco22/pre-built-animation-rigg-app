import { useEffect, useRef, useState, type ReactElement } from 'react'
import { saveTouchUp, useCreate, type ViewName } from '../state/create'
import { fillFromSurroundings } from './fill'

type Tool = 'erase' | 'restore' | 'fill'
const MAX_UNDO = 30

function loadImage (url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image()
    img.onload = () => resolve(img)
    img.onerror = () => reject(new Error('Could not load the picture.'))
    img.src = url
  })
}

/**
 * Touch-up brush for the cut-out the models will see: "Erase" paints parts out (an extra leg, a
 * stray flame, a piece of another picture), "Restore" paints the original picture back. The faint
 * picture behind shows what was cut away.
 */
export function TouchUp ({ view, onClose }: { view?: ViewName, onClose: () => void }): ReactElement {
  const cutoutUrl = useCreate(s => view === undefined ? s.cutoutUrl : s.views[view]?.cutoutUrl ?? null)
  const sourceUrl = useCreate(s => view === undefined ? s.sourceUrl : s.views[view]?.sourceUrl ?? null)
  const canvas = useRef<HTMLCanvasElement>(null)
  /** Where the Fill brush has painted in the current stroke (filled when the stroke ends). */
  const overlay = useRef<HTMLCanvasElement>(null)
  const source = useRef<HTMLImageElement | null>(null)
  const original = useRef<ImageData | null>(null)
  const undo = useRef<ImageData[]>([])
  const last = useRef<{ x: number, y: number } | null>(null)
  const [tool, setTool] = useState<Tool>('erase')
  const [size, setSize] = useState(4) // percent of the picture's width
  const [ready, setReady] = useState(false)
  const [undoCount, setUndoCount] = useState(0)
  const [saving, setSaving] = useState(false)
  const [cursor, setCursor] = useState<{ x: number, y: number } | null>(null)

  useEffect(() => {
    if (cutoutUrl === null || sourceUrl === null) return
    let alive = true
    void Promise.all([loadImage(cutoutUrl), loadImage(sourceUrl)]).then(([cut, src]) => {
      const c = canvas.current
      if (!alive || c === null) return
      c.width = cut.naturalWidth
      c.height = cut.naturalHeight
      if (overlay.current !== null) { overlay.current.width = c.width; overlay.current.height = c.height }
      const ctx = c.getContext('2d', { willReadFrequently: true })!
      ctx.drawImage(cut, 0, 0)
      original.current = ctx.getImageData(0, 0, c.width, c.height)
      source.current = src
      setReady(true)
    })
    return () => { alive = false }
  }, [cutoutUrl, sourceUrl])

  const toCanvas = (e: React.PointerEvent): { x: number, y: number } => {
    const c = canvas.current!
    const r = c.getBoundingClientRect()
    return { x: (e.clientX - r.left) * c.width / r.width, y: (e.clientY - r.top) * c.height / r.height }
  }

  const radius = (): number => (canvas.current?.width ?? 512) * size / 200

  const dab = (from: { x: number, y: number }, to: { x: number, y: number }): void => {
    const c = tool === 'fill' ? overlay.current! : canvas.current!
    const ctx = c.getContext('2d')!
    const r = radius()
    ctx.save()
    ctx.beginPath()
    // A stroke from the last point to this one, so fast moves leave no gaps.
    const steps = Math.max(1, Math.ceil(Math.hypot(to.x - from.x, to.y - from.y) / (r / 3)))
    for (let i = 0; i <= steps; i++) {
      const x = from.x + (to.x - from.x) * i / steps
      const y = from.y + (to.y - from.y) * i / steps
      ctx.moveTo(x + r, y)
      ctx.arc(x, y, r, 0, Math.PI * 2)
    }
    if (tool === 'erase') {
      ctx.globalCompositeOperation = 'destination-out'
      ctx.fillStyle = '#000'
      ctx.fill()
    } else if (tool === 'fill') {
      ctx.fillStyle = 'rgba(90, 200, 255, 0.55)'
      ctx.fill()
    } else if (source.current !== null) {
      ctx.clip()
      ctx.globalCompositeOperation = 'source-over'
      ctx.drawImage(source.current, 0, 0, c.width, c.height)
    }
    ctx.restore()
  }

  const down = (e: React.PointerEvent): void => {
    if (!ready || saving) return
    e.currentTarget.setPointerCapture(e.pointerId)
    const c = canvas.current!
    undo.current.push(c.getContext('2d')!.getImageData(0, 0, c.width, c.height))
    if (undo.current.length > MAX_UNDO) undo.current.shift()
    setUndoCount(undo.current.length)
    const p = toCanvas(e)
    last.current = p
    dab(p, p)
  }
  const move = (e: React.PointerEvent): void => {
    const r = e.currentTarget.getBoundingClientRect()
    setCursor({ x: e.clientX - r.left, y: e.clientY - r.top })
    if (last.current === null) return
    const p = toCanvas(e)
    dab(last.current, p)
    last.current = p
  }
  const up = (): void => {
    if (last.current !== null && tool === 'fill') applyFill()
    last.current = null
  }

  /** Fills where the Fill brush painted with the colours around it (fill.ts). */
  const applyFill = (): void => {
    const c = canvas.current!; const o = overlay.current!
    const octx = o.getContext('2d', { willReadFrequently: true })!
    const painted = octx.getImageData(0, 0, o.width, o.height).data
    const mask = new Uint8Array(o.width * o.height)
    for (let i = 0; i < mask.length; i++) mask[i] = painted[i * 4 + 3] > 0 ? 1 : 0
    octx.clearRect(0, 0, o.width, o.height)
    const ctx = c.getContext('2d', { willReadFrequently: true })!
    const img = ctx.getImageData(0, 0, c.width, c.height)
    if (fillFromSurroundings(img.data, c.width, c.height, mask) > 0) ctx.putImageData(img, 0, 0)
  }

  const doUndo = (): void => {
    const prev = undo.current.pop()
    if (prev !== undefined) canvas.current!.getContext('2d')!.putImageData(prev, 0, 0)
    setUndoCount(undo.current.length)
  }
  const reset = (): void => {
    if (original.current === null) return
    const c = canvas.current!
    undo.current.push(c.getContext('2d')!.getImageData(0, 0, c.width, c.height))
    setUndoCount(undo.current.length)
    c.getContext('2d')!.putImageData(original.current, 0, 0)
  }
  const save = async (): Promise<void> => {
    setSaving(true)
    const blob = await new Promise<Blob | null>(resolve => canvas.current!.toBlob(resolve, 'image/png'))
    if (blob !== null && await saveTouchUp(new Uint8Array(await blob.arrayBuffer()), view)) onClose()
    setSaving(false)
  }

  useEffect(() => {
    const key = (e: KeyboardEvent): void => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') { e.preventDefault(); doUndo() }
      if (e.key === 'Escape') onClose()
      if (e.key === 'e') setTool('erase')
      if (e.key === 'r') setTool('restore')
      if (e.key === 'f') setTool('fill')
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  })

  const displayRadius = (): number => {
    const c = canvas.current
    if (c === null) return 0
    return radius() * c.getBoundingClientRect().width / c.width
  }

  return (
    <div className="touchup-backdrop" data-testid="touchup">
      <div className="touchup">
        <div className="touchup-head">
          <h2>Touch up the picture</h2>
          <p className="hint">
            Paint out what should not be on the model: an extra leg, a stray flame, a piece of another picture.
            {' '}<strong>Fill</strong> paints over a spot with the colours around it (where a removed leg crossed the
            body). <strong>Restore</strong> paints the original back. The faint picture behind shows what was cut away.
          </p>
        </div>
        <div className="touchup-tools">
          <div className="seg">
            <button className={tool === 'erase' ? 'on' : ''} onClick={() => setTool('erase')} data-testid="tool-erase">Erase <kbd>E</kbd></button>
            <button className={tool === 'restore' ? 'on' : ''} onClick={() => setTool('restore')} data-testid="tool-restore">Restore <kbd>R</kbd></button>
            <button className={tool === 'fill' ? 'on' : ''} onClick={() => setTool('fill')} data-testid="tool-fill" title="Paints over a spot with the colours around it: the stump of an erased leg, a stray patch">Fill <kbd>F</kbd></button>
          </div>
          <label className="field inline">
            <span>Brush</span>
            <input type="range" min={1} max={15} step={0.5} value={size} onChange={e => setSize(Number(e.target.value))} data-testid="brush-size" />
          </label>
          <button className="btn" disabled={undoCount === 0} onClick={doUndo}>Undo <kbd>Ctrl+Z</kbd></button>
          <button className="btn" disabled={!ready} onClick={reset}>Start over</button>
        </div>
        <div
          className="touchup-stage checker"
          onPointerLeave={() => setCursor(null)}
        >
          {sourceUrl !== null && <img className="touchup-ghost" src={sourceUrl} alt="" />}
          <canvas
            ref={canvas}
            className={`touchup-canvas ${tool}`}
            onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up}
            data-testid="touchup-canvas"
          />
          <canvas ref={overlay} className="touchup-canvas touchup-overlay" />
          {cursor !== null && ready && (
            <div className={`touchup-cursor ${tool}`} style={{ left: cursor.x, top: cursor.y, width: displayRadius() * 2, height: displayRadius() * 2 }} />
          )}
          {!ready && <div className="ph">Loading…</div>}
        </div>
        <div className="touchup-foot">
          <button className="btn" onClick={onClose}>Cancel</button>
          <button className="btn primary" disabled={!ready || saving} onClick={() => { void save() }} data-testid="touchup-save">
            {saving ? 'Saving…' : 'Use this picture'}
          </button>
        </div>
      </div>
    </div>
  )
}
