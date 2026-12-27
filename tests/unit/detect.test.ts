import { describe, it, expect } from 'vitest'
import { CylinderGeometry, Mesh, SphereGeometry, type BufferGeometry } from 'three'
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

/** A leg ending in a foot with separate claws, as on detailed generated models. */
function clawedLeg (x: number, z: number, top: number, claws: number): Mesh[] {
  const at = (g: BufferGeometry, px: number, py: number, pz: number): Mesh => new Mesh(g.translate(px, py, pz))
  const parts = [at(new CylinderGeometry(0.13, 0.13, top - 0.1, 16, 8), x, (top + 0.1) / 2, z)]
  for (let i = 0; i < claws; i++) {
    const a = (i / (claws - 1) - 0.5) * 1.9
    parts.push(at(new SphereGeometry(0.055, 12, 8).scale(1, 1.8, 1), x + Math.sin(a) * 0.17, 0.1, z + Math.cos(a) * 0.17))
  }
  return parts
}

describe('big claws are not counted as legs', () => {
  it('a giant with three claws on each foot is a humanoid', () => {
    const m = [
      ...clawedLeg(-0.3, 0, 0.9, 3), ...clawedLeg(0.3, 0, 0.9, 3),
      new Mesh(new SphereGeometry(0.5, 24, 16).translate(0, 1.2, 0)), new Mesh(new SphereGeometry(0.2, 16, 12).translate(0, 1.8, 0))
    ]
    const d = detectCharacter(m, IDENTITY_TRANSFORM)
    expect(d.bodyType).toBe('humanoid')
    expect(d.legs).toBe(2)
  })

  it('a squat animal with three claws on each foot is a quadruped, turned to face along its length', () => {
    // Feet as wide apart as they are long: only the body's length and its mirror image tell the direction.
    const m = [
      ...[-0.45, 0.45].flatMap(x => [-0.4, 0.4].flatMap(z => clawedLeg(x, z, 0.6, 3))),
      new Mesh(new SphereGeometry(0.55, 24, 16).scale(1, 0.7, 1.3).translate(0, 0.75, 0)),
      new Mesh(new SphereGeometry(0.22, 16, 12).translate(0, 1.15, 0.7)), new Mesh(new SphereGeometry(0.3, 16, 12).translate(0, 1.45, 0.9))
    ]
    for (const yaw of [0, 90, 180, 270]) {
      const d = detectCharacter(m, { ...IDENTITY_TRANSFORM, forwardYaw: yaw })
      expect(d.bodyType, `turned ${yaw}°`).toBe('quadruped')
      expect(d.legs).toBe(4)
      expect(d.forwardYaw % 360, `turned ${yaw}°: facing`).toBe(0)
    }
  })
})
