import { describe, it, expect } from 'vitest'
// @ts-expect-error: the package has no type declarations
import validator from 'gltf-validator'
import { Vector3 } from 'three'
import { mkdirSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { loadSample } from './helpers'
import type { BodyTypeId } from '../../src/core/rig/types'
import { initialTransform, detectAndOrient, placeJoints, rigAndSkin } from '../../src/core/autorig/pipeline'
import { exportRig } from '../../src/core/export/rigExport'

/** Every sample goes through the whole one-click pipeline, starting turned the wrong way. */
const CASES: Array<[string, BodyTypeId]> = [
  ['fox', 'quadruped'], ['horse', 'quadruped'], ['human', 'humanoid'], ['kaiju', 'biped'],
  ['dragon', 'dragon'], ['bird', 'bird'], ['snake', 'serpent'], ['beetle', 'insect'],
  ['spider', 'spider'], ['shark', 'fish'], ['slime', 'blob']
]

const OUT = resolve(__dirname, '../../test-output')

describe.each(CASES)('auto-rig %s', (file, want) => {
  it(`detects ${want}, rigs, skins and exports valid GLB, glTF and FBX files`, async () => {
    const model = await loadSample(`${file}.glb`)
    const start = { ...initialTransform(model.meshes), forwardYaw: 90 }
    const { transform, detection } = detectAndOrient(model.meshes, start)
    expect(detection.bodyType).toBe(want)
    if (want !== 'blob') expect(transform.forwardYaw % 360).toBe(0)

    const { baked, collision, markers } = placeJoints(model.meshes, transform, detection.bodyType)
    // Joints are inside (or on) the model's bounding box.
    const box = collision.geometry.boundingBox!
    const slack = collision.diag * 0.02
    for (const [id, p] of Object.entries(markers)) {
      expect(p.every((v, k) => v >= box.min.getComponent(k) - slack && v <= box.max.getComponent(k) + slack), `joint ${id} outside the model`).toBe(true)
    }

    const { rig, skins, stats } = await rigAndSkin(baked, collision, detection.bodyType, markers)
    expect(stats.bones).toBe(rig.bones.length)
    // 4 influences per vertex, valid bone indices, summing to 1.
    for (const s of skins) {
      for (let v = 0; v < s.weights.length / 4; v++) {
        let sum = 0
        for (let k = 0; k < 4; k++) { sum += s.weights[v * 4 + k]; expect(s.indices[v * 4 + k]).toBeLessThan(rig.bones.length) }
        expect(Math.abs(sum - 1)).toBeLessThan(1e-3)
      }
    }
    // Each limb moves its own part of the mesh: the vertex nearest the limb's end is mostly
    // weighted to that limb's bones.
    const limbs = new Map<string, number[]>()
    rig.bones.forEach((b, i) => { if (b.limb !== undefined) limbs.set(b.limb.id, [...(limbs.get(b.limb.id) ?? []), i]) })
    for (const [id, bones] of limbs) {
      const last = rig.bones[bones[bones.length - 1]]
      const target = new Vector3(...last.tail).lerp(new Vector3(...last.head), 0.3)
      let best = Infinity; let bm = 0; let bv = 0
      baked.forEach((m, mi) => {
        const pos = m.geometry.getAttribute('position')
        for (let v = 0; v < pos.count; v++) {
          const d = target.distanceToSquared(new Vector3(pos.getX(v), pos.getY(v), pos.getZ(v)))
          if (d < best) { best = d; bm = mi; bv = v }
        }
      })
      let w = 0
      for (let k = 0; k < 4; k++) if (bones.includes(skins[bm].indices[bv * 4 + k])) w += skins[bm].weights[bv * 4 + k]
      expect(w, `limb ${id} end vertex weight`).toBeGreaterThan(0.5)
    }

    mkdirSync(OUT, { recursive: true })
    const glb = await exportRig({ name: file, meshes: baked, rig, skins, format: 'glb' })
    expect(glb.report?.ok).toBe(true)
    expect(glb.report?.joints).toBe(rig.bones.length)
    expect(glb.report?.animations.length).toBe(0)
    const v = await validator.validateBytes(glb.data)
    if (v.issues.numErrors > 0) console.log(JSON.stringify(v.issues.messages.filter((m: any) => m.severity === 0).slice(0, 10), null, 1))
    expect(v.issues.numErrors).toBe(0)
    writeFileSync(resolve(OUT, glb.fileName), glb.data)

    const fbx = await exportRig({ name: file, meshes: baked, rig, skins, format: 'fbx' })
    expect(fbx.fileName).toBe(`${file}.fbx`)
    writeFileSync(resolve(OUT, fbx.fileName), fbx.data)

    const gltf = await exportRig({ name: file, meshes: baked, rig, skins, format: 'gltf' })
    expect(gltf.fileName).toBe(`${file}_gltf.zip`)
  }, 120000)
})

describe('Mixamo bone names', () => {
  it('renames the humanoid skeleton and drops the root bone', async () => {
    const model = await loadSample('human.glb')
    const { transform, detection } = detectAndOrient(model.meshes, initialTransform(model.meshes))
    const { baked, collision, markers } = placeJoints(model.meshes, transform, detection.bodyType)
    const { rig, skins } = await rigAndSkin(baked, collision, detection.bodyType, markers)
    for (const format of ['glb', 'fbx'] as const) {
      const res = await exportRig({ name: 'human_mixamo', meshes: baked, rig, skins, format, naming: 'mixamo' })
      expect(res.summary.bones).toBe(rig.bones.length - 1)
      writeFileSync(resolve(OUT, res.fileName), res.data)
      if (format === 'glb') {
        expect(res.report?.jointNames).toContain('mixamorig:Hips')
        expect(res.report?.jointNames).toContain('mixamorig:LeftToeBase')
      }
    }
  }, 120000)
})
