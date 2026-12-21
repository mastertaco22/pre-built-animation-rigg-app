import { useStudio, type Step } from '../state/store'
import { setStep, undo, redo } from '../state/controller'
import { ProjectMenu } from './ProjectMenu'

const STEPS: Array<{ id: Step, label: string }> = [
  { id: 'import', label: 'Import' },
  { id: 'markers', label: 'Place markers' },
  { id: 'skin', label: 'Rig & skin' },
  { id: 'animate', label: 'Animate & export' }
]

export function TopBar () {
  const step = useStudio(s => s.step)
  const model = useStudio(s => s.model)
  const rig = useStudio(s => s.rig.status)
  const canUndo = useStudio(s => s.canUndo)
  const canRedo = useStudio(s => s.canRedo)
  const projectName = useStudio(s => s.projectName)
  const busy = useStudio(s => s.busy)
  const stepIndex = STEPS.findIndex(s => s.id === step)

  const reachable = (id: Step): boolean => {
    if (id === 'import') return true
    if (model === null) return false
    if (id === 'animate') return rig === 'ready' || rig === 'stale'
    return true
  }

  return (
    <header className="topbar">
      <div className="brand">
        <img src="/favicon.svg" alt="" />
        <div>
          <strong>Creature Animation Studio</strong>
          <span>Rig · Animate · Export to Godot 4</span>
        </div>
      </div>
      <nav className="stepper" aria-label="Workflow steps">
        {STEPS.map((s, i) => (
          <button
            key={s.id}
            className={`stepper-item ${s.id === step ? 'active' : ''} ${i < stepIndex ? 'past' : ''}`}
            disabled={!reachable(s.id)}
            onClick={() => setStep(s.id)}
            data-testid={`step-${s.id}`}
          >
            <span className="num">{i + 1}</span>{s.label}
          </button>
        ))}
      </nav>
      <div className="topbar-right">
        {busy !== null && <span className="busy-pill"><span className="spinner" />{busy}</span>}
        <button className="icon-btn" disabled={!canUndo} onClick={undo} title="Undo (Ctrl+Z)" data-testid="undo">↶</button>
        <button className="icon-btn" disabled={!canRedo} onClick={redo} title="Redo (Ctrl+Y)" data-testid="redo">↷</button>
        <span className="project-name" title="Current creature">{model !== null ? projectName : 'No creature loaded'}</span>
        <ProjectMenu />
      </div>
    </header>
  )
}
