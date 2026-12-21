import { useRef, useState } from 'react'
import { useStudio } from '../state/store'
import {
  loadSample, rotateBy, updateTransform, resetTransform, fitSize, setBodyType, resetMarkers,
  mirrorLeftToRight, setStep, generateRig, selectBone, setMarkerPosition, confirmMarker, session
} from '../state/controller'
import { TEMPLATES, getTemplate } from '../core/rig/templates'
import { Section, Button, Toggle, Slider, Hint, ProgressBar, NumberField } from './widgets'
import { importAny, replacingCurrent, listLayouts, saveLayout, useLayout as applyLayoutByName, deleteLayout } from '../state/projects'
import { QueuePanel } from './QueuePanel'
import type { Vec3 } from '../core/types'

const ACCEPT = '.glb,.gltf,.fbx,.obj,.bin,.mtl,.png,.jpg,.jpeg,.webp,.tga,.bmp'

const SAMPLES: Array<{ file: string, label: string, body: string }> = [
  { file: 'fox.glb', label: 'Fox', body: 'quadruped' },
  { file: 'dog.glb', label: 'Dog', body: 'quadruped' },
  { file: 'cat.glb', label: 'Cat', body: 'quadruped' },
  { file: 'horse.glb', label: 'Horse', body: 'quadruped' },
  { file: 'human.glb', label: 'Human', body: 'humanoid' },
  { file: 'kaiju.glb', label: 'Kaiju', body: 'biped' },
  { file: 'dragon.glb', label: 'Dragon', body: 'dragon' },
  { file: 'bird.glb', label: 'Bird', body: 'bird' },
  { file: 'snake.glb', label: 'Snake', body: 'serpent' },
  { file: 'spider.glb', label: 'Spider', body: 'spider' },
  { file: 'shark.glb', label: 'Shark', body: 'fish' },
  { file: 'beetle.glb', label: 'Beetle', body: 'insect' },
  { file: 'slime.glb', label: 'Slime', body: 'blob' }
]

const FORWARD_OPTIONS: Array<{ label: string, yaw: number }> = [
  { label: 'Front is +Z (Godot / glTF)', yaw: 0 },
  { label: 'Front is −Z', yaw: 180 },
  { label: 'Front is +X', yaw: -90 },
  { label: 'Front is −X', yaw: 90 }
]

export function LeftPanel () {
  const step = useStudio(s => s.step)
  return (
    <aside className="panel left-panel" data-testid="left-panel">
      <QueuePanel />
      <ImportSection open={step === 'import'} />
      <BodySection open={step === 'import' || step === 'markers'} />
      <MarkerSection open={step === 'markers'} />
      <RigSection open={step === 'skin' || step === 'markers'} />
    </aside>
  )
}

function ImportSection ({ open }: { open: boolean }) {
  const model = useStudio(s => s.model)
  const t = useStudio(s => s.transform)
  const step = useStudio(s => s.step)
  const fileRef = useRef<HTMLInputElement>(null)
  const [show, setShow] = useState<boolean | null>(null)
  const isOpen = show ?? open
  const availableBodies = new Set(TEMPLATES.map(x => x.id as string))
  return (
    <Section title="Import creature" step={1} done={model !== null && step !== 'import'} open={isOpen} onToggle={() => setShow(!isOpen)} testId="section-import">
      <div
        className="dropzone"
        onClick={() => fileRef.current?.click()}
        onDragOver={e => { e.preventDefault(); e.currentTarget.classList.add('over') }}
        onDragLeave={e => e.currentTarget.classList.remove('over')}
        onDrop={e => { e.preventDefault(); e.currentTarget.classList.remove('over'); void importAny([...e.dataTransfer.files]) }}
      >
        <div className="dz-icon">⬆</div>
        <strong>Drop a model here or click to browse</strong>
        <span>GLB (best) · GLTF + textures · FBX · OBJ + MTL</span>
        <span>Several models at once go into the creature queue.</span>
        <input
          ref={fileRef} type="file" multiple accept={ACCEPT} hidden data-testid="file-input"
          onChange={e => { const f = [...(e.target.files ?? [])]; e.target.value = ''; void importAny(f) }}
        />
      </div>
      <div className="samples">
        <span className="label">Or try a CC0 sample:</span>
        <div className="chips">
          {SAMPLES.filter(s => availableBodies.has(s.body)).map(s => (
            <button key={s.file} className="chip" onClick={() => { void replacingCurrent(async () => { setBodyType(s.body as any); await loadSample(s.file); setBodyType(s.body as any) }) }} data-testid={`sample-${s.label.toLowerCase()}`}>{s.label}</button>
          ))}
        </div>
      </div>
      {model !== null && (
        <>
          <div className="model-card">
            <div className="model-title">{model.name}<span className="tag">{model.format.toUpperCase()}</span></div>
            <div className="stats">
              <span>{model.stats.vertices.toLocaleString()} verts</span>
              <span>{model.stats.triangles.toLocaleString()} tris</span>
              <span>{model.stats.meshes} mesh</span>
              <span>{model.stats.materials} mat</span>
              <span>{model.stats.textures} tex</span>
            </div>
          </div>
          <h4>Orientation</h4>
          <Hint>Stand the creature upright on the grid with its face toward the purple arrow (+Z).</Hint>
          <div className="rot-grid">
            {(['X', 'Y', 'Z'] as const).map((ax, i) => (
              <div key={ax} className="rot-row">
                <span className={`axis axis-${ax.toLowerCase()}`}>{ax}</span>
                <Button small onClick={() => rotateBy(i as 0 | 1 | 2, -90)}>−90°</Button>
                <span className="rot-val">{t.rotation[i].toFixed(0)}°</span>
                <Button small onClick={() => rotateBy(i as 0 | 1 | 2, 90)}>+90°</Button>
              </div>
            ))}
          </div>
          <label className="select-row">
            <span>Forward direction</span>
            <select value={t.forwardYaw} onChange={e => updateTransform({ forwardYaw: Number(e.target.value) })} data-testid="forward-select">
              {FORWARD_OPTIONS.map(o => <option key={o.yaw} value={o.yaw}>{o.label}</option>)}
            </select>
          </label>
          <Slider label="Fine yaw" min={-180} max={180} step={1} value={t.forwardYaw} onChange={v => updateTransform({ forwardYaw: v })} format={v => `${v.toFixed(0)}°`} />
          <div className="row">
            <NumberField label="Scale" value={t.scale} step={0.1} onChange={v => { if (v > 0) updateTransform({ scale: v }) }} suffix="×" />
            <Button small onClick={() => fitSize(1.5)} title="Scale so the largest dimension is 1.5 units (≈ meters in Godot)">Fit size</Button>
          </div>
          <div className="row">
            <Button small onClick={() => updateTransform({})} title="Center on the grid and put the feet on the ground">Center</Button>
            <Button small variant="ghost" onClick={resetTransform}>Reset</Button>
          </div>
          {step === 'import' && <Button variant="primary" wide onClick={() => setStep('markers')} testId="next-markers">Next: place markers →</Button>}
        </>
      )}
    </Section>
  )
}

function BodySection ({ open }: { open: boolean }) {
  const bodyType = useStudio(s => s.bodyType)
  const model = useStudio(s => s.model)
  const [show, setShow] = useState<boolean | null>(null)
  const isOpen = show ?? open
  return (
    <Section title="Body type" open={isOpen} onToggle={() => setShow(!isOpen)} testId="section-body">
      <div className="body-grid">
        {TEMPLATES.map(t => (
          <button
            key={t.id}
            className={`body-card ${t.id === bodyType ? 'selected' : ''}`}
            onClick={() => setBodyType(t.id)}
            disabled={model === null}
            title={t.description}
            data-testid={`body-${t.id}`}
          >
            <span className="body-icon">{t.icon}</span>
            <span>{t.name}</span>
          </button>
        ))}
      </div>
      <Hint>{getTemplate(bodyType).description}</Hint>
    </Section>
  )
}

function MarkerSection ({ open }: { open: boolean }) {
  const bodyType = useStudio(s => s.bodyType)
  const markers = useStudio(s => s.markers)
  const confirmed = useStudio(s => s.confirmed)
  const selected = useStudio(s => s.selectedMarker)
  const symmetry = useStudio(s => s.symmetry)
  const snap = useStudio(s => s.snapToMesh)
  const model = useStudio(s => s.model)
  const step = useStudio(s => s.step)
  const [show, setShow] = useState<boolean | null>(null)
  const isOpen = show ?? open
  const tpl = getTemplate(bodyType)
  const groups = [...new Set(tpl.markers.map(m => m.group))]
  const done = tpl.markers.filter(m => confirmed[m.id] === true).length
  const sel = tpl.markers.find(m => m.id === selected)
  return (
    <Section
      title="Joint markers" step={2} open={isOpen} onToggle={() => setShow(!isOpen)} disabled={model === null} testId="section-markers"
      right={<span className="count-pill">{done}/{tpl.markers.length}</span>}
    >
      <Hint>Drag each colored marker onto its body part. Markers snap into the middle of the body. Markers start at a suggested position — check each one.</Hint>
      <div className="row wrap">
        <Toggle label="Symmetry" checked={symmetry} onChange={v => useStudio.setState({ symmetry: v })} title="Left/right markers mirror each other" testId="toggle-symmetry" />
        <Toggle label="Snap inside body" checked={snap} onChange={v => useStudio.setState({ snapToMesh: v })} title="While dragging, place markers in the middle of the body part under the cursor" />
      </div>
      <div className="row wrap">
        <Button small onClick={() => resetMarkers(true)} testId="reset-markers">Reset skeleton</Button>
        <Button small onClick={mirrorLeftToRight} title="Copy left-side markers to the right side">Mirror L → R</Button>
        {step !== 'markers' && <Button small variant="ghost" onClick={() => setStep('markers')}>Edit markers</Button>}
      </div>
      <LayoutControls />
      <div className="checklist" data-testid="marker-checklist">
        {groups.map(g => (
          <div key={g} className="check-group">
            <div className="check-group-title">{g}</div>
            {tpl.markers.filter(m => m.group === g).map(m => (
              <div
                key={m.id}
                className={`check-item ${selected === m.id ? 'selected' : ''} ${confirmed[m.id] === true ? 'ok' : ''}`}
                onClick={() => { useStudio.setState({ selectedMarker: m.id }); if (step !== 'markers') setStep('markers') }}
                data-testid={`marker-${m.id}`}
              >
                <span className="dot" style={{ background: m.color }} />
                <span className="check-label">{m.label}</span>
                <button
                  className="check-box"
                  title={confirmed[m.id] === true ? 'Placed' : 'Mark as checked'}
                  onClick={e => { e.stopPropagation(); confirmMarker(m.id, confirmed[m.id] !== true) }}
                >{confirmed[m.id] === true ? '✓' : ''}
                </button>
              </div>
            ))}
          </div>
        ))}
      </div>
      {sel !== undefined && markers[sel.id] !== undefined && (
        <div className="marker-detail">
          <div className="marker-detail-title"><span className="dot" style={{ background: sel.color }} />{sel.label}</div>
          <Hint>{sel.hint}</Hint>
          <div className="xyz">
            {(['x', 'y', 'z'] as const).map((ax, i) => (
              <NumberField
                key={ax} label={ax.toUpperCase()} value={markers[sel.id][i]} step={0.01}
                onChange={v => { const p = [...markers[sel.id]] as Vec3; p[i] = v; setMarkerPosition(sel.id, p) }}
              />
            ))}
          </div>
        </div>
      )}
    </Section>
  )
}

function RigSection ({ open }: { open: boolean }) {
  const rig = useStudio(s => s.rig)
  const model = useStudio(s => s.model)
  const view = useStudio(s => s.view)
  const paint = useStudio(s => s.paint)
  const selectedBone = useStudio(s => s.selectedBone)
  const step = useStudio(s => s.step)
  const [show, setShow] = useState<boolean | null>(null)
  const isOpen = show ?? open
  const generating = rig.status === 'generating'
  const ready = rig.status === 'ready' || rig.status === 'stale'
  const bones = session.rig?.bones ?? []
  return (
    <Section title="Rig & skin" step={3} done={rig.status === 'ready'} open={isOpen} onToggle={() => setShow(!isOpen)} disabled={model === null} testId="section-rig">
      <Hint>Builds the skeleton from your markers and computes how strongly each bone moves each vertex (automatic “bone heat” weights).</Hint>
      <Button variant="primary" wide disabled={model === null || generating} onClick={() => { void generateRig() }} testId="generate-rig">
        {generating ? 'Generating…' : ready ? '↻ Regenerate rig' : '⚙ Generate rig'}
      </Button>
      {generating && <ProgressBar value={rig.progress} label={rig.label} />}
      {rig.status === 'stale' && <div className="notice warn">Markers changed since the rig was generated. Regenerate to apply them.</div>}
      {ready && rig.stats !== undefined && (
        <div className="stats">
          <span>{rig.stats.bones} bones</span>
          <span>{rig.stats.vertices.toLocaleString()} verts</span>
          <span>{(rig.stats.ms / 1000).toFixed(2)} s</span>
        </div>
      )}
      {ready && (
        <>
          <h4>Check the weights</h4>
          <div className="row wrap">
            <Toggle label="Show weights" checked={view.weights} onChange={v => { useStudio.setState({ view: { ...view, weights: v } }); if (v && step !== 'skin') setStep('skin') }} testId="toggle-weights" />
          </div>
          {view.weights && (
            <>
              <label className="select-row">
                <span>Bone</span>
                <select value={selectedBone ?? -1} onChange={e => selectBone(Number(e.target.value) < 0 ? null : Number(e.target.value))} data-testid="bone-select">
                  <option value={-1}>All bones (colors)</option>
                  {bones.map((b, i) => b.deform ? <option key={b.name} value={i}>{b.name}</option> : null)}
                </select>
              </label>
              <Hint>Click a bone in the viewport to select it. Red = fully controlled by the bone, blue = not affected.</Hint>
              <h4>Fix weights (brush)</h4>
              <Toggle label="Paint mode" checked={paint.active} onChange={v => { useStudio.setState({ paint: { ...paint, active: v } }); if (v) setStep('skin') }} testId="toggle-paint" />
              {paint.active && (
                <>
                  <div className="segmented">
                    {(['add', 'remove', 'smooth'] as const).map(m => (
                      <button key={m} className={paint.mode === m ? 'active' : ''} onClick={() => useStudio.setState({ paint: { ...paint, mode: m } })}>{m === 'add' ? 'Add' : m === 'remove' ? 'Remove' : 'Smooth'}</button>
                    ))}
                  </div>
                  <Slider label="Radius" min={0.01} max={0.3} step={0.005} value={paint.radius} onChange={v => useStudio.setState({ paint: { ...paint, radius: v } })} format={v => `${(v * 100).toFixed(0)}%`} />
                  <Slider label="Strength" min={0.05} max={1} step={0.05} value={paint.strength} onChange={v => useStudio.setState({ paint: { ...paint, strength: v } })} />
                  <Hint>Paint on the mesh to add or remove the selected bone’s influence. Ctrl+Z undoes a stroke.</Hint>
                </>
              )}
            </>
          )}
          {step === 'skin' && <Button variant="accent" wide onClick={() => setStep('animate')} testId="next-animate">Next: animate →</Button>}
        </>
      )}
    </Section>
  )
}

/** Save the marker placement and reuse it on other models of the same body type. */
function LayoutControls () {
  const bodyType = useStudio(s => s.bodyType)
  const [version, setVersion] = useState(0)
  const [name, setName] = useState('')
  const [chosen, setChosen] = useState('')
  const layouts = listLayouts().filter(l => l.bodyType === bodyType)
  void version
  return (
    <details className="layout-box">
      <summary>Marker layouts</summary>
      <Hint>Save these markers and reuse them on other {getTemplate(bodyType).name.toLowerCase()} models. They are scaled to each model's size.</Hint>
      <div className="row">
        <input className="text-input" placeholder="Layout name" value={name} onChange={e => setName(e.target.value)} data-testid="layout-name" />
        <Button small disabled={name.trim() === ''} onClick={() => { saveLayout(name.trim()); setChosen(name.trim()); setName(''); setVersion(v => v + 1) }} testId="layout-save">Save</Button>
      </div>
      {layouts.length > 0 && (
        <div className="row">
          <select className="grow" value={chosen} onChange={e => setChosen(e.target.value)} data-testid="layout-select">
            <option value="">Choose a layout…</option>
            {layouts.map(l => <option key={l.name} value={l.name}>{l.name}</option>)}
          </select>
          <Button small disabled={chosen === ''} onClick={() => applyLayoutByName(chosen)} testId="layout-apply">Apply</Button>
          <Button small variant="danger" disabled={chosen === ''} onClick={() => { deleteLayout(chosen, bodyType); setChosen(''); setVersion(v => v + 1) }}>✕</Button>
        </div>
      )}
    </details>
  )
}
