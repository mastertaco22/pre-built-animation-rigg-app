#!/usr/bin/env node
// End-to-end test of the whole studio in a real browser:
// import sample fox -> drag a marker -> undo -> generate rig -> weights view ->
// play core animations -> export GLB -> validate the downloaded file with the
// Khronos glTF validator and the app's own inspector expectations.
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
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')
const outDir = join(root, 'test-output', 'e2e')
mkdirSync(outDir, { recursive: true })
const PORT = 5199
const URL = `http://127.0.0.1:${PORT}/`

const server = spawn(process.execPath, [join(root, 'node_modules', 'vite', 'bin', 'vite.js'), '--port', String(PORT), '--strictPort', '--bypass-lock'], { cwd: root, stdio: 'pipe' })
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

try {
  await waitForServer()
  const browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] })
  const page = await browser.newPage({ viewport: { width: 1600, height: 900 }, acceptDownloads: true })
  const errors = []
  page.on('console', m => { if (m.type() === 'error') errors.push(m.text()) })
  page.on('pageerror', e => errors.push(e.message))
  await page.goto(URL)

  await page.click('[data-testid=sample-fox]')
  await page.waitForSelector('[data-testid=next-markers]')
  check(true, 'sample fox imported')
  await page.click('[data-testid=next-markers]')

  const markerPos = () => page.evaluate(() => window.__studio.markerWorldPosition('tail_tip'))
  const before = await markerPos()
  const p = await page.evaluate(() => {
    const s = window.__studio
    const r = s.renderer.domElement.getBoundingClientRect()
    const q = s.markerScreenPosition('tail_tip')
    return { x: r.left + q.x, y: r.top + q.y }
  })
  await page.mouse.move(p.x, p.y)
  await page.mouse.down()
  await page.mouse.move(p.x - 40, p.y + 30, { steps: 8 })
  await page.mouse.up()
  const after = await markerPos()
  check(Math.hypot(after.x - before.x, after.y - before.y, after.z - before.z) > 0.01, 'dragging a marker moves it')
  await page.click('[data-testid=undo]')
  const undone = await markerPos()
  check(Math.hypot(undone.x - before.x, undone.y - before.y, undone.z - before.z) < 1e-4, 'undo restores the marker')

  await page.click('[data-testid=generate-rig]')
  await page.waitForSelector('[data-testid=next-animate]', { timeout: 60000 })
  check(true, 'rig generated and skinned')
  await page.click('[data-testid=toggle-weights]')
  await page.waitForTimeout(300)
  await page.screenshot({ path: join(outDir, 'weights.png') })
  await page.click('[data-testid=toggle-weights]')
  await page.click('[data-testid=next-animate]')

  for (const a of ['idle', 'walk', 'attack', 'hurt', 'faint']) {
    await page.click(`[data-testid=anim-${a}]`)
    await page.waitForTimeout(400)
    const t = await page.evaluate(() => window.__studio.mixerTime())
    check(t > 0, `${a} animation plays in the viewport`)
  }
  await page.screenshot({ path: join(outDir, 'animate.png') })

  const [dl] = await Promise.all([page.waitForEvent('download'), page.click('[data-testid=export-glb]')])
  const file = join(outDir, dl.suggestedFilename())
  await dl.saveAs(file)
  const bytes = new Uint8Array(readFileSync(file))
  check(bytes.length > 1000 && new TextDecoder().decode(bytes.slice(0, 4)) === 'glTF', `downloaded ${dl.suggestedFilename()} is a GLB (${bytes.length} bytes)`)
  const report = await validator.validateBytes(bytes)
  check(report.issues.numErrors === 0, `Khronos glTF validator: ${report.issues.numErrors} errors, ${report.issues.numWarnings} warnings`)
  const json = JSON.parse(new TextDecoder().decode(bytes.slice(20, 20 + new DataView(bytes.buffer).getUint32(12, true))))
  const names = (json.animations ?? []).map(a => a.name)
  check(['Idle-loop', 'Walk-loop', 'Attack', 'Hurt', 'Faint'].every(n => names.includes(n)), `animations: ${names.join(', ')}`)
  check(json.skins?.length === 1 && json.skins[0].joints.length >= 20, `skin with ${json.skins?.[0]?.joints.length} joints`)
  check(errors.length === 0, `no console errors${errors.length ? ': ' + errors.join(' | ') : ''}`)
  await browser.close()
} catch (e) {
  console.error(e)
  failures++
} finally {
  stop()
}
console.log(failures === 0 ? '\nE2E: all checks passed' : `\nE2E: ${failures} check(s) failed`)
process.exit(failures === 0 ? 0 : 1)
