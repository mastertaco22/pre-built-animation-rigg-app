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
  it('says whether the hidden side was mirrored', () => {
    expect(describePhotoUse({ used: 'projected', overlap: 0.8, azimuth: 35, agreement: 0.9, mirrored: 0.25, symmetric: 1 }))
      .toContain("hidden side mirrored from the photo's side")
    expect(describePhotoUse({ used: 'projected', overlap: 0.8, azimuth: 35, agreement: 0.9, matched: 0.86, mirrored: 0, symmetric: 0.57 }))
      .toContain('both sides matched')
    expect(describePhotoUse({ used: 'colours', overlap: 0.65, mirrored: 0, symmetric: 0.3 })).toBe('colours matched to the photo (outline match 65 %, too low to paint the photo on)')
  })
})
