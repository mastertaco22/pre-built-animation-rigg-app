import { useRef, type ReactElement } from 'react'
import { importFiles, toast, useApp } from '../state/app'
import { setMode, useCreate } from '../state/create'

export const SAMPLES = ['human', 'kaiju', 'fox', 'horse', 'dragon', 'bird', 'snake', 'shark', 'spider', 'beetle', 'slime']

export async function openSample (name: string): Promise<void> {
  try {
    const res = await fetch(`./samples/${name}.glb`)
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    await importFiles([new File([await res.arrayBuffer()], `${name}.glb`)])
  } catch (e) {
    toast('error', `Could not load the ${name} sample`, e instanceof Error ? e.message : String(e))
  }
}

/** Hidden multi-file input plus a function that opens it. */
export function useOpenFiles (testId: string): { input: ReactElement, open: () => void } {
  const ref = useRef<HTMLInputElement>(null)
  const input = (
    <input
      ref={ref} type="file" multiple hidden data-testid={testId}
      accept=".glb,.gltf,.fbx,.obj,.bin,.mtl,.png,.jpg,.jpeg,.webp,.tga,.bmp"
      onChange={e => { const files = Array.from(e.target.files ?? []); e.target.value = ''; if (files.length > 0) void importFiles(files) }}
    />
  )
  return { input, open: () => ref.current?.click() }
}

export function Header () {
  const autoRig = useApp(s => s.autoRig)
  const mode = useCreate(s => s.mode)
  const { input, open } = useOpenFiles('file-input')
  return (
    <header className="header">
      <div className="brand">
        <img src="./favicon.svg" alt="" />
        <div>
          <strong>Creature Auto Rigger</strong>
          <span>Drop in a character, get it rigged</span>
        </div>
      </div>
      <nav className="mode-tabs">
        <button className={mode === 'rig' ? 'on' : ''} onClick={() => setMode('rig')} data-testid="mode-rig">Rig models</button>
        <button className={mode === 'create' ? 'on' : ''} onClick={() => setMode('create')} data-testid="mode-create">Create from photo</button>
        <button className={mode === 'view' ? 'on' : ''} onClick={() => setMode('view')} data-testid="mode-view">View models</button>
      </nav>
      <div className="header-actions" style={mode !== 'rig' ? { visibility: 'hidden' } : undefined}>
        <label className="check" title="Detect and rig every model as soon as it is opened">
          <input type="checkbox" checked={autoRig} onChange={e => useApp.setState({ autoRig: e.target.checked })} />
          Rig automatically
        </label>
        <select
          className="select" value="" data-testid="sample-select"
          onChange={e => { if (e.target.value !== '') void openSample(e.target.value) }}
        >
          <option value="">Try a sample…</option>
          {SAMPLES.map(s => <option key={s} value={s}>{s}</option>)}
        </select>
        <button className="btn primary" onClick={open} data-testid="open-button">Open models…</button>
        {input}
      </div>
    </header>
  )
}
