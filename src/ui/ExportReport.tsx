import type { GlbReport } from '../core/export/glbInspect'
import { useStudio } from '../state/store'

export function ExportReport ({ report, onClose }: { report: GlbReport, onClose: () => void }) {
  const file = useStudio(s => s.exportState.lastFile)
  const loopNaming = useStudio(s => s.exportState.loopNaming)
  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal" onClick={e => e.stopPropagation()} data-testid="export-report">
        <header>
          <h2>{report.ok ? '✅ Export validated' : '⚠ Export problems'}</h2>
          <button className="icon-btn" onClick={onClose} data-testid="report-close">✕</button>
        </header>
        {file !== null && report.ok && <p>Saved <strong>{file}</strong> ({(report.fileSize / 1024).toFixed(0)} KB). The file was read back and checked before downloading.</p>}
        <div className="report-grid">
          <div><span>Bones</span><strong>{report.joints}</strong></div>
          <div><span>Skinned meshes</span><strong>{report.skinnedPrimitives}</strong></div>
          <div><span>Vertices</span><strong>{report.vertices.toLocaleString()}</strong></div>
          <div><span>Materials</span><strong>{report.materials}</strong></div>
          <div><span>Textures</span><strong>{report.textures}</strong></div>
          <div><span>Weight error</span><strong>{report.maxWeightSumError.toExponential(1)}</strong></div>
        </div>
        <h3>Animations ({report.animations.length})</h3>
        <table className="report-table">
          <thead><tr><th>Clip in file</th><th>Length</th><th>Channels</th><th>Loop</th></tr></thead>
          <tbody>
            {report.animations.map(a => (
              <tr key={a.name}><td>{a.name}</td><td>{a.duration.toFixed(2)}s</td><td>{a.channels}</td><td>{a.loop === true ? 'yes' : 'no'}</td></tr>
            ))}
          </tbody>
        </table>
        {report.errors.length > 0 && <div className="notice error">{report.errors.map(e => <div key={e}>{e}</div>)}</div>}
        {report.warnings.length > 0 && <div className="notice warn">{report.warnings.map(e => <div key={e}>{e}</div>)}</div>}
        <h3>Using it in Godot 4</h3>
        <ol className="godot-steps">
          <li>Copy the .glb into your Godot project folder. Godot imports it automatically.</li>
          <li>Drag it into a scene (or open it and choose “New Inherited Scene”).</li>
          <li>The <code>AnimationPlayer</code> node contains every clip; call <code>$AnimationPlayer.play("Walk")</code>.</li>
          {loopNaming === 'suffix'
            ? <li>Looping clips were saved as <code>Name-loop</code>; Godot removes the suffix and turns looping on.</li>
            : <li>Set looping per clip in the Import dock (Advanced Import Settings → Animation → Loop Mode).</li>}
        </ol>
      </div>
    </div>
  )
}
