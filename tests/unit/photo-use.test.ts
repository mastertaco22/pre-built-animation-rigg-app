import { describe, expect, it } from 'vitest'
import { describePhotoUse } from '../../src/state/create'

describe('describePhotoUse (result card line for the photo bake)', () => {
  it('says the photo was painted on, from which side and how well it matched', () => {
    const s = describePhotoUse({ used: 'projected', overlap: 0.834, azimuth: 35, elevation: 0, agreement: 0.91 })
    expect(s).toBe('photo painted on (taken 35° to the side, outline match 83 %, agrees on 91 %)')
    expect(describePhotoUse({ used: 'projected', overlap: 0.93, azimuth: 0, agreement: 0.99 })).toContain('from the front')
  })
  it('explains the fallbacks', () => {
    expect(describePhotoUse({ used: 'colours', overlap: 0.65 })).toContain('colours matched to the photo')
    expect(describePhotoUse({ used: 'no', overlap: 0.4 })).toContain('Another Variation')
    expect(describePhotoUse({ used: 'no', reason: 'no view of the model looks like the photo' })).toContain('looks like the photo')
    expect(describePhotoUse(undefined)).toBe('painted from generated views only')
  })
})
