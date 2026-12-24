import { dismissToast, showInFolder, useApp, desktop } from '../state/app'

export function Toasts () {
  const toasts = useApp(s => s.toasts)
  return (
    <div className="toasts">
      {toasts.map(t => (
        <div key={t.id} className={`toast ${t.kind}`} onClick={() => dismissToast(t.id)} data-testid={`toast-${t.kind}`}>
          <strong>{t.text}</strong>
          {t.detail !== undefined && <span>{t.detail}</span>}
          {t.path !== undefined && desktop !== null && (
            <button className="link" onClick={e => { e.stopPropagation(); showInFolder(t.path!) }}>Show in folder</button>
          )}
        </div>
      ))}
    </div>
  )
}
