import { useRef, useState } from 'react'
import { openEditor } from '../state/edit'
import { closeView, replaceView, rigView, saveView, showView, sourcesOf, useView, viewFiles } from '../state/view'
import { ModelCanvas, type CanvasLoad } from './ModelCanvas'

const num = (x: number): string => (x >= 100 ? x.toFixed(0) : x >= 1 ? x.toFixed(2) : x.toPrecision(2))
const fileSize = (b: number): string => (b >= 1024 * 1024 ? `${(b / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(b / 1024))} KB`)

/** "View models": open files to look at them, or change a copy in the editor. */
export function ModelViewer () {
  const items = useView(s => s.items)
  const item = useView(s => s.items.find(i => i.id === s.activeId))
  const input = useRef<HTMLInputElement>(null)
  const [loaded, setLoaded] = useState<CanvasLoad | null>(null)
  const open = (): void => input.current?.click()
  const f = loaded?.facts

  return (
    <div className="workspace" data-testid="view-mode">
      <input
        ref={input} type="file" multiple hidden data-testid="view-input"
        accept=".glb,.gltf,.fbx,.obj,.bin,.mtl,.png,.jpg,.jpeg,.webp,.tga,.bmp"
        onChange={e => { const files = Array.from(e.target.files ?? []); e.target.value = ''; if (files.length > 0) viewFiles(files) }}
      />
      <aside className="list-panel">
        <div className="panel-title">Models <span className="count">{items.length}</span></div>
        <div className="char-list">
          {items.length === 0 && <p className="empty-note">Opened models are listed here. Click one to look at it.</p>}
          {items.map(i => (
            <div key={i.id} className={`char ${i === item ? 'active' : ''}`} onClick={() => showView(i.id)} data-testid="view-item">
              <div className="char-body">
                <div className="char-name" title={i.name}>{i.name}</div>
                <div className="char-status">{i.format} · {fileSize(i.bytes)}{i.edited?.saved === false ? ' · not saved' : ''}</div>
              </div>
              <button className="x" title="Close" onClick={e => { e.stopPropagation(); closeView(i.id) }}>×</button>
            </div>
          ))}
        </div>
        <div className="list-actions">
          <button className="btn primary" onClick={open}>Open models…</button>
          <button
            className="btn" disabled={item === undefined || loaded === null} data-testid="view-edit"
            onClick={() => { if (item !== undefined) openEditor({ name: item.name, load: async () => await sourcesOf(item.files), done: glb => replaceView(item.id, glb) }) }}
          >Edit model…
          </button>
          {item?.edited !== undefined && <button className="btn" onClick={() => { void saveView(item) }} data-testid="view-save">Save as GLB…</button>}
          <button className="btn" disabled={item === undefined || loaded === null} onClick={() => { if (item !== undefined) void rigView(item) }} data-testid="view-rig">Rig this model</button>
        </div>
      </aside>
      <main className="viewport-wrap">
        {item === undefined
          ? (
            <div className="dropzone">
              <div className="dropzone-card">
                <div className="dropzone-icon">⤓</div>
                <h2>Drop a model here to look at it</h2>
                <p>GLB, glTF, FBX or OBJ, with or without a skeleton. The file on your disk is never changed.</p>
                <button className="btn primary big" onClick={open}>Open models…</button>
              </div>
            </div>
            )
          : <ModelCanvas modelKey={item.id} load={async () => await sourcesOf(item.files)} onLoad={setLoaded} />}
        {item !== undefined && f !== undefined && (
          <dl className="facts stats" data-testid="view-facts">
            <dt>Triangles</dt><dd>{f.triangles.toLocaleString()}</dd>
            <dt>Vertices</dt><dd>{f.vertices.toLocaleString()}</dd>
            <dt>Textures</dt><dd>{f.textures === 0 ? 'none' : `${f.textures}${f.textureSize !== null ? ` (${f.textureSize})` : ''}`}</dd>
            <dt>Skeleton</dt><dd>{f.bones === 0 ? 'none' : `${f.bones} bones`}</dd>
            {f.animations > 0 && <><dt>Animations</dt><dd>{f.animations} <em>(not played)</em></dd></>}
            <dt>Size</dt><dd>{f.size.map(num).join(' × ')} <em>(file units)</em></dd>
            {loaded!.warnings.map(w => <dd key={w} className="warn wide">{w}</dd>)}
          </dl>
        )}
      </main>
    </div>
  )
}
