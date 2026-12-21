import { describe, it, expect } from 'vitest'
// @ts-expect-error - gltf-validator ships without types
import validator from 'gltf-validator'
import { Vector3 } from 'three'
import { rigSample } from './fixtures'
import { getTemplate } from '../../src/core/rig/templates'
import type { BodyTypeId } from '../../src/core/rig/types'
import { analyzeRig } from '../../src/core/anim/rigInfo'
import { buildClip } from '../../src/core/anim/clipBuilder'
import { ANIMATION_TEMPLATES, animAvailable, CORE_ANIMATIONS } from '../../src/core/anim/library/templates'
import { exportCreatureGlb } from '../../src/core/export/glbExport'
import { mkdirSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'

/** Every body type, rigged on a sample model that shows it. */
const CASES: Array<[string, BodyTypeId]> = [
  ['fox.glb', 'quadruped'],
  ['human.glb', 'humanoid'],
  ['kaiju.glb', 'biped'],
  ['dragon.glb', 'dragon'],
  ['bird.glb', 'bird'],
  ['snake.glb', 'serpent'],
  ['beetle.glb', 'insect'],
  ['spider.glb', 'spider'],
  ['shark.glb', 'fish'],
  ['slime.glb', 'blob']
]

const OUT = resolve(__dirname, '../../test-output')

describe.each(CASES)('%s as %s', (file, bodyId) => {
  it('rigs, skins, animates and exports a valid GLB', async () => {
    const template = getTemplate(bodyId)
    const { meshes, rig, skin, collision, markers } = await rigSample(file, template)

    // Every marker was suggested inside (or on) the model's bounding box.
    const box = collision.geometry.boundingBox!
    const slack = collision.diag * 0.02
    for (const [id, p] of Object.entries(markers)) {
      const inside = p.every((v, k) => v >= box.min.getComponent(k) - slack && v <= box.max.getComponent(k) + slack)
      expect(inside, `marker ${id} outside the model`).toBe(true)
    }

    // Skin weights: 4 influences per vertex, valid bone indices, summing to 1.
    for (const s of skin.perMesh) {
      for (let v = 0; v < s.weights.length / 4; v++) {
        let sum = 0
        for (let k = 0; k < 4; k++) {
          sum += s.weights[v * 4 + k]
          expect(s.indices[v * 4 + k]).toBeLessThan(rig.bones.length)
        }
        expect(Math.abs(sum - 1)).toBeLessThan(1e-3)
      }
    }

    // Each limb really moves its own part of the mesh: the vertex nearest to the limb's end
    // is mostly weighted to that limb's bones.
    const info = analyzeRig(rig)
    for (const limb of info.limbs) {
      const end = new Vector3(...rig.bones[limb.bones[limb.bones.length - 1]].tail)
      const lastJoint = new Vector3(...rig.bones[limb.bones[limb.bones.length - 1]].head)
      const target = end.clone().lerp(lastJoint, 0.3)
      let best = Infinity; let bm = 0; let bv = 0
      meshes.forEach((m, mi) => {
        const pos = m.geometry.getAttribute('position')
        for (let v = 0; v < pos.count; v++) {
          const d = target.distanceToSquared(new Vector3(pos.getX(v), pos.getY(v), pos.getZ(v)))
          if (d < best) { best = d; bm = mi; bv = v }
        }
      })
      const s = skin.perMesh[bm]
      let w = 0
      for (let k = 0; k < 4; k++) if (limb.bones.includes(s.indices[bv * 4 + k])) w += s.weights[bv * 4 + k]
      expect(w, `limb ${limb.id} end vertex weight`).toBeGreaterThan(0.5)
    }

    // All animations available for this body type build without invalid values.
    const anims = ANIMATION_TEMPLATES.filter(t => animAvailable(t, template))
    for (const id of CORE_ANIMATIONS) expect(anims.some(a => a.id === id)).toBe(true)
    const clips = anims.map(t => {
      const spec = t.create(info, { intensity: 1 })
      const clip = buildClip(info, spec, t.name)
      for (const tr of clip.tracks) {
        for (let i = 0; i < tr.values.length; i++) expect(Number.isFinite(tr.values[i]), `${t.id} ${tr.name}`).toBe(true)
        if (spec.loop && tr.times.length > 2) {
          // Looping clips end where they start.
          const n = tr.values.length / tr.times.length
          for (let c = 0; c < n; c++) expect(Math.abs(Math.abs(tr.values[c]) - Math.abs(tr.values[tr.values.length - n + c])), `${t.id} ${tr.name} loop seam`).toBeLessThan(2e-3)
        }
      }
      return { clip, name: t.name, loop: spec.loop }
    })

    const res = await exportCreatureGlb({ name: template.name, meshes, rig, skins: skin.perMesh, clips })
    expect(res.report.ok).toBe(true)
    expect(res.report.joints).toBe(rig.bones.length)
    expect(res.report.animations.length).toBe(clips.length)
    const v = await validator.validateBytes(new Uint8Array(res.data))
    const errs = v.issues.messages.filter((m: any) => m.severity === 0)
    if (errs.length > 0) console.log(JSON.stringify(errs.slice(0, 10), null, 1))
    expect(v.issues.numErrors).toBe(0)

    // Keep the file for the Godot import test (npm run test:godot).
    mkdirSync(OUT, { recursive: true })
    writeFileSync(resolve(OUT, `${file.replace('.glb', '')}_${bodyId}.glb`), new Uint8Array(res.data))
  })
})
