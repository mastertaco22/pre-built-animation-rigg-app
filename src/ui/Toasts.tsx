import { useStudio, dismissToast } from '../state/store'

export function Toasts () {
  const toasts = useStudio(s => s.toasts)
  return (
    <div className="toasts" aria-live="polite">
      {toasts.map(t => (
        <div key={t.id} className={`toast toast-${t.kind}`} onClick={() => dismissToast(t.id)} role="status">
          <strong>{t.text}</strong>
          {t.detail !== undefined && <span>{t.detail}</span>}
        </div>
      ))}
    </div>
  )
}
