import { useState } from 'react'
import { useStudio } from '../state/store'
import { togglePlay, seek, setGlobalSpeed, exportCurrentGlb, playActive } from '../state/controller'
import { Button } from './widgets'
import { ExportReport } from './ExportReport'

export function Timeline () {
  const playing = useStudio(s => s.playing)
  const time = useStudio(s => s.time)
  const duration = useStudio(s => s.duration)
  const speed = useStudio(s => s.globalSpeed)
  const active = useStudio(s => s.activeAnim)
  const anims = useStudio(s => s.anims)
  const rig = useStudio(s => s.rig.status)
  const busy = useStudio(s => s.busy)
  const loopNaming = useStudio(s => s.exportState.loopNaming)
  const report = useStudio(s => s.exportState.lastReport)
  const [showReport, setShowReport] = useState(false)
  const a = anims.find(x => x.id === active)
  const selected = anims.filter(x => x.selected).length
  const canExport = (rig === 'ready' || rig === 'stale') && selected > 0 && busy === null
  const fps = 30
  const frame = Math.round(time * fps)
  const total = Math.round(duration * fps)

  return (
    <div className="timeline" data-testid="timeline">
      <div className="tl-transport">
        <button className="tl-btn" onClick={() => { seek(0) }} disabled={active === null} title="Go to start">⏮</button>
        <button className="tl-btn play" onClick={togglePlay} disabled={rig !== 'ready' && rig !== 'stale'} title="Play / pause (Space)" data-testid="play-toggle">{playing ? '❚❚' : '▶'}</button>
        <button className="tl-btn" onClick={() => playActive(0)} disabled={active === null} title="Restart">⟲</button>
      </div>
      <div className="tl-track">
        <div className="tl-meta">
          <strong>{a?.name ?? 'No animation selected'}</strong>
          <span>{time.toFixed(2)}s / {duration.toFixed(2)}s · frame {frame}/{total}</span>
        </div>
        <input
          className="tl-scrub" type="range" min={0} max={Math.max(duration, 0.001)} step={1 / fps} value={Math.min(time, duration)}
          onChange={e => seek(Number(e.target.value))} disabled={active === null} data-testid="scrubber"
        />
        <div className="tl-ticks">
          {Array.from({ length: 11 }, (_, i) => <span key={i} />)}
        </div>
      </div>
      <div className="tl-speed">
        <span>Speed</span>
        <select value={speed} onChange={e => setGlobalSpeed(Number(e.target.value))} data-testid="global-speed">
          {[0.25, 0.5, 1, 1.5, 2].map(s => <option key={s} value={s}>{s}×</option>)}
        </select>
      </div>
      <div className="tl-export">
        <label className="mini-select" title="How looping clips are marked for Godot">
          <select value={loopNaming} onChange={e => useStudio.setState(s => ({ exportState: { ...s.exportState, loopNaming: e.target.value as 'suffix' | 'plain' } }))} data-testid="loop-naming">
            <option value="suffix">Godot auto-loop (Walk-loop → Walk)</option>
            <option value="plain">Plain names (set loop in Godot)</option>
          </select>
        </label>
        <Button variant="primary" disabled={!canExport} onClick={() => { void exportCurrentGlb().then(r => { if (r !== null) setShowReport(true) }) }} testId="export-glb">
          ⬇ Export GLB ({selected})
        </Button>
        {report !== null && <button className="link-btn" onClick={() => setShowReport(true)}>Report</button>}
      </div>
      {showReport && report !== null && <ExportReport report={report} onClose={() => setShowReport(false)} />}
    </div>
  )
}
