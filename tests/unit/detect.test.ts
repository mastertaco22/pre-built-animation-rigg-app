import { describe, it, expect } from 'vitest'
import { loadSample } from './helpers'
import { IDENTITY_TRANSFORM } from '../../src/core/types'
import { detectCharacter } from '../../src/core/detect/detect'
import type { BodyTypeId } from '../../src/core/rig/types'

const CASES: Array<[string, BodyTypeId]> = [
  ['fox', 'quadruped'], ['dog', 'quadruped'], ['cat', 'quadruped'], ['horse', 'quadruped'],
  ['human', 'humanoid'], ['kaiju', 'biped'], ['dragon', 'dragon'], ['bird', 'bird'],
  ['snake', 'serpent'], ['spider', 'spider'], ['shark', 'fish'], ['beetle', 'insect'], ['slime', 'blob']
]

describe('automatic character detection', () => {
  it.each(CASES)('%s is detected as %s, from any starting direction', async (file, want) => {
    const m = await loadSample(`${file}.glb`)
    for (const yaw of [0, 90, 180, 270]) {
      // The sample is turned by `yaw`; detection must recognise it and turn it back to face +Z.
      const d = detectCharacter(m.meshes, { ...IDENTITY_TRANSFORM, forwardYaw: yaw })
      expect(d.bodyType, `${file} turned ${yaw}°`).toBe(want)
      if (want !== 'blob') expect(d.forwardYaw % 360, `${file} turned ${yaw}°: facing`).toBe(0)
      expect(d.reasons.length).toBeGreaterThan(0)
    }
  }, 60000)
})
