#!/usr/bin/env node
// Desktop-app test: launches the real Electron app (built dist/ + electron/main.cjs + preload),
// rigs a sample, and saves through the native Save / Choose-folder dialogs. The dialogs are
// answered by replacing dialog.showSaveDialog / showOpenDialog in the main process, so the
// whole path (page -> preload -> IPC -> file on disk) is exercised.
//
// Run:  npm run build && npm run test:electron
// On Linux without a display:  xvfb-run -a npm run test:electron
import { createRequire } from 'node:module'
import { existsSync, mkdtempSync, readFileSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const require = createRequire(import.meta.url)
const { _electron: electron } = require('playwright')
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')
if (!existsSync(join(root, 'dist', 'index.html'))) { console.error('Run `npm run build` first.'); process.exit(2) }

let failures = 0
function check (ok, msg) { console.log(`${ok ? 'PASS' : 'FAIL'}  ${msg}`); if (!ok) failures++ }

const out = mkdtempSync(join(tmpdir(), 'autorigger-'))
// A fresh profile (so the license notice shows) and, unless a real engine is given, an empty engine folder.
const args = [root]
process.env.CAR_USER_DATA_DIR = join(out, 'profile')
if (process.env.CAR_E2E_ENGINE !== '1') process.env.CAR_ENGINE_DIR = join(out, 'engine')
if (process.platform === 'linux') {
  // CI / containers without a GPU: use Chromium's software WebGL.
  args.unshift('--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader')
  if (process.getuid?.() === 0) args.unshift('--no-sandbox')
}
const app = await electron.launch({ args, executablePath: require('electron') })
try {
  await app.evaluate(({ dialog }, dir) => {
    const sep = process.platform === 'win32' ? '\\' : '/'
    dialog.showSaveDialog = async (_w, opts) => ({ canceled: false, filePath: dir + sep + String(opts.defaultPath).split(/[\\/]/).pop() })
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [dir] })
  }, out)
  const page = await app.firstWindow()
  const errors = []
  page.on('console', m => { if (m.type() === 'error') errors.push(m.text()) })
  page.on('pageerror', e => errors.push(e.message))
  await page.waitForSelector('[data-testid=open-button]')
  check(await page.title() === 'Creature Auto Rigger', 'window opens')
  check(await page.evaluate(() => typeof window.desktop?.saveFile === 'function'), 'desktop save bridge is available')

  await page.selectOption('[data-testid=sample-select]', 'fox')
  await page.waitForSelector('[data-testid=char-item][data-status=rigged]', { timeout: 120000 })
  check(await page.inputValue('[data-testid=body-type]') === 'quadruped', 'fox rigged as Quadruped')

  await page.check('[data-testid=format-fbx]')
  check((await page.textContent('[data-testid=save-button]'))?.includes('Save as FBX'), 'save button offers a native save')
  await page.click('[data-testid=save-button]')
  await page.waitForSelector('[data-testid=toast-success]', { timeout: 30000 })
  const fbx = join(out, 'fox.fbx')
  check(existsSync(fbx) && readFileSync(fbx).subarray(0, 18).toString() === 'Kaydara FBX Binary', `FBX written to the chosen path (${fbx})`)

  await page.selectOption('[data-testid=sample-select]', 'bird')
  await page.waitForFunction(() => document.querySelectorAll('[data-testid=char-item][data-status=rigged]').length >= 2, null, { timeout: 120000 })
  await page.check('[data-testid=format-glb]')
  await page.click('[data-testid=save-all]')
  await page.waitForFunction(() => document.querySelectorAll('[data-testid=toast-success]').length >= 1 && document.body.textContent.includes('Saved 2 file(s)'), null, { timeout: 30000 })
  const files = readdirSync(out).sort()
  check(files.includes('fox.glb') && files.includes('bird.glb'), `Save all wrote: ${files.join(', ')}`)
  // Create from photo: the setup screen checks the GPU and the engine through the desktop bridge.
  await page.click('[data-testid=mode-create]')
  if (process.env.CAR_E2E_ENGINE === '1') {
    // A real installed engine with downloaded models (CAR_ENGINE_DIR): photo -> cut-out -> shape -> rigger.
    await page.waitForSelector('[data-testid=license-check]', { timeout: 60000 })
    await page.check('[data-testid=license-check]')
    await page.click('[data-testid=license-accept]')
    await page.waitForSelector('[data-testid=create-work]', { timeout: 60000 })
    check(true, 'installed engine and models recognised')
    await page.setInputFiles('[data-testid=photo-input]', process.env.CAR_E2E_PHOTO)
    await page.waitForSelector('[data-testid=cutout-img]', { timeout: 300000 })
    check(true, 'photo cut out by the engine')
    const gpu = await page.evaluate(async () => (await window.desktop.engine.status()).value.gpu.ok)
    if (!gpu) await page.uncheck('text=Paint texture')
    await page.click('[data-testid=generate]')
    await page.waitForSelector('[data-testid=create-result]', { timeout: 3600000 })
    const res = await page.textContent('[data-testid=create-result]')
    check(/Triangles\s*3,[0-9]{3}/.test(res ?? ''), `model created: ${res?.slice(0, 120)}`)
    await page.click('[data-testid=rig-result]')
    await page.waitForFunction(() => document.querySelectorAll('[data-testid=char-item][data-status=rigged]').length >= 3, null, { timeout: 300000 })
    check(true, `created model rigged as ${await page.inputValue('[data-testid=body-type]')}`)
  } else {
    await page.waitForSelector('[data-testid=create-setup]', { timeout: 60000 })
    const gpuLine = await page.textContent('[data-testid=gpu-line]')
    check((gpuLine ?? '').length > 10, `setup shows the GPU check: ${gpuLine}`)
    check(await page.isDisabled('[data-testid=license-accept]'), 'license must be ticked before continuing')
    await page.check('[data-testid=license-check]')
    await page.click('[data-testid=license-accept]')
    await page.waitForSelector('[data-testid=install-engine]')
    check(true, 'license accepted, install step shown')
    await page.click('[data-testid=mode-rig]')
  }

  check(errors.length === 0, `no console errors${errors.length > 0 ? ': ' + errors.slice(0, 5).join(' | ') : ''}`)
} catch (e) {
  console.error(e)
  failures++
} finally {
  await app.close().catch(() => {})
}
console.log(failures === 0 ? '\nElectron: all checks passed.' : `\nElectron: ${failures} check(s) failed.`)
process.exit(failures === 0 ? 0 : 1)
