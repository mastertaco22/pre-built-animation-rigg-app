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
const args = [root]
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
  check(errors.length === 0, `no console errors${errors.length > 0 ? ': ' + errors.slice(0, 5).join(' | ') : ''}`)
} catch (e) {
  console.error(e)
  failures++
} finally {
  await app.close().catch(() => {})
}
console.log(failures === 0 ? '\nElectron: all checks passed.' : `\nElectron: ${failures} check(s) failed.`)
process.exit(failures === 0 ? 0 : 1)
