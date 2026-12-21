import { useState } from 'react'
import { useStudio } from '../state/store'
import { selectAnimation, updateAnim, setAllSelected, listPresets, savePreset, applyPreset, deletePreset, session } from '../state/controller'
import { ANIMATION_TEMPLATES, animAvailable, type AnimCategory } from '../core/anim/library/templates'
import { getTemplate } from '../core/rig/templates'
import { Section, Slider, Toggle, Button, Hint } from './widgets'

const CATEGORIES: AnimCategory[] = ['Idle', 'Movement', 'Combat', 'Other']

export function RightPanel () {
  const anims = useStudio(s => s.anims)
  const active = useStudio(s => s.activeAnim)
  const rigReady = useStudio(s => s.rig.status === 'ready' || s.rig.status === 'stale')
  const body = getTemplate(useStudio(s => s.bodyType))
  const available = ANIMATION_TEMPLATES.filter(t => animAvailable(t, body))
  const selectedCount = anims.filter(a => a.selected && available.some(t => t.id === a.id)).length
  const activeSetting = anims.find(a => a.id === active)
  const activeTpl = ANIMATION_TEMPLATES.find(t => t.id === active)
  return (
    <aside className="panel right-panel" data-testid="right-panel">
      <Section title="Animation library" right={<span className="count-pill" title="Animations selected for export">{selectedCount} ✓</span>} testId="section-library">
        {!rigReady && <Hint>Generate the rig to preview animations. You can already choose which clips to export.</Hint>}
        <div className="row">
          <Button small variant="ghost" onClick={() => setAllSelected(true)}>Select all</Button>
          <Button small variant="ghost" onClick={() => setAllSelected(false)}>None</Button>
        </div>
        <div className="anim-list" data-testid="anim-list">
          {CATEGORIES.map(cat => (
            <div key={cat} className="anim-group">
              <div className="anim-group-title">{cat}</div>
              {available.filter(t => t.category === cat).map(t => {
                const a = anims.find(x => x.id === t.id)!
                return (
                  <div key={t.id} className={`anim-item ${active === t.id ? 'active' : ''}`} onClick={() => selectAnimation(t.id)} title={t.description} data-testid={`anim-${t.id}`}>
                    <input
                      type="checkbox" checked={a.selected} onClick={e => e.stopPropagation()}
                      onChange={e => updateAnim(t.id, { selected: e.target.checked })}
                      title="Include in export" data-testid={`anim-check-${t.id}`}
                    />
                    <span className="anim-name">{a.name}</span>
                    {t.core === true && <span className="core-badge" title="Core animation">core</span>}
                    {a.loop && <span className="loop-badge" title="Loops">⟲</span>}
                    <span className="play-icon">{active === t.id ? '▶' : ''}</span>
                  </div>
                )
              })}
            </div>
          ))}
        </div>
      </Section>
      {activeSetting !== undefined && activeTpl !== undefined && (
        <Section title="Animation settings" testId="section-anim-settings">
          <label className="text-row">
            <span>Clip name</span>
            <input
              value={activeSetting.name} maxLength={48} data-testid="anim-rename"
              onChange={e => updateAnim(activeSetting.id, { name: e.target.value.replace(/[^A-Za-z0-9_ -]/g, '') })}
              onBlur={e => { if (e.target.value.trim() === '') updateAnim(activeSetting.id, { name: activeTpl.name }) }}
            />
          </label>
          <Hint>{activeTpl.description}</Hint>
          <Slider label="Speed" min={0.25} max={3} step={0.05} value={activeSetting.speed} onChange={v => updateAnim(activeSetting.id, { speed: v })} format={v => `${v.toFixed(2)}×`} testId="anim-speed" />
          <Slider label="Intensity" min={0} max={2} step={0.05} value={activeSetting.intensity} onChange={v => updateAnim(activeSetting.id, { intensity: v })} format={v => `${Math.round(v * 100)}%`} testId="anim-intensity" />
          <Toggle label="Loop" checked={activeSetting.loop} onChange={v => updateAnim(activeSetting.id, { loop: v })} testId="anim-loop" />
          <Toggle label="Include in export" checked={activeSetting.selected} onChange={v => updateAnim(activeSetting.id, { selected: v })} />
          {session.info !== null && <Hint>Adapted to this rig: {session.info.limbs.length} limbs, {session.info.tail.length} tail bones, {session.info.spine.length + (session.info.pelvis !== null ? 1 : 0)} spine bones.</Hint>}
        </Section>
      )}
      <PresetSection />
    </aside>
  )
}

function PresetSection () {
  const [presets, setPresets] = useState(listPresets())
  const [name, setName] = useState('')
  const [chosen, setChosen] = useState('')
  return (
    <Section title="Animation presets" open={undefined}>
      <Hint>Save your selection, names, speeds and intensities to reuse them on other creatures.</Hint>
      <div className="row">
        <input className="text-input" placeholder="Preset name" value={name} onChange={e => setName(e.target.value)} data-testid="preset-name" />
        <Button small disabled={name.trim() === ''} onClick={() => { savePreset(name.trim()); setPresets(listPresets()); setChosen(name.trim()); setName('') }} testId="preset-save">Save</Button>
      </div>
      {presets.length > 0 && (
        <div className="row">
          <select value={chosen} onChange={e => setChosen(e.target.value)} className="grow" data-testid="preset-select">
            <option value="">Choose a preset…</option>
            {presets.map(p => <option key={p.name} value={p.name}>{p.name}</option>)}
          </select>
          <Button small disabled={chosen === ''} onClick={() => applyPreset(chosen)}>Apply</Button>
          <Button small variant="danger" disabled={chosen === ''} onClick={() => { deletePreset(chosen); setPresets(listPresets()); setChosen('') }}>✕</Button>
        </div>
      )}
    </Section>
  )
}
