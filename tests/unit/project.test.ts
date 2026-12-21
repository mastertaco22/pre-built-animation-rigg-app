import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
// @ts-expect-error - gltf-validator ships without types
import validator from 'gltf-validator'
import JSZip from 'jszip'
import { SAMPLES, stripGlbTextures } from './helpers'
import { newProject, autoRigProject, exportProject, prepareProject } from '../../src/core/project/batch'
import { saveProjectFile, loadProjectFile, ProjectError } from '../../src/core/project/projectFile'
import { makeLayout, applyLayout } from '../../src/core/rig/layout'
import { getTemplate } from '../../src/core/rig/templates'
import { defaultAnimSettings } from '../../src/state/store'
import type { ImportSource } from '../../src/core/import/ModelImporter'

function source (file: string): ImportSource {
  return { name: file, data: stripGlbTextures(readFileSync(resolve(SAMPLES, file))) }
}

describe('projects and batch workflow', () => {
  it('saves and reopens a rigged project without losing anything', async () => {
    const anims = defaultAnimSettings()
    anims[0] = { ...anims[0], name: 'MyIdle', speed: 1.3, intensity: 0.7 }
    const p = await autoRigProject(await newProject([source('fox.glb')], 'quadruped', anims, 'suffix'))
    expect(p.rig).not.toBeNull()
    // Simulate a hand-painted weight.
    p.skins![0].weights.set([0.5, 0.5, 0, 0], 0)

    const file = await saveProjectFile(p)
    const back = await loadProjectFile(file)
    expect(back.name).toBe(p.name)
    expect(back.bodyType).toBe('quadruped')
    expect(back.transform).toEqual(p.transform)
    expect(back.markers).toEqual(p.markers)
    expect(back.anims[0]).toEqual(anims[0])
    expect(back.rig!.bones.map(b => b.name)).toEqual(p.rig!.bones.map(b => b.name))
    expect(back.skins!.length).toBe(p.skins!.length)
    expect([...back.skins![0].weights.subarray(0, 8)]).toEqual([...p.skins![0].weights.subarray(0, 8)])
    expect([...back.skins![0].indices]).toEqual([...p.skins![0].indices])
    expect(new Uint8Array(back.sources[0].data)).toEqual(new Uint8Array(p.sources[0].data))

    // The reopened project still exports a valid file, using the saved weights.
    const res = await exportProject(back)
    expect(res.report.ok).toBe(true)
    expect(res.report.animations.map(a => a.name)).toContain('MyIdle-loop')
  }, 120000)

  it('rejects files that are not projects', async () => {
    await expect(loadProjectFile(new Uint8Array([1, 2, 3]))).rejects.toBeInstanceOf(ProjectError)
    const zip = new JSZip(); zip.file('project.json', JSON.stringify({ format: 'something-else' }))
    await expect(loadProjectFile(await zip.generateAsync({ type: 'uint8array' }))).rejects.toThrow(/not a Creature/)
  })

  it('reuses a marker layout on another model of the same body type', async () => {
    const fox = await newProject([source('fox.glb')], 'quadruped', defaultAnimSettings(), 'suffix')
    const dog = await newProject([source('dog.glb')], 'quadruped', defaultAnimSettings(), 'suffix')
    const tpl = getTemplate('quadruped')
    const foxPrep = await prepareProject(fox)
    const dogPrep = await prepareProject(dog)
    const layout = makeLayout('fox', tpl, fox.markers, foxPrep.collision)
    // Round trip on the same model keeps markers close (re-centering may move them slightly).
    const again = applyLayout(layout, tpl, foxPrep.collision)
    for (const id of Object.keys(fox.markers)) {
      const d = Math.hypot(...fox.markers[id].map((v, i) => v - again[id][i]))
      expect(d, id).toBeLessThan(foxPrep.collision.diag * 0.05)
    }
    // On the dog every marker lands inside its bounding box.
    const onDog = applyLayout(layout, tpl, dogPrep.collision)
    const box = dogPrep.collision.geometry.boundingBox!
    for (const [id, p] of Object.entries(onDog)) {
      expect(p[0], id).toBeGreaterThanOrEqual(box.min.x - 1e-3); expect(p[0], id).toBeLessThanOrEqual(box.max.x + 1e-3)
      expect(p[1], id).toBeGreaterThanOrEqual(box.min.y - 1e-3); expect(p[1], id).toBeLessThanOrEqual(box.max.y + 1e-3)
      expect(p[2], id).toBeGreaterThanOrEqual(box.min.z - 1e-3); expect(p[2], id).toBeLessThanOrEqual(box.max.z + 1e-3)
    }
    expect(() => applyLayout({ ...layout, bodyType: 'bird' }, tpl, dogPrep.collision)).toThrow()
  }, 120000)

  it('batch: auto-rigs and exports several creatures, each a valid GLB', async () => {
    const anims = defaultAnimSettings()
    const items = [
      await newProject([source('fox.glb')], 'quadruped', anims, 'suffix'),
      await newProject([source('cat.glb')], 'quadruped', anims, 'suffix'),
      await newProject([source('shark.glb')], 'fish', anims, 'suffix')
    ]
    for (const it0 of items) {
      const rigged = await autoRigProject(it0)
      const res = await exportProject(rigged)
      expect(res.report.ok, rigged.name).toBe(true)
      expect(res.report.animations.map(a => a.name.replace(/-loop$/, ''))).toEqual(expect.arrayContaining(['Idle', 'Walk', 'Attack', 'Hurt', 'Faint']))
      const v = await validator.validateBytes(new Uint8Array(res.data))
      expect(v.issues.numErrors, rigged.name).toBe(0)
    }
  }, 240000)
})
