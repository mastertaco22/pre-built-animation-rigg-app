import { describe, it, expect } from 'vitest'
import { TEMPLATES } from '../../src/core/rig/templates'
import { requiredMarkers } from '../../src/core/rig/RigBuilder'

describe('body templates', () => {
  it('has all ten body types', () => {
    expect(TEMPLATES.map(t => t.id).sort()).toEqual(['biped', 'bird', 'blob', 'dragon', 'fish', 'humanoid', 'insect', 'quadruped', 'serpent', 'spider'])
  })
  it.each(TEMPLATES.map(t => [t.id, t] as const))('%s: markers and bones are consistent', (_id, t) => {
    const ids = new Set(t.markers.map(m => m.id))
    expect(ids.size).toBe(t.markers.length) // unique ids
    for (const r of requiredMarkers(t)) expect(ids.has(r), `bone uses unknown marker ${r}`).toBe(true)
    for (const m of t.markers) {
      if (m.side !== 'C') {
        expect(m.mirror, `${m.id} has no mirror`).toBeDefined()
        const other = t.markers.find(x => x.id === m.mirror)
        expect(other?.mirror).toBe(m.id)
        expect(other?.side).toBe(m.side === 'L' ? 'R' : 'L')
      }
    }
    const names = new Set<string>()
    for (const b of t.bones) {
      expect(names.has(b.name)).toBe(false)
      if (b.parent !== null) expect(names.has(b.parent), `${b.name} parent ${b.parent} defined later`).toBe(true)
      names.add(b.name)
    }
    expect(t.bones.filter(b => b.parent === null).length).toBe(1)
  })
})
