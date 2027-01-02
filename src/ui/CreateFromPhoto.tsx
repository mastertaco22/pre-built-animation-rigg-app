import { useEffect, useRef, useState, type ReactElement } from 'react'
import {
  acceptLicense, cancel, choosePhoto, describePhotoUse, describePose, setKeepPhotoPose, setSides, shownSize, DETAIL_PRESETS, chooseView, downloadModels, downloadViewModel, removeView, VIEWS, type ViewName, engine, errorAdvice, formatSeconds, finishedModel, generate, replaceFinished,
  installEngine, progressText, refreshStatus, rigResult, saveResult, setKeepBackground, setMode, setOptions, setPrep, useCreate
} from '../state/create'
import { viewFiles } from '../state/view'
import { openEditor, useEdit } from '../state/edit'
import type { ImportSource } from '../core/import/ModelImporter'
import type { Sides } from '../core/pose/symmetricModel'
import { ModelCanvas } from './ModelCanvas'
import { TouchUp } from './TouchUp'

const LICENSE_URL = 'https://github.com/Tencent-Hunyuan/Hunyuan3D-2/blob/main/LICENSE'

/** "Create from photo": one photo in, a textured low-poly model out (Tencent Hunyuan3D 2.0, run locally). */
export function CreateFromPhoto () {
  return (
    <div className="create" data-testid="create-mode">
      {engine === null ? <BrowserOnly /> : <CreateDesktop />}
    </div>
  )
}

function BrowserOnly () {
  return (
    <div className="create-card narrow">
      <h2>Create from photo</h2>
      <p>This mode runs Tencent's Hunyuan3D 2.0 on your own graphics card, so it is only in the Windows desktop app.</p>
      <p className="hint">Download it from the release page, then open Create from photo there.</p>
    </div>
  )
}

function CreateDesktop () {
  const status = useCreate(s => s.status)
  const busy = useCreate(s => s.busy)
  const licenseAccepted = useCreate(s => s.licenseAccepted)
  useEffect(() => { if (status === null && busy === null) void refreshStatus() }, [status, busy])

  if (status === null) return <div className="create-card narrow"><Progress /><ErrorBox /></div>
  if (!licenseAccepted || !status.installed || !status.modelsPresent) return <Setup />
  return <Workbench />
}

// ---------------------------------------------------------------------------------------- setup
function Setup () {
  const status = useCreate(s => s.status)!
  const busy = useCreate(s => s.busy)
  const licenseAccepted = useCreate(s => s.licenseAccepted)
  const [agree, setAgree] = useState(false)
  const needGB = (status.installed ? 0 : status.sizesGB.packages) + status.sizesGB.models
  const lowDisk = status.freeGB !== null && status.freeGB < needGB + 2
  const step = !licenseAccepted ? 0 : !status.installed ? 1 : 2

  return (
    <div className="create-card narrow" data-testid="create-setup">
      <h2>Create from photo — setup</h2>
      <p>
        Turns one photo into a textured low-poly 3D model on your own PC, with <strong>Tencent Hunyuan3D 2.0</strong>
        {' '}(shape: 2mini-Turbo, texture: Paint-Turbo). Nothing is uploaded. Setup downloads about {needGB} GB once.
      </p>

      <div className={`gpu-line ${status.gpu.ok ? 'ok' : 'bad'}`} data-testid="gpu-line">
        <span>{status.gpu.ok ? 'Graphics card' : 'Not supported'}</span>
        <strong>{status.gpu.reason}</strong>
      </div>
      {!status.nativeAvailable && <p className="warn">This copy of the app has no prebuilt engine parts. Use the Windows installer from the release page.</p>}
      {status.gpu.lowMemory === true && status.ramGB < 15 && <p className="warn">This PC has {Math.round(status.ramGB)} GB of system memory. Low-memory mode keeps the texture models there, so 16 GB or more is needed (24 GB is comfortable). Texturing may fail; untextured shapes still work.</p>}
      {lowDisk && <p className="warn">Only {status.freeGB} GB free where the engine goes ({status.engineDir}); it needs about {needGB} GB.</p>}

      <ol className="setup-steps">
        <li className={step > 0 ? 'done' : step === 0 ? 'now' : ''}>
          <strong>License</strong>
          {step === 0
            ? (
              <div className="setup-body">
                <p className="hint">
                  Hunyuan3D 2.0 is made by Tencent and licensed under the{' '}
                  <a href={LICENSE_URL} target="_blank" rel="noreferrer">Tencent Hunyuan 3D 2.0 Community License</a>.
                  It does <strong>not</strong> apply in the European Union, the United Kingdom or South Korea, and products with
                  over 1 million monthly users need a separate license from Tencent. You are responsible for following it.
                </p>
                <label className="check">
                  <input type="checkbox" checked={agree} onChange={e => setAgree(e.target.checked)} data-testid="license-check" />
                  I have read the license and I am allowed to use it
                </label>
                <button className="btn primary" disabled={!agree} onClick={acceptLicense} data-testid="license-accept">Continue</button>
              </div>
              )
            : <span className="hint"> accepted</span>}
        </li>
        <li className={step > 1 ? 'done' : step === 1 ? 'now' : ''}>
          <strong>Install the engine</strong> <span className="hint">Python, PyTorch with CUDA, Hunyuan3D code (~{status.sizesGB.packages} GB)</span>
          {step === 1 && (
            <div className="setup-body">
              <button className="btn primary" disabled={busy !== null || !status.gpu.ok || !status.nativeAvailable} onClick={() => { void installEngine() }} data-testid="install-engine">
                {busy === 'install' ? 'Installing…' : 'Install'}
              </button>
            </div>
          )}
        </li>
        <li className={step === 2 ? 'now' : ''}>
          <strong>Download the models</strong> <span className="hint">from Hugging Face (~{status.sizesGB.models} GB)</span>
          {step === 2 && (
            <div className="setup-body">
              <button className="btn primary" disabled={busy !== null} onClick={() => { void downloadModels() }} data-testid="download-models">
                {busy === 'models' ? 'Downloading…' : 'Download'}
              </button>
            </div>
          )}
        </li>
      </ol>
      <Progress />
      <ErrorBox />
      <p className="hint">Installed to {status.engineDir}. <a href="#" onClick={e => { e.preventDefault(); void engine?.openFolder() }}>Open folder</a></p>
    </div>
  )
}

// ------------------------------------------------------------------------------------ workbench
function Workbench () {
  const s = useCreate()
  const input = useRef<HTMLInputElement>(null)
  const working = s.busy !== null
  const [touchUp, setTouchUp] = useState(false)
  const extra = Object.keys(s.views).length
  // Side and back pictures need their own shape model.
  const missing = extra > 0 && s.status?.viewsPresent !== true

  return (
    <div className="create-work" data-testid="create-work">
      <div className="create-card">
        <h2>1. Photo</h2>
        <div
          className={`photo-drop ${s.photoUrl !== null ? 'has' : ''}`}
          onClick={() => { if (!working) input.current?.click() }}
          onDragOver={e => { e.preventDefault(); e.stopPropagation() }}
          onDrop={e => {
            e.preventDefault(); e.stopPropagation()
            const f = e.dataTransfer.files[0]
            if (f !== undefined && !working) void choosePhoto(f)
          }}
          data-testid="photo-drop"
        >
          {s.photoUrl === null
            ? <span>Drop a photo here or click to choose<br /><em>One subject, whole body in view, plain background works best</em></span>
            : (
              <div className="photo-pair">
                <figure><img src={s.photoUrl} alt="Photo" /><figcaption>Photo</figcaption></figure>
                <figure className="checker">
                  {s.cutoutUrl !== null ? <img src={s.cutoutUrl} alt="Cut-out" data-testid="cutout-img" /> : <div className="ph">{s.busy === 'cutout' ? 'Preparing the picture…' : ''}</div>}
                  <figcaption>What the model sees</figcaption>
                </figure>
              </div>
              )}
        </div>
        <input
          ref={input} type="file" hidden accept=".png,.jpg,.jpeg,.webp,.bmp" data-testid="photo-input"
          onChange={e => { const f = e.target.files?.[0]; e.target.value = ''; if (f !== undefined) void choosePhoto(f) }}
        />
        {s.cutoutUrl !== null && (
          <div className="prep" data-testid="prep">
            {s.prepNotes.length > 0 && (
              <ul className="prep-notes" data-testid="prep-notes">
                {s.prepNotes.map((n, i) => <li key={i} className={n.level}>{n.text}</li>)}
              </ul>
            )}
            {s.touchedUp && <p className="hint">Touched up by hand.</p>}
            <button className="btn" disabled={working || s.sourceUrl === null} onClick={() => setTouchUp(true)} data-testid="touchup-open">
              Touch up…
            </button>
            <p className="hint">
              Too many legs, a second flame or anything else that should not be on the model: erase it with Touch up,
              then Fill where it crossed the body. The app does not judge anatomy or perspective by itself.
            </p>
          </div>
        )}
        {s.cutoutUrl !== null && <Views working={working} missing={missing} />}
        <label className="check">
          <input type="checkbox" checked={s.upscale} disabled={working} onChange={e => { void setPrep({ upscale: e.target.checked }) }} data-testid="prep-upscale" />
          Sharpen small pictures (4× bigger with Real-ESRGAN)
        </label>
        <label className="check">
          <input type="checkbox" checked={s.tidy} disabled={working} onChange={e => { void setPrep({ tidy: e.target.checked }) }} data-testid="prep-tidy" />
          Remove stray objects
        </label>
        <label className="check">
          <input type="checkbox" checked={s.keepBackground} disabled={working} onChange={e => { void setKeepBackground(e.target.checked) }} />
          My pictures already have a transparent background
        </label>
        {touchUp && <TouchUp onClose={() => setTouchUp(false)} />}
      </div>

      <div className="create-card">
        <h2>2. Options</h2>
        <label className="field">
          <span>Detail</span>
          <select className="select" value={s.faces} disabled={working} onChange={e => setOptions({ faces: Number(e.target.value) })} data-testid="detail-select">
            {DETAIL_PRESETS.map(p => <option key={p.faces} value={p.faces}>{p.label}</option>)}
          </select>
        </label>
        <label className="check">
          <input type="checkbox" checked={s.textured} disabled={working} onChange={e => setOptions({ textured: e.target.checked })} />
          Paint texture
        </label>
        <label className="check" title="Bakes your photo itself into the texture and matches the painted colours to it. Turn off to get Hunyuan3D's own texture.">
          <input type="checkbox" checked={s.photoMatch} disabled={working || !s.textured} onChange={e => setOptions({ photoMatch: e.target.checked })} data-testid="photo-match" />
          Match texture to photo
        </label>
        <label className="check" title="The side your photo shows best is cloned onto the other: the same shape, eyes and markings on both. You can switch sides in the result. Turn off if your creature's two sides should differ.">
          <input type="checkbox" checked={s.mirrorHidden} disabled={working} onChange={e => setOptions({ mirrorHidden: e.target.checked })} data-testid="mirror-hidden" />
          Both sides the same (clone the best side)
        </label>
        <label className="check" title="Evens out blotches and the photo's shading into clean colour regions, keeps edges sharp, and makes colours a little more vivid.">
          <input type="checkbox" checked={s.cleanColors} disabled={working || !s.textured} onChange={e => setOptions({ cleanColors: e.target.checked })} data-testid="clean-colors" />
          Clean colours (game-art look)
        </label>
        <label className="field">
          <span>Texture size</span>
          <select className="select" value={s.texture} disabled={working || !s.textured} onChange={e => setOptions({ texture: Number(e.target.value) as 1024 | 2048 })}>
            <option value={2048}>2048 × 2048 (sharper)</option>
            <option value={1024}>1024 × 1024 (faster, less memory)</option>
          </select>
        </label>
        <label className="field">
          <span>Variation <em>(another number gives another try)</em></span>
          <input className="input" type="number" min={0} max={999999} value={s.seed} disabled={working} onChange={e => setOptions({ seed: Math.max(0, Math.floor(Number(e.target.value) || 0)) })} />
        </label>
        {s.busy === 'generate'
          ? <button className="btn big" onClick={() => { void cancel() }} data-testid="cancel-generate">Cancel</button>
          : <button className="btn primary big" disabled={working || s.cutoutUrl === null || missing} onClick={() => { void generate() }} data-testid="generate">Create model{extra > 0 ? ` from ${extra + 1} pictures` : ''}</button>}
        {missing && <p className="warn">Download the model for side and back pictures first (under your photo), or remove those pictures.</p>}
        <Progress />
        <ErrorBox />
        <p className="hint">
          With {s.status?.gpu.gpu?.name ?? 'your GPU'}: the shape takes under a minute; the texture a few minutes.
          {s.status?.gpu.lowMemory === true ? ' Low-memory mode is on.' : ''}
        </p>
      </div>

      <div className="create-card">
        <h2>3. Result</h2>
        {s.result === null
          ? <p className="hint">The finished model appears here, in a symmetrical pose. Then rig it or save it.</p>
          : <Result />}
      </div>
    </div>
  )
}

/** The optional side and back pictures. */
function Views ({ working, missing }: { working: boolean, missing: boolean }): ReactElement {
  const views = useCreate(s => s.views)
  const preparing = useCreate(s => s.preparing)
  const busy = useCreate(s => s.busy)
  const size = useCreate(s => s.status?.sizesGB.views ?? 5)
  const [touchUp, setTouchUp] = useState<ViewName | null>(null)
  const notes = VIEWS.flatMap(v => (views[v.name]?.notes ?? []).filter(n => n.level === 'warn').map(n => `${v.label}: ${n.text}`))
  return (
    <div className="views" data-testid="views">
      <strong>More views <em>(optional, for a more accurate model)</em></strong>
      <div className="view-slots">
        {VIEWS.map(v => (
          <ViewSlot
            key={v.name} view={v} url={views[v.name]?.cutoutUrl ?? null} busy={preparing === v.name} disabled={working}
            onTouchUp={() => setTouchUp(v.name)}
          />
        ))}
      </div>
      {notes.length > 0 && <ul className="prep-notes">{notes.map((n, i) => <li key={i} className="warn">{n}</li>)}</ul>}
      {missing && (
        <div className="setup-body" data-testid="views-missing">
          <p className="hint">Side and back pictures need one more model from Tencent (Hunyuan3D-2mv, about {size} GB, downloaded once).</p>
          <button className="btn primary" disabled={working} onClick={() => { void downloadViewModel() }} data-testid="download-views">
            {busy === 'models' ? 'Downloading…' : `Download (${size} GB)`}
          </button>
        </div>
      )}
      <p className="hint">
        The same creature in the same pose, from straight behind or straight from the side. A side picture helps
        most: without one, the app has to guess the side. If all views are on one sheet, cut it into separate pictures first.
      </p>
      {touchUp !== null && <TouchUp view={touchUp} onClose={() => setTouchUp(null)} />}
    </div>
  )
}

function ViewSlot ({ view, url, busy, disabled, onTouchUp }: { view: typeof VIEWS[number], url: string | null, busy: boolean, disabled: boolean, onTouchUp: () => void }): ReactElement {
  const input = useRef<HTMLInputElement>(null)
  const choose = (f: File | undefined): void => { if (f !== undefined && !disabled) void chooseView(view.name, f) }
  return (
    <div className="view-slot">
      <button
        className={`photo-drop small ${url !== null ? 'has checker' : ''}`} title={view.hint} disabled={disabled} onClick={() => input.current?.click()}
        onDragOver={e => { e.preventDefault(); e.stopPropagation() }}
        onDrop={e => { e.preventDefault(); e.stopPropagation(); choose(e.dataTransfer.files[0]) }}
        data-testid={`view-${view.name}`}
      >
        {busy ? <em>Preparing…</em> : url !== null ? <img src={url} alt={view.label} data-testid={`view-img-${view.name}`} /> : <span>+</span>}
      </button>
      <span>{view.label}</span>
      {url !== null && (
        <span className="view-actions">
          <button className="link" disabled={disabled} onClick={onTouchUp}>Touch up</button>
          <button className="link" disabled={disabled} onClick={() => removeView(view.name)} data-testid={`view-remove-${view.name}`}>Remove</button>
        </span>
      )}
      <input
        ref={input} type="file" hidden accept=".png,.jpg,.jpeg,.webp,.bmp" data-testid={`view-input-${view.name}`}
        onChange={e => { const f = e.target.files?.[0]; e.target.value = ''; choose(f) }}
      />
    </div>
  )
}

const keys = new WeakMap<Uint8Array, number>()
let nextKey = 1
/** A number for each model's data, so that the preview loads again only for another model. */
function modelKey (glb: Uint8Array): number {
  let k = keys.get(glb)
  if (k === undefined) { k = nextKey++; keys.set(glb, k) }
  return k
}

function Result (): ReactElement {
  const r = useCreate(s => s.result)!
  const generating = useCreate(s => s.busy === 'generate')
  const t = r.stats.times
  const { glb } = finishedModel(r)
  const editing = useEdit(s => s.job !== null)
  const cutoutUrl = useCreate(s => s.cutoutUrl)
  const load = async (): Promise<ImportSource[]> => [{ name: `${r.name}.glb`, data: glb.slice().buffer }]
  const edit = (): void => openEditor({ name: r.name, load, photoUrl: cutoutUrl ?? undefined, done: (g, triangles, vertices) => replaceFinished(r, g, triangles, vertices) })
  const view = (): void => {
    viewFiles([new File([glb as Uint8Array<ArrayBuffer>], `${r.name}.glb`, { type: 'model/gltf-binary' })])
    setMode('view')
  }
  return (
    <div className="result" data-testid="create-result">
      {/* The 3D view is closed while the next model is made: the graphics card needs its memory for that. */}
      {generating
        ? <div className="model-canvas compact off">The preview comes back when the next model is ready.</div>
        : <ModelCanvas compact modelKey={modelKey(glb)} load={load} />}
      <p className="hint">Drag to turn, scroll to zoom. <button className="link" onClick={view} data-testid="view-result">Open in the viewer</button></p>
      <dl className="stats">
        <dt>Triangles</dt><dd>{shownSize(r).triangles.toLocaleString()} <em>(from {r.stats.highTriangles.toLocaleString()})</em></dd>
        <dt>Vertices</dt><dd>{shownSize(r).vertices.toLocaleString()}</dd>
        {r.stats.legsCorrected != null && <><dt>Legs</dt><dd>the back picture repeated the front legs; kept one pair{r.stats.legsCorrected === 'side' ? ', as in the side picture' : '. If it has four legs, add a side picture'}</dd></>}
        <dt>Texture</dt><dd data-testid="photo-use">{r.stats.textured ? describePhotoUse(r.stats.photo) : 'none'}</dd>
        <dt>Time</dt><dd>{formatSeconds(r.stats.seconds)} <em>(shape {t.shape ?? 0} s{t.texture !== undefined ? `, texture ${t.texture} s` : ''})</em></dd>
        <dt>Pose</dt><dd data-testid="create-pose">{describePose(r)}</dd>
        {r.stats.peakMB !== null && <><dt>GPU memory</dt><dd>{(r.stats.peakMB / 1024).toFixed(1)} GB peak</dd></>}
      </dl>
      {r.posed !== null && !r.keepPose && (
        <label className="field" title="Left and right are the creature's own. Pick the side with the better face; the other becomes its mirror image.">
          <span>Both sides {r.edited?.posed === true && <em>(changing this drops your edits)</em>}</span>
          <select className="select" value={r.posed.sides} disabled={generating || editing} onChange={e => { void setSides(e.target.value as Sides) }} data-testid="clone-side">
            {(['left', 'right'] as const).map(side => (
              <option key={side} value={side}>Clone its {side} side{r.posed?.pose.best === side ? ' (seen best in the photo)' : ''}</option>
            ))}
            <option value="made">Keep both as made</option>
          </select>
        </label>
      )}
      {r.posed !== null && (
        <label className="check" title="Rig and save the model exactly as it was generated, in the pose of the photo.">
          <input type="checkbox" checked={r.keepPose} onChange={e => setKeepPhotoPose(e.target.checked)} data-testid="keep-photo-pose" />
          Keep the photo's pose instead
        </label>
      )}
      {r.edited !== undefined && r.posed !== null && (r.keepPose ? r.edited.posed : r.edited.original) === true && (r.keepPose ? r.edited.original : r.edited.posed) !== true && (
        <p className="hint">Your edits are on the other pose; this one is unchanged.</p>
      )}
      <button className="btn big" disabled={generating || editing} onClick={edit} data-testid="edit-result">Edit model (remove a part, fix an eye)…</button>
      <button className="btn primary big" onClick={() => { void rigResult() }} data-testid="rig-result">Open in the rigger</button>
      <button className="btn big" onClick={() => { void saveResult() }} data-testid="save-result">Save model (GLB)…</button>
      <p className="hint">“Open in the rigger” adds it to your characters; with “Rig automatically” on it gets a skeleton straight away.</p>
    </div>
  )
}

// ------------------------------------------------------------------------------------- pieces
function Progress () {
  const busy = useCreate(s => s.busy)
  const p = useCreate(s => s.progress)
  const startedAt = useCreate(s => s.startedAt)
  const [, tick] = useState(0)
  useEffect(() => {
    if (busy === null) return
    const t = setInterval(() => tick(n => n + 1), 1000)
    return () => clearInterval(t)
  }, [busy])
  if (busy === null || busy === 'status') return null
  const pct = p?.downloadedMB !== undefined && p.totalMB != null && p.totalMB > 0 ? Math.min(100, p.downloadedMB / p.totalMB * 100) : null
  const elapsed = startedAt !== null ? formatSeconds((Date.now() - startedAt) / 1000) : ''
  return (
    <div className="progress" data-testid="create-progress">
      <div className={`bar ${pct === null ? 'busy' : ''}`}><div style={{ width: pct === null ? '100%' : `${pct}%` }} /></div>
      <div className="progress-text"><span>{progressText(busy, p)}</span><em>{elapsed}</em></div>
      {(busy === 'install' || busy === 'models') && <button className="btn ghost" onClick={() => { void cancel() }}>Cancel (it resumes next time)</button>}
    </div>
  )
}

function ErrorBox () {
  const error = useCreate(s => s.error)
  if (error === null) return null
  const advice = errorAdvice(error.code)
  return (
    <div className="create-error" data-testid="create-error">
      <strong>{error.text.split('\n')[0]}</strong>
      {error.text.includes('\n') && <pre>{error.text.split('\n').slice(1).join('\n')}</pre>}
      {advice !== null && <p>{advice}</p>}
      <a href="#" onClick={e => { e.preventDefault(); void engine?.openFolder() }}>Open the engine folder (engine.log)</a>
    </div>
  )
}
