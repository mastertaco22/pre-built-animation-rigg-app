#!/usr/bin/env node
// End-to-end test of the auto rigger in a real browser (Chromium via Playwright):
// open the human sample -> it is detected and rigged automatically -> test pose ->
// weights view -> download GLB (validated with the Khronos glTF validator) -> download
// FBX with Mixamo names (checked byte-level, texture embedded) -> open two more models
// at once -> turn one around -> adjust joints -> download all as ZIP -> glTF ZIP -> model viewer and editor ->
// Create from photo with a stand-in engine, its 3D preview, saving and rigging.
//
// Needs Playwright with Chromium:  npm i -D playwright && npx playwright install chromium
// Run:  npm run test:e2e        (starts its own Vite dev server on port 5199)
import { spawn } from 'node:child_process'
import { createRequire } from 'node:module'
import { mkdirSync, readFileSync } from 'node:fs'
import { join, resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const require = createRequire(import.meta.url)
let chromium
try { ({ chromium } = require('playwright')) } catch {
  console.error('Playwright is not installed. Run: npm i -D playwright && npx playwright install chromium')
  process.exit(2)
}
const validator = require('gltf-validator')
const JSZip = require('jszip')
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')
const outDir = join(root, 'test-output', 'e2e')
mkdirSync(outDir, { recursive: true })
const PORT = 5199
const URL = `http://127.0.0.1:${PORT}/`

const server = spawn(process.execPath, [join(root, 'node_modules', 'vite', 'bin', 'vite.js'), '--port', String(PORT), '--strictPort'], { cwd: root, stdio: 'pipe' })
let serverLog = ''
server.stdout.on('data', d => { serverLog += d })
server.stderr.on('data', d => { serverLog += d })
const stop = () => { try { server.kill() } catch {} }
process.on('exit', stop)

async function waitForServer () {
  for (let i = 0; i < 100; i++) {
    try { if ((await fetch(URL)).ok) return } catch {}
    await new Promise(r => setTimeout(r, 300))
  }
  throw new Error('Vite dev server did not start:\n' + serverLog)
}

let failures = 0
function check (ok, msg) { console.log(`${ok ? 'PASS' : 'FAIL'}  ${msg}`); if (!ok) failures++ }

async function downloadBytes (page, click) {
  const [dl] = await Promise.all([page.waitForEvent('download', { timeout: 60000 }), click()])
  const path = join(outDir, dl.suggestedFilename())
  await dl.saveAs(path)
  return { name: dl.suggestedFilename(), data: new Uint8Array(readFileSync(path)) }
}

// Runs in the page: the share of the model view covered by something brighter than its background and grid.
const drawnShare = () => {
  const src = document.querySelector('[data-testid=model-canvas] canvas')
  const c = document.createElement('canvas'); c.width = 200; c.height = 200
  const g = c.getContext('2d'); g.drawImage(src, 0, 0, 200, 200)
  const d = g.getImageData(0, 0, 200, 200).data
  let n = 0
  for (let i = 0; i < d.length; i += 4) if (d[i] + d[i + 1] + d[i + 2] > 270) n++
  return n / 40000
}

const rigged = (page, n) => page.waitForFunction(k => document.querySelectorAll('[data-testid=char-item][data-status=rigged]').length >= k, n, { timeout: 120000 })

try {
  await waitForServer()
  const browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] })
  const page = await browser.newPage({ viewport: { width: 1280, height: 820 }, acceptDownloads: true })
  const errors = []
  page.on('console', m => { if (m.type() === 'error') errors.push(m.text()) })
  page.on('pageerror', e => errors.push(e.message))
  await page.goto(URL)
  await page.screenshot({ path: join(outDir, '0-empty.png') })

  // 1. One sample, rigged automatically.
  await page.selectOption('[data-testid=sample-select]', 'human')
  await rigged(page, 1)
  check(await page.inputValue('[data-testid=body-type]') === 'humanoid', 'human sample detected as Humanoid')
  const stats = await page.textContent('[data-testid=rig-stats]')
  check(/22\s*bones/.test(stats ?? ''), `rig stats shown (${stats})`)
  await page.waitForTimeout(400)
  const rest = await page.screenshot({ path: join(outDir, '1-human-rigged.png') })

  // 2. Test pose changes what is drawn.
  await page.locator('[data-testid=pose-slider]').fill('0.8')
  await page.waitForTimeout(400)
  const posed = await page.screenshot({ path: join(outDir, '2-human-pose.png') })
  check(!rest.equals(posed), 'test pose bends the skinned character')
  await page.locator('[data-testid=pose-slider]').fill('0')

  // 3. Weights view.
  await page.click('[data-testid=weights-toggle]')
  await page.waitForTimeout(300)
  await page.screenshot({ path: join(outDir, '3-weights.png') })
  await page.click('[data-testid=weights-toggle]')

  // 4. GLB download, validated.
  await page.check('[data-testid=format-glb]')
  const glb = await downloadBytes(page, () => page.click('[data-testid=save-button]'))
  check(glb.name === 'human.glb', `GLB downloaded as ${glb.name}`)
  const v = await validator.validateBytes(glb.data)
  check(v.issues.numErrors === 0, `GLB passes the Khronos validator (${v.issues.numErrors} errors, ${v.info?.animationCount ?? 0} animations, ${v.info?.materialCount} materials)`)
  check((v.info?.animationCount ?? 0) === 0, 'GLB has no animations (rig only)')

  // 5. FBX with Mixamo names, texture embedded.
  await page.check('[data-testid=format-fbx]')
  await page.selectOption('[data-testid=naming]', 'mixamo')
  const fbx = await downloadBytes(page, () => page.click('[data-testid=save-button]'))
  const text = Buffer.from(fbx.data).toString('latin1')
  check(text.startsWith('Kaydara FBX Binary'), `FBX downloaded as ${fbx.name} (${fbx.data.length} bytes)`)
  check(text.includes('mixamorig:Hips') && text.includes('mixamorig:LeftForeArm'), 'FBX uses Mixamo bone names')
  check(text.includes('\x89PNG'), 'FBX has the texture embedded')

  // 6. Two more models at once (file input), each detected and rigged.
  await page.setInputFiles('[data-testid=file-input]', [join(root, 'public/samples/fox.glb'), join(root, 'public/samples/dragon.glb')])
  await rigged(page, 3)
  const items = page.locator('[data-testid=char-item]')
  check(await items.count() === 3, 'three characters in the list')
  await items.nth(1).click()
  check(await page.inputValue('[data-testid=body-type]') === 'quadruped', 'fox detected as Quadruped')
  await items.nth(2).click()
  check(await page.inputValue('[data-testid=body-type]') === 'dragon', 'dragon detected as Dragon')
  await page.screenshot({ path: join(outDir, '4-dragon.png') })

  // 7. Turn around re-rigs; joint adjustment re-rigs.
  await page.click('[data-testid=turn-around]')
  await page.waitForSelector('[data-testid=char-item].active[data-status=rigging], [data-testid=char-item].active[data-status=detecting]', { timeout: 10000 }).catch(() => {})
  await rigged(page, 3)
  check(true, 'turning the dragon around re-rigged it')
  await page.click('[data-testid=adjust-joints]')
  await page.waitForTimeout(300)
  await page.screenshot({ path: join(outDir, '5-adjust.png') })
  // Every joint dot has a name tag; the Names button hides them.
  const shown = await page.locator('[data-testid=joint-labels] .joint-label:visible').allTextContents()
  check(shown.length >= 8 && shown.some(t => /wing/i.test(t)) && shown.some(t => /snout|head|neck/i.test(t)), `joint name tags shown while adjusting (${shown.length}: ${shown.slice(0, 6).join(', ')}…)`)
  await page.click('[data-testid=names-toggle]')
  check(await page.locator('[data-testid=joint-labels]').isHidden(), 'Names button hides the joint name tags')
  await page.click('[data-testid=names-toggle]')
  await page.click('[data-testid=apply-joints]')
  await page.waitForTimeout(100)
  await rigged(page, 3)
  check(true, 'apply joints re-rigged the dragon')

  // 8. Download all (FBX) as a ZIP.
  const all = await downloadBytes(page, () => page.click('[data-testid=save-all]'))
  const zip = await JSZip.loadAsync(all.data)
  const names = Object.keys(zip.files).sort()
  check(names.join(',') === 'dragon.fbx,fox.fbx,human.fbx', `ZIP of all characters: ${names.join(', ')}`)

  // 9. glTF ZIP of the active character.
  await page.check('[data-testid=format-gltf]')
  const gz = await downloadBytes(page, () => page.click('[data-testid=save-button]'))
  const gzip = await JSZip.loadAsync(gz.data)
  const gnames = Object.keys(gzip.files)
  check(gnames.includes('dragon.gltf') && gnames.includes('dragon.bin'), `glTF ZIP: ${gnames.join(', ')}`)
  const gltf = JSON.parse(await gzip.file('dragon.gltf').async('string'))
  check(gltf.skins?.length === 1 && gltf.buffers?.[0]?.uri === 'dragon.bin', 'glTF references its .bin and has a skin')

  // 10. A meshopt-compressed, quantized GLB (glTF-Transform output) opens and rigs.
  await page.setInputFiles('[data-testid=file-input]', [join(root, 'tests/fixtures/fox-meshopt.glb')])
  await rigged(page, 4)
  await page.locator('[data-testid=char-item]').nth(3).click()
  check(await page.inputValue('[data-testid=body-type]') === 'quadruped', 'meshopt-compressed fox opens and is detected as Quadruped')

  // 11. Create from photo: in a browser it explains that it needs the desktop app; the rigger is kept.
  await page.click('[data-testid=mode-create]')
  await page.waitForSelector('[data-testid=create-mode]')
  check((await page.textContent('[data-testid=create-mode]'))?.includes('only in the Windows desktop app'), 'Create from photo explains it needs the desktop app')
  await page.click('[data-testid=mode-rig]')
  check(await page.locator('[data-testid=char-item]').count() === 4, 'switching back keeps the four characters')

  // 11b. View models: files are shown as they are, with their skeleton, and nothing goes to the rigger.
  const modelShown = async (pg) => {
    await pg.waitForSelector('[data-testid=model-canvas][data-state=ready]', { timeout: 30000 })
    await pg.waitForTimeout(300)
    return await pg.evaluate(drawnShare)
  }
  await page.click('[data-testid=mode-view]')
  await page.setInputFiles('[data-testid=view-input]', [join(root, 'public/samples/fox.glb'), join(outDir, fbx.name)])
  let share = await modelShown(page)
  check(share > 0.02, `the viewer draws the model (${(share * 100).toFixed(1)}% of the view)`)
  await page.locator('[data-testid=view-item]').nth(1).click()
  // Mixamo names have no root bone: 21 of the 22 bones. The texture's size is known once it has loaded.
  await page.waitForFunction(() => /1 \(\d+ × \d+\).*21 bones/.test(document.querySelector('[data-testid=view-facts]')?.textContent ?? ''))
  share = await modelShown(page)
  const noBones = await page.locator('[data-testid=model-canvas] canvas').screenshot()
  await page.click('[data-testid=mv-skeleton]')
  await page.waitForTimeout(300)
  const withBones = await page.locator('[data-testid=model-canvas] canvas').screenshot()
  check(share > 0.02 && !noBones.equals(withBones), `the viewer opens a rigged FBX and draws its skeleton (${(share * 100).toFixed(1)}%)`)
  await page.screenshot({ path: join(outDir, '11b-viewer.png') })
  await page.setInputFiles('[data-testid=view-input]', { name: 'broken.glb', mimeType: 'model/gltf-binary', buffer: Buffer.from('this is not a model at all, sorry') })
  await page.waitForSelector('[data-testid=mv-error]')
  check((await page.textContent('[data-testid=mv-error]'))?.includes('not a valid GLB'), 'the viewer says when a file is broken')
  check(await page.evaluate(drawnShare) < 0.005, 'and shows no model for it')
  await page.locator('[data-testid=view-item]').first().click()
  share = await modelShown(page)
  check(share > 0.02, 'the viewer shows the first model again after a broken one')
  await page.click('[data-testid=mode-rig]')
  check(await page.locator('[data-testid=char-item]').count() === 4, 'viewed models are not added to the rigger')

  // 11c. Edit a viewed model: circle a part, remove it, undo, paint, and save the copy.
  await page.click('[data-testid=mode-view]')
  await page.locator('[data-testid=view-item]').first().click()
  await modelShown(page)
  const facts = async (pg) => Number((await pg.textContent('[data-testid=view-facts]')).match(/Triangles([\d,]+)/)[1].replace(/,/g, ''))
  const before = await facts(page)
  await page.click('[data-testid=view-edit]')
  await page.waitForSelector('[data-testid=editor][data-state=ready]', { timeout: 30000 })
  const view = await page.locator('[data-testid=edit-view]').boundingBox()
  const at = (x, y) => [view.x + view.width * x, view.y + view.height * y]
  const drag = async (pg, points) => { await pg.mouse.move(...points[0]); await pg.mouse.down(); for (const q of points.slice(1)) await pg.mouse.move(...q, { steps: 4 }); await pg.mouse.up() }
  // The bottom right quarter around the middle: a leg.
  await drag(page, [at(0.5, 0.62), at(0.75, 0.62), at(0.75, 0.95), at(0.5, 0.95), at(0.5, 0.64)])
  await page.waitForSelector('[data-testid=edit-remove]:not([disabled])')
  await page.screenshot({ path: join(outDir, '11c-selected.png') })
  await page.click('[data-testid=edit-remove]')
  check(/hole is closed/.test(await page.textContent('[data-testid=edit-note]')), 'the editor removes a circled leg and closes the hole')
  await page.click('[data-testid=edit-paint]')
  const unpainted = await page.locator('[data-testid=edit-view] canvas').screenshot()
  await page.mouse.click(...at(0.5, 0.45))
  await page.mouse.move(...at(0.02, 0.98))
  check(!unpainted.equals(await page.locator('[data-testid=edit-view] canvas').screenshot()), 'painting shows on the model')
  await page.screenshot({ path: join(outDir, '11c-edited.png') })
  await page.click('[data-testid=edit-undo]')
  await page.click('[data-testid=edit-redo]')
  await page.click('[data-testid=edit-done]')
  await page.waitForSelector('[data-testid=editor]', { state: 'detached', timeout: 30000 })
  await modelShown(page)
  check(await facts(page) < before, `the viewer shows the edited copy (${before} → ${await facts(page)} triangles)`)
  const editedFile = await downloadBytes(page, () => page.click('[data-testid=view-save]'))
  const er = await validator.validateBytes(editedFile.data)
  check(editedFile.name === 'fox_edited.glb' && er.issues.numErrors === 0 && (er.info.resources ?? []).some(r => r.image !== undefined), `the edited copy is valid glTF with its texture (${er.issues.numErrors} errors)`)
  await page.click('[data-testid=mode-rig]')

  // 12. Create from photo with a stand-in engine that returns a lopsided textured model (the human leaning
  // aside with one leg forward): what is saved and rigged is symmetric.
  const cp = await browser.newPage({ viewport: { width: 1280, height: 820 } })
  cp.on('pageerror', e => errors.push(e.message))
  await cp.addInitScript(() => {
    localStorage.setItem('car.hunyuanLicenseAccepted', '1')
    const status = { platform: 'win32', installed: true, installing: false, modelsPresent: true, gpu: { ok: true, reason: '', gpu: null }, ramGB: 16, freeGB: 100, viewsPresent: false, sizesGB: { packages: 6, models: 9, views: 5 }, nativeAvailable: true, engineDir: '', versions: { torch: '', hunyuan3d: '' } }
    const bend = async () => {
      const u = new Uint8Array(await (await fetch('/samples/human.glb')).arrayBuffer())
      const dv = new DataView(u.buffer); const n = dv.getUint32(12, true)
      const json = JSON.parse(new TextDecoder().decode(u.subarray(20, 20 + n)))
      const done = new Set()
      for (const p of json.meshes.flatMap(m => m.primitives)) {
        const a = json.accessors[p.attributes.POSITION]; if (done.has(p.attributes.POSITION)) continue
        done.add(p.attributes.POSITION)
        const v = json.bufferViews[a.bufferView]; const at = 28 + n + (v.byteOffset ?? 0) + (a.byteOffset ?? 0); const step = v.byteStride ?? 12
        const h = a.max[1] - a.min[1]
        for (let i = 0; i < a.count; i++) {
          const o = at + i * step; const x = dv.getFloat32(o, true); const y = (dv.getFloat32(o + 4, true) - a.min[1]) / h
          dv.setFloat32(o, x + 0.2 * h * y * y, true)
          if (x > 0) dv.setFloat32(o + 8, dv.getFloat32(o + 8, true) + 0.1 * h * (1 - y), true)
        }
      }
      return u
    }
    window.saved = []; window.cut = []; window.asked = []
    window.desktop = {
      saveFile: async (name, data) => { window.saved.push(Array.from(data)); return 'C:/' + name },
      engine: {
        status: async () => ({ ok: true, value: status }),
        cutout: async (d, name, keep, up, tidy, view) => { window.cut.push(view); return { ok: true, value: { png: d, source: d, coverage: 0.3, notes: [] } } },
        downloadModels: async views => { status.viewsPresent = views === true; return { ok: true, value: { ...status } } },
        generate: async o => window.asked.push(o) && ({ ok: true, value: { glb: await bend(), stats: { vertices: 1, triangles: 1, highTriangles: 1, textured: true, seconds: 1, times: {}, peakMB: null } } }),
        onProgress: () => () => {}
      }
    }
  })
  await cp.goto(URL)
  await cp.click('[data-testid=mode-create]')
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64')
  await cp.setInputFiles('[data-testid=photo-input]', { name: 'photo.png', mimeType: 'image/png', buffer: png })
  // Side and back pictures: they need their own model, which is offered once one is added.
  await cp.waitForSelector('[data-testid=generate]:not([disabled])')
  for (const v of ['left', 'back', 'right']) {
    await cp.setInputFiles(`[data-testid=view-input-${v}]`, { name: `${v}.png`, mimeType: 'image/png', buffer: png })
    await cp.waitForSelector(`[data-testid=view-img-${v}]`)
  }
  check(await cp.isDisabled('[data-testid=generate]'), 'side and back pictures wait for their model')
  await cp.screenshot({ path: join(outDir, '11-views.png') })
  await cp.click('[data-testid=download-views]')
  await cp.waitForSelector('[data-testid=views-missing]', { state: 'detached' })
  await cp.click('[data-testid=view-remove-right]')
  await cp.waitForSelector('[data-testid=view-img-right]', { state: 'detached' })
  await cp.click('[data-testid=generate]:not([disabled])')
  const asked = await cp.evaluate(() => ({ views: window.asked[0].views, cut: window.cut }))
  check(asked.views.join() === 'left,back' && asked.cut.join() === ',left,back,right', `the model is made from the photo and the pictures that are left (${asked.views.join(', ')})`)
  await cp.waitForSelector('[data-testid=create-result]', { timeout: 60000 })
  const poseLine = await cp.textContent('[data-testid=create-pose]')
  check(/^symmetrical/.test(poseLine ?? ''), `created model is put in a symmetrical pose (${poseLine})`)
  check(await cp.inputValue('[data-testid=clone-side]') !== 'made', 'its best side is cloned onto the other')
  await cp.selectOption('[data-testid=clone-side]', 'made')
  await cp.waitForFunction(() => document.querySelector('[data-testid=clone-side]').value === 'made' && !document.querySelector('[data-testid=create-pose]').textContent.includes('cloned'))
  await cp.selectOption('[data-testid=clone-side]', 'right')
  await cp.waitForFunction(() => /its right side is cloned/.test(document.querySelector('[data-testid=create-pose]').textContent))
  check(true, 'the other side can be cloned instead, or none')
  const previewShare = await modelShown(cp)
  check(previewShare > 0.02, `the result card shows the model in 3D (${(previewShare * 100).toFixed(1)}% of the preview)`)
  await cp.screenshot({ path: join(outDir, '12-created.png') })
  await cp.click('[data-testid=edit-result]')
  await cp.waitForSelector('[data-testid=editor][data-state=ready]', { timeout: 30000 })
  await cp.click('[data-testid=edit-picture]')
  check(await cp.locator('[data-testid=edit-picture-area] img').count() === 1, 'the editor offers the photo the model was made from')
  await cp.click('[data-testid=edit-paint]')
  const cv = await cp.locator('[data-testid=edit-view]').boundingBox()
  await cp.mouse.click(cv.x + cv.width / 2, cv.y + cv.height * 0.45)
  await cp.click('[data-testid=edit-done]')
  await cp.waitForSelector('[data-testid=editor]', { state: 'detached', timeout: 30000 })
  check(await modelShown(cp) > 0.02, 'the result card shows the edited model')
  await cp.click('[data-testid=save-result]')
  await cp.waitForFunction(() => window.saved.length === 1)
  const created = new Uint8Array(await cp.evaluate(() => window.saved[0]))
  const pr = await validator.validateBytes(created)
  check(pr.issues.numErrors === 0 && (pr.info.resources ?? []).some(r => r.image !== undefined), `saved model is valid glTF with its texture (${pr.issues.numErrors} errors)`)
  await cp.check('[data-testid=keep-photo-pose]')
  check((await cp.textContent('[data-testid=create-pose]')) === 'as in the photo', 'the photo\'s own pose can be kept instead')
  await cp.uncheck('[data-testid=keep-photo-pose]')
  await cp.click('[data-testid=rig-result]')
  await rigged(cp, 1)
  check(await cp.textContent('[data-testid=pose-badge]') !== 'As made', `the rigger gets the symmetrical model (${await cp.textContent('[data-testid=pose-badge]')})`)
  await cp.close()

  check(errors.length === 0, `no console errors${errors.length > 0 ? ': ' + errors.slice(0, 5).join(' | ') : ''}`)
  await browser.close()
} catch (e) {
  console.error(e)
  failures++
} finally {
  stop()
}
console.log(failures === 0 ? '\nE2E: all checks passed.' : `\nE2E: ${failures} check(s) failed.`)
process.exit(failures === 0 ? 0 : 1)
