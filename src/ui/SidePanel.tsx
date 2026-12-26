import type { ReactNode } from 'react'
import { TEMPLATES, getTemplate } from '../core/rig/templates'
import type { BodyTypeId } from '../core/rig/types'
import { FORMAT_INFO, type ExportFormat } from '../core/export/rigExport'
import {
  applyAdjust, autoRig, cancelAdjust, canUseMixamo, desktop, resetJoints, rig, saveActive, setBodyType, setFormat, setNaming,
  setKeepPose, setPose, showInFolder, startAdjust, turn, useApp, type Item
} from '../state/app'

function Section ({ title, children, right }: { title: string, children: ReactNode, right?: ReactNode }) {
  return (
    <section className="section">
      <div className="section-head"><h3>{title}</h3>{right}</div>
      {children}
    </section>
  )
}

function CharacterSection ({ item }: { item: Item }) {
  const d = item.detection
  const busy = item.status === 'loading' || item.status === 'detecting' || item.status === 'rigging'
  return (
    <Section
      title="Character"
      right={d !== null && !item.typeLocked
        ? <span className={`badge ${d.confidence}`} title="How clear the evidence was">{d.confidence === 'high' ? 'Detected' : 'Best guess'}</span>
        : item.typeLocked ? <span className="badge manual">Chosen by you</span> : null}
    >
      <label className="field">
        <span>Body type</span>
        <select
          className="select" value={item.bodyType} disabled={busy} data-testid="body-type"
          onChange={e => setBodyType(item.id, e.target.value as BodyTypeId)}
        >
          {TEMPLATES.map(t => <option key={t.id} value={t.id}>{t.icon} {t.name}</option>)}
        </select>
      </label>
      <p className="hint">{getTemplate(item.bodyType).description}</p>
      {d !== null && (
        <details className="reasons">
          <summary>Why {getTemplate(d.bodyType).name.toLowerCase()}?</summary>
          <ul>{d.reasons.map((r, i) => <li key={i}>{r}</li>)}</ul>
        </details>
      )}
      <div className="meta">{item.format} · {item.vertices.toLocaleString()} vertices</div>
      {item.warnings.length > 0 && <ul className="warnings">{item.warnings.map((w, i) => <li key={i}>{w}</li>)}</ul>}
    </Section>
  )
}

function OrientationSection ({ item }: { item: Item }) {
  const busy = item.status === 'loading' || item.status === 'detecting' || item.status === 'rigging'
  return (
    <Section title="Facing">
      <p className="hint">The purple arrow on the floor should point where the character looks. If it doesn't, turn it:</p>
      <div className="btn-grid">
        <button className="btn" disabled={busy} onClick={() => turn(item.id, 'left')}>⟲ Turn left</button>
        <button className="btn" disabled={busy} onClick={() => turn(item.id, 'right')}>⟳ Turn right</button>
        <button className="btn" disabled={busy} onClick={() => turn(item.id, 'around')} data-testid="turn-around">↻ Turn around</button>
      </div>
      <details className="more">
        <summary>Lying down or upside down?</summary>
        <div className="btn-grid">
          <button className="btn" disabled={busy} onClick={() => turn(item.id, 'tip-forward')}>Tip forward</button>
          <button className="btn" disabled={busy} onClick={() => turn(item.id, 'tip-back')}>Tip back</button>
          <button className="btn" disabled={busy} onClick={() => turn(item.id, 'roll')}>Roll sideways</button>
          <button className="btn" disabled={busy} onClick={() => turn(item.id, 'upside-down')}>Flip upside down</button>
          <button className="btn" disabled={busy} onClick={() => turn(item.id, 'reset')}>Reset</button>
        </div>
      </details>
    </Section>
  )
}

/** What straightening did to the model's pose, with a way back to the model's own pose. */
function PoseSection ({ item }: { item: Item }) {
  const busy = item.status === 'loading' || item.status === 'detecting' || item.status === 'rigging'
  const p = item.pose
  if (p === null) return null
  const sym = p.symmetry !== null ? ` (${Math.round(p.symmetry * 100)}% of it mirrored onto itself)` : ''
  const what = p.tpose && p.evened
    ? 'The arms were raised to a T-pose and left and right were evened out'
    : p.tpose ? 'The arms were raised to a T-pose' : `Left and right were evened out${sym}`
  return (
    <Section
      title="Pose"
      right={<span className={`badge ${p.straightened || p.created === true ? 'high' : 'manual'}`} data-testid="pose-badge">{p.straightened ? 'Straightened' : p.created === true ? 'Symmetrical' : 'As made'}</span>}
    >
      {p.straightened
        ? <p className="hint" data-testid="pose-text">{what}, then the model was rigged again in that pose. The saved model is the straightened one.</p>
        : p.created === true
          ? <p className="hint" data-testid="pose-text">The model was put in a symmetrical pose when it was created.</p>
          : <p className="hint" data-testid="pose-text">Kept as made: {p.reason ?? 'nothing to straighten'}.</p>}
      {p.straightened && <button className="btn" disabled={busy} onClick={() => setKeepPose(item.id, true)} data-testid="keep-pose">Use the original pose</button>}
      {item.keepPose && <button className="btn" disabled={busy} onClick={() => setKeepPose(item.id, false)} data-testid="straighten-pose">Straighten the pose</button>}
    </Section>
  )
}

function RigSection ({ item }: { item: Item }) {
  const adjusting = useApp(s => s.adjusting)
  const symmetry = useApp(s => s.symmetry)
  const pose = useApp(s => s.pose)
  const busy = item.status === 'loading' || item.status === 'detecting' || item.status === 'rigging'
  if (adjusting) {
    return (
      <Section title="Adjust joints">
        <p className="hint">Drag the dots in the view. When you are happy, rebuild the rig with your joints.</p>
        <label className="check">
          <input type="checkbox" checked={symmetry} onChange={e => useApp.setState({ symmetry: e.target.checked })} />
          Mirror left and right
        </label>
        <div className="btn-row">
          <button className="btn primary" onClick={() => { void applyAdjust() }} data-testid="apply-joints">Apply &amp; re-rig</button>
          <button className="btn" onClick={cancelAdjust}>Cancel</button>
        </div>
        <button className="btn ghost" onClick={resetJoints}>Put joints back where detected</button>
      </Section>
    )
  }
  return (
    <Section title="Rig">
      {item.status === 'rigged' && item.stats !== null && (
        <div className="stats" data-testid="rig-stats">
          <div><strong>{item.stats.bones}</strong><span>bones</span></div>
          <div><strong>{item.stats.vertices.toLocaleString()}</strong><span>vertices skinned</span></div>
          <div><strong>{(item.stats.ms / 1000).toFixed(1)} s</strong><span>time</span></div>
        </div>
      )}
      {item.status === 'needs-rig' && (
        <button className="btn primary big" onClick={() => { void rig(item.id) }} data-testid="rig-button">Rig this character</button>
      )}
      {item.status === 'error' && (
        <button className="btn primary" onClick={() => { void autoRig(item.id) }}>Try again</button>
      )}
      <div className="btn-row">
        <button className="btn" disabled={busy || item.status === 'error'} onClick={startAdjust} data-testid="adjust-joints">Adjust joints</button>
        <button className="btn" disabled={busy} onClick={() => { void autoRig(item.id) }} title="Detect again and rebuild everything">Start over</button>
      </div>
      {item.jointsEdited && item.status === 'rigged' && <p className="hint">Using your adjusted joints.</p>}
      {item.status === 'rigged' && (
        <label className="field">
          <span>Test pose <em>(preview only, not saved)</em></span>
          <input
            type="range" min={-1} max={1} step={0.01} value={pose} data-testid="pose-slider"
            onChange={e => setPose(Number(e.target.value))} onDoubleClick={() => setPose(0)}
          />
        </label>
      )}
    </Section>
  )
}

/** Always-visible save button at the bottom of the panel. */
function SaveBar ({ item }: { item: Item }) {
  const format = useApp(s => s.format)
  const saving = useApp(s => s.saving)
  const rigged = item.status === 'rigged'
  return (
    <div className="save-bar">
      <button className="btn primary big" disabled={!rigged || saving} onClick={() => { void saveActive() }} data-testid="save-button">
        {saving ? 'Saving…' : `${desktop !== null ? 'Save' : 'Download'} as ${FORMAT_INFO[format].label}${desktop !== null ? '…' : ''}`}
      </button>
      {item.saved !== null && (
        <div className="saved">
          Saved: <span title={item.saved}>{item.saved.split(/[\\/]/).pop()}</span>
          {desktop !== null && <button className="link" onClick={() => showInFolder(item.saved!)}>Show in folder</button>}
        </div>
      )}
    </div>
  )
}

function SaveSection ({ item }: { item: Item }) {
  const format = useApp(s => s.format)
  const naming = useApp(s => s.naming)
  const mixamo = canUseMixamo(item)
  return (
    <Section title="File format">
      <div className="formats" role="radiogroup">
        {(Object.keys(FORMAT_INFO) as ExportFormat[]).map(f => (
          <label key={f} className={`format ${format === f ? 'on' : ''}`}>
            <input type="radio" name="format" checked={format === f} onChange={() => setFormat(f)} data-testid={`format-${f}`} />
            <strong>{FORMAT_INFO[f].label}</strong>
            <span>{FORMAT_INFO[f].hint}</span>
          </label>
        ))}
      </div>
      <label className="field">
        <span>Bone names</span>
        <select className="select" value={mixamo ? naming : 'default'} disabled={!mixamo} onChange={e => setNaming(e.target.value as 'default' | 'mixamo')} data-testid="naming">
          <option value="default">Descriptive (hips, arm_l_upper…)</option>
          <option value="mixamo">Mixamo (mixamorig:Hips…)</option>
        </select>
      </label>
      {!mixamo && <p className="hint">Mixamo names are available for humanoid characters.</p>}
    </Section>
  )
}

export function SidePanel () {
  const item = useApp(s => s.items.find(i => i.id === s.activeId))
  if (item === undefined) {
    return (
      <aside className="side-panel">
        <div className="side-scroll">
        <Section title="How it works">
          <ol className="steps">
            <li>Open one or more character models.</li>
            <li>The rigger detects the body type and which way it faces.</li>
            <li>Joints are placed from the body shape and the mesh is skinned.</li>
            <li>Check it with the test pose, fix anything that is off, and save as GLB, FBX or glTF.</li>
          </ol>
          <p className="hint">Everything runs on this computer. Nothing is uploaded.</p>
        </Section>
        </div>
      </aside>
    )
  }
  return (
    <aside className="side-panel" data-testid="side-panel">
      <div className="side-scroll">
        <CharacterSection item={item} />
        <OrientationSection item={item} />
        <PoseSection item={item} />
        <RigSection item={item} />
        <SaveSection item={item} />
      </div>
      <SaveBar item={item} />
    </aside>
  )
}
