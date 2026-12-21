import { useState } from 'react'
import { useStudio } from '../state/store'
import { openQueued, removeFromQueue, clearQueue, autoRigAll, exportAll } from '../state/projects'
import { getTemplate } from '../core/rig/templates'
import { Section, Button, Toggle, Hint } from './widgets'

/** The creature queue: several models, batch auto-rig and batch export. */
export function QueuePanel () {
  const queue = useStudio(s => s.queue)
  const active = useStudio(s => s.activeQueueId)
  const busy = useStudio(s => s.busy)
  const [useLayout, setUseLayout] = useState(true)
  if (queue.length === 0) return null
  const rigged = queue.filter(q => q.status === 'rigged').length
  return (
    <Section title={`Creature queue (${queue.length})`} open={undefined} testId="section-queue">
      <Hint>Click a creature to edit it. Export uses the animation settings on the right for every creature.</Hint>
      <ul className="queue-list" data-testid="queue-list">
        {queue.map(q => (
          <li key={q.id} className={`queue-item ${q.id === active ? 'active' : ''}`}>
            <button className="queue-open" disabled={busy !== null} onClick={() => { void openQueued(q.id) }} title={q.note ?? 'Open'} data-testid={`queue-item-${q.id}`}>
              <span className={`queue-dot ${q.status}`} />
              <span className="queue-name">{q.name}</span>
              <span className="queue-body">{getTemplate(q.bodyType).name}</span>
            </button>
            <button className="icon-btn small" disabled={busy !== null} onClick={() => removeFromQueue(q.id)} title="Remove from queue">✕</button>
          </li>
        ))}
      </ul>
      <Toggle label="Reuse this creature's markers" checked={useLayout} onChange={setUseLayout} title="Scale the markers of the creature on screen onto the other models of the same body type. Off: automatic suggestions." />
      <div className="row wrap">
        <Button small disabled={busy !== null || rigged === queue.length} onClick={() => { void autoRigAll(useLayout) }} testId="queue-autorig">Auto-rig all ({queue.length - rigged})</Button>
        <Button small variant="primary" disabled={busy !== null || rigged === 0} onClick={() => { void exportAll() }} testId="queue-export">Export all ({rigged}) as ZIP</Button>
        <Button small variant="danger" disabled={busy !== null} onClick={clearQueue}>Clear</Button>
      </div>
    </Section>
  )
}
