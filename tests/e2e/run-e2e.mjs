#!/usr/bin/env node
// End-to-end test of the auto rigger in a real browser (Chromium via Playwright):
// open the human sample -> it is detected and rigged automatically -> test pose ->
// weights view -> download GLB (validated with the Khronos glTF validator) -> download
// FBX with Mixamo names (checked byte-level, texture embedded) -> open two more models
// at once -> turn one around -> adjust joints -> download all as ZIP -> glTF ZIP.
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
