import { useState, type ReactNode } from 'react'

export function Section ({ title, step, children, open: openProp, onToggle, done, disabled, right, testId }: {
  title: string
  step?: number
  children: ReactNode
  open?: boolean
  onToggle?: () => void
  done?: boolean
  disabled?: boolean
  right?: ReactNode
  testId?: string
}) {
  const [localOpen, setLocalOpen] = useState(true)
  const open = openProp ?? localOpen
  return (
    <section className={`section ${open ? 'open' : ''} ${disabled === true ? 'disabled' : ''}`} data-testid={testId}>
      <header onClick={() => (onToggle !== undefined ? onToggle() : setLocalOpen(!localOpen))}>
        {step !== undefined && <span className={`step-badge ${done === true ? 'done' : ''}`}>{done === true ? '✓' : step}</span>}
        <h3>{title}</h3>
        <span className="spacer" />
        {right}
        <span className="chevron">{open ? '▾' : '▸'}</span>
      </header>
      {open && <div className="section-body">{children}</div>}
    </section>
  )
}

export function Button ({ children, onClick, variant = 'default', disabled, title, small, testId, wide }: {
  children: ReactNode
  onClick?: () => void
  variant?: 'default' | 'primary' | 'ghost' | 'danger' | 'accent'
  disabled?: boolean
  title?: string
  small?: boolean
  wide?: boolean
  testId?: string
}) {
  return (
    <button
      className={`btn btn-${variant} ${small === true ? 'btn-sm' : ''} ${wide === true ? 'btn-wide' : ''}`}
      onClick={onClick}
      disabled={disabled}
      title={title}
      data-testid={testId}
    >{children}
    </button>
  )
}

export function Slider ({ label, value, min, max, step, onChange, format, testId }: {
  label: string
  value: number
  min: number
  max: number
  step: number
  onChange: (v: number) => void
  format?: (v: number) => string
  testId?: string
}) {
  return (
    <label className="slider">
      <span className="slider-label">{label}</span>
      <input type="range" min={min} max={max} step={step} value={value} onChange={e => onChange(Number(e.target.value))} data-testid={testId} />
      <span className="slider-value">{format !== undefined ? format(value) : value.toFixed(2)}</span>
    </label>
  )
}

export function Toggle ({ label, checked, onChange, title, testId }: { label: string, checked: boolean, onChange: (v: boolean) => void, title?: string, testId?: string }) {
  return (
    <label className="toggle" title={title} data-testid={testId}>
      <input type="checkbox" checked={checked} onChange={e => onChange(e.target.checked)} />
      <span className="toggle-track"><span className="toggle-thumb" /></span>
      <span>{label}</span>
    </label>
  )
}

export function NumberField ({ label, value, onChange, step = 1, suffix }: { label: string, value: number, onChange: (v: number) => void, step?: number, suffix?: string }) {
  return (
    <label className="numfield">
      <span>{label}</span>
      <input
        type="number" value={Number(value.toFixed(3))} step={step}
        onChange={e => { const v = Number(e.target.value); if (Number.isFinite(v)) onChange(v) }}
      />
      {suffix !== undefined && <em>{suffix}</em>}
    </label>
  )
}

export function Hint ({ children }: { children: ReactNode }) {
  return <p className="hint">{children}</p>
}

export function ProgressBar ({ value, label }: { value: number, label?: string }) {
  return (
    <div className="progress">
      <div className="progress-fill" style={{ width: `${Math.round(value * 100)}%` }} />
      {label !== undefined && <span>{label}</span>}
    </div>
  )
}
