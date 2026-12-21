import { describe, it, expect } from 'vitest'
// @ts-expect-error - gltf-validator ships without types
import validator from 'gltf-validator'
import { rigSample } from './fixtures'
import { quadruped } from '../../src/core/rig/templates/quadruped'
import { analyzeRig } from '../../src/core/anim/rigInfo'
import { buildClip } from '../../src/core/anim/clipBuilder'
import { ANIMATION_TEMPLATES } from '../../src/core/anim/library/templates'
import { exportCreatureGlb } from '../../src/core/export/glbExport'
import { mkdirSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'

describe('GLB export (quadruped fox)', () => {
  it('produces a valid skinned, animated GLB', async () => {
    const { meshes, rig, skin } = await rigSample('fox.glb', quadruped)
    const info = analyzeRig(rig)
    const clips = ANIMATION_TEMPLATES.map(t => {
      const spec = t.create(info, { intensity: 1 })
      return { clip: buildClip(info, spec, t.name), name: t.name, loop: spec.loop }
    })
    const res = await exportCreatureGlb({ name: 'Fox', meshes, rig, skins: skin.perMesh, clips })
    expect(res.report.ok).toBe(true)
    expect(res.report.joints).toBe(rig.bones.length)
    expect(res.report.animations.length).toBe(ANIMATION_TEMPLATES.length)
    const v = await validator.validateBytes(new Uint8Array(res.data))
    const errs = v.issues.messages.filter((m: any) => m.severity === 0)
    if (errs.length > 0) console.log(JSON.stringify(errs.slice(0, 10), null, 1))
    console.log('validator:', v.issues.numErrors, 'errors', v.issues.numWarnings, 'warnings', res.report.fileSize, 'bytes')
    expect(v.issues.numErrors).toBe(0)
    // Keep the file for the Godot import test (npm run test:godot).
    const out = resolve(__dirname, '../../test-output')
    mkdirSync(out, { recursive: true })
    writeFileSync(resolve(out, 'fox_quadruped.glb'), new Uint8Array(res.data))
  })
})
