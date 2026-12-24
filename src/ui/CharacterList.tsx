import { getTemplate } from '../core/rig/templates'
import { removeItem, rigAll, saveAll, selectItem, useApp, desktop, type Item } from '../state/app'

function statusText (it: Item): string {
  switch (it.status) {
    case 'loading': return 'Opening…'
    case 'detecting': return 'Detecting…'
    case 'rigging': return `${it.label !== '' ? it.label : 'Rigging…'} ${Math.round(it.progress * 100)}%`
    case 'rigged': return it.saved !== null ? 'Rigged · saved' : 'Rigged'
    case 'needs-rig': return 'Ready to rig'
    case 'error': return 'Problem'
  }
}

export function CharacterList () {
  const items = useApp(s => s.items)
  const activeId = useApp(s => s.activeId)
  const saving = useApp(s => s.saving)
  const pending = items.filter(i => i.status === 'needs-rig' || i.status === 'error').length
  const rigged = items.filter(i => i.status === 'rigged').length
  return (
    <aside className="list-panel">
      <div className="panel-title">Characters <span className="count">{items.length}</span></div>
      <div className="char-list" data-testid="char-list">
        {items.length === 0 && <div className="empty-note">Opened models appear here. You can open several at once.</div>}
        {items.map(it => (
          <div
            key={it.id} className={`char ${it.id === activeId ? 'active' : ''} ${it.status}`}
            onClick={() => selectItem(it.id)} data-testid="char-item" data-status={it.status}
          >
            <span className="char-icon">{it.status === 'loading' ? '⏳' : getTemplate(it.bodyType).icon}</span>
            <div className="char-body">
              <div className="char-name" title={it.name}>{it.name}</div>
              <div className="char-status">{statusText(it)}</div>
              {(it.status === 'rigging' || it.status === 'detecting' || it.status === 'loading') && (
                <div className="bar"><div style={{ width: `${Math.max(4, it.progress * 100)}%` }} /></div>
              )}
            </div>
            <button className="x" title="Remove" onClick={e => { e.stopPropagation(); removeItem(it.id) }}>×</button>
          </div>
        ))}
      </div>
      <div className="list-actions">
        {pending > 0 && <button className="btn" onClick={() => { void rigAll() }}>Rig all ({pending})</button>}
        <button className="btn" disabled={rigged === 0 || saving} onClick={() => { void saveAll() }} data-testid="save-all">
          {desktop !== null ? `Save all to folder… (${rigged})` : `Download all as ZIP (${rigged})`}
        </button>
      </div>
    </aside>
  )
}
