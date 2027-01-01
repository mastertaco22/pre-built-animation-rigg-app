// Photo-to-3D engine manager (Electron main process).
//
// Installs Tencent Hunyuan3D 2.0 into a folder of its own (%LOCALAPPDATA%\CreatureAutoRigger\engine),
// downloads its models, runs engine/server.py as a helper process and talks to it with JSON lines.
// The page only gets the small set of calls registered at the bottom (see preload.cjs).
//
// Install steps (each one is skipped when already done, so an interrupted install resumes):
//   uv (Astral's Python manager) -> Python 3.11 -> venv -> torch (CUDA 12.6) -> locked packages
//   -> Hunyuan3D-2 source at the pinned commit -> prebuilt native parts (CI) -> models (~17.5 GB).
const { app, BrowserWindow, dialog, shell } = require('electron')
const path = require('node:path')
const fs = require('node:fs')
const fsp = require('node:fs/promises')
const { spawn, execFile } = require('node:child_process')
const os = require('node:os')
const { Readable } = require('node:stream')
const { pipeline } = require('node:stream/promises')
const plan = require('./engine-plan.cjs')

// ------------------------------------------------------------------ locations
function resourcesEngineDir () {
  // Packaged: resources/engine (engine/*.py, versions.json, requirements.lock.txt, native/).
  // From source: the repo's engine/ folder, with CI's native build in engine-native/.
  return app.isPackaged ? path.join(process.resourcesPath, 'engine') : path.join(__dirname, '..', 'engine')
}
function nativeDir () {
  return app.isPackaged ? path.join(resourcesEngineDir(), 'native') : (process.env.CAR_ENGINE_NATIVE ?? path.join(__dirname, '..', 'engine-native'))
}
function engineRoot () {
  if (process.env.CAR_ENGINE_DIR) return process.env.CAR_ENGINE_DIR
  const local = process.env.LOCALAPPDATA
  return local ? path.join(local, 'CreatureAutoRigger', 'engine') : path.join(app.getPath('userData'), 'engine')
}
function versions () {
  return JSON.parse(fs.readFileSync(path.join(resourcesEngineDir(), 'versions.json'), 'utf8'))
}
const P = () => plan.enginePaths(engineRoot())

// ------------------------------------------------------------------ logging
function log (msg) {
  try {
    fs.mkdirSync(engineRoot(), { recursive: true })
    fs.appendFileSync(P().log, `[${new Date().toISOString()}] ${msg}\n`)
  } catch {}
}

let progressTarget = null
function progress (data) {
  if (progressTarget !== null && !progressTarget.isDestroyed()) progressTarget.send('gen:progress', data)
}

class EngineError extends Error {
  constructor (code, message) { super(message); this.code = code }
}

// ------------------------------------------------------------------ helpers
function run (cmd, args, opts = {}) {
  return new Promise((resolve, reject) => {
    log(`$ ${cmd} ${args.join(' ')}`)
    const child = spawn(cmd, args, { windowsHide: true, ...opts })
    current.child = child
    let tail = ''
    const onData = d => {
      const s = d.toString()
      tail = (tail + s).slice(-4000)
      try { fs.appendFileSync(P().log, s) } catch {}
      if (opts.onLine) s.split(/\r?\n|\r/).forEach(l => { if (l.trim()) opts.onLine(l.trim()) })
    }
    child.stdout?.on('data', onData)
    child.stderr?.on('data', onData)
    child.on('error', reject)
    child.on('close', code => {
      current.child = null
      if (current.cancelled) reject(new EngineError('cancelled', 'Cancelled.'))
      else if (code === 0) resolve(tail)
      else reject(new EngineError('step', `${path.basename(cmd)} failed (exit code ${code}).\n${tail.split('\n').slice(-12).join('\n')}`))
    })
  })
}

async function download (url, dest, label) {
  log(`download ${url}`)
  const res = await fetch(url)
  if (!res.ok || res.body === null) throw new EngineError('offline', `Download failed (${res.status}) for ${url}`)
  const total = Number(res.headers.get('content-length') ?? 0)
  let done = 0
  let last = 0
  // Count bytes inside the pipeline (a separate 'data' listener would start the flow early and drop data).
  async function * counted (source) {
    for await (const chunk of source) {
      done += chunk.length
      const now = Date.now()
      if (now - last > 400) { last = now; progress({ phase: 'install', step: label, downloadedMB: Math.round(done / 1048576), totalMB: total ? Math.round(total / 1048576) : null }) }
      yield chunk
    }
  }
  await fsp.mkdir(path.dirname(dest), { recursive: true })
  await pipeline(Readable.fromWeb(res.body), counted, fs.createWriteStream(dest + '.part'))
  if (total > 0 && done !== total) throw new EngineError('offline', `Download of ${label} was incomplete (${done} of ${total} bytes).`)
  await fsp.rename(dest + '.part', dest)
}

// tar.exe ships with Windows 10/11 and also unpacks .zip files.
function tarCmd () {
  return process.platform === 'win32' ? path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe') : 'tar'
}

function nvidiaSmi () {
  const candidates = process.platform === 'win32'
    ? ['nvidia-smi', path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'nvidia-smi.exe'), 'C:\\Program Files\\NVIDIA Corporation\\NVSMI\\nvidia-smi.exe']
    : ['nvidia-smi']
  return new Promise(resolve => {
    const tryNext = i => {
      if (i >= candidates.length) { resolve(''); return }
      execFile(candidates[i], ['--query-gpu=name,memory.total,driver_version', '--format=csv,noheader,nounits'], { windowsHide: true, timeout: 15000 }, (err, out) => {
        if (err) tryNext(i + 1); else resolve(out)
      })
    }
    tryNext(0)
  })
}

async function freeDiskGB (dir) {
  try {
    let d = dir
    while (!fs.existsSync(d)) d = path.dirname(d)
    const s = await fsp.statfs(d)
    return Math.round(s.bavail * s.bsize / 1073741824)
  } catch { return null }
}

// ------------------------------------------------------------------ state
const current = { installing: false, cancelled: false, child: null }

function readState () {
  try { return JSON.parse(fs.readFileSync(P().state, 'utf8')) } catch { return null }
}

function installedOk () {
  const s = readState()
  const v = versions()
  return s !== null && s.done === true && s.hunyuan3d === v.hunyuan3d.commit && s.torch === v.torch && fs.existsSync(P().python)
}

function modelsPresent () {
  return plan.modelFiles(P(), versions()).every(f => fs.existsSync(f))
}

async function status () {
  const gpus = plan.parseNvidiaSmi(await nvidiaSmi())
  const gpu = plan.assessGpu(gpus)
  const v = versions()
  return {
    platform: process.platform,
    gpu,
    gpus,
    installed: installedOk(),
    installing: current.installing,
    modelsPresent: installedOk() && modelsPresent(),
    viewsPresent: installedOk() && plan.viewModelFiles(P(), v).every(f => fs.existsSync(f)),
    engineDir: engineRoot(),
    freeGB: await freeDiskGB(engineRoot()),
    ramGB: Math.round(os.totalmem() / 1073741824 * 10) / 10,
    sizesGB: plan.SIZES,
    nativeAvailable: fs.existsSync(path.join(nativeDir(), 'native.json')),
    versions: { torch: v.torch, hunyuan3d: v.hunyuan3d.commit.slice(0, 7) }
  }
}

// ------------------------------------------------------------------ install
async function install () {
  if (current.installing) throw new EngineError('busy', 'Already installing.')
  const p = P()
  const v = versions()
  const native = nativeDir()
  if (!fs.existsSync(path.join(native, 'native.json'))) {
    throw new EngineError('native', 'This copy of the app has no prebuilt engine parts (engine-native). Use the Windows build from the release page.')
  }
  const nativeInfo = JSON.parse(fs.readFileSync(path.join(native, 'native.json'), 'utf8'))
  current.installing = true
  current.cancelled = false
  const step = (name, message) => { log(`== ${name}: ${message}`); progress({ phase: 'install', step: name, message }) }
  const uvEnv = { ...process.env, UV_PYTHON_INSTALL_DIR: p.pythonInstalls, UV_CACHE_DIR: process.env.CAR_UV_CACHE ?? p.cache, UV_NO_PROGRESS: '1' }
  try {
    await fsp.mkdir(p.root, { recursive: true })
    await fsp.writeFile(p.state, JSON.stringify({ done: false }))

    if (!fs.existsSync(p.uv)) {
      step('uv', 'Downloading the Python installer (uv)…')
      const d = plan.uvDownload(v)
      const archive = path.join(p.root, d.file)
      await download(d.url, archive, 'uv')
      await fsp.mkdir(p.bin, { recursive: true })
      await run(tarCmd(), ['-xf', archive, '-C', p.bin])
      // The Linux archive has a folder inside; the Windows zip does not.
      if (!fs.existsSync(p.uv)) {
        for (const e of await fsp.readdir(p.bin)) {
          const inner = path.join(p.bin, e, path.basename(p.uv))
          if (fs.existsSync(inner)) await fsp.rename(inner, p.uv)
        }
      }
      await fsp.rm(archive, { force: true })
    }

    if (!fs.existsSync(p.python)) {
      step('python', `Installing Python ${v.python}…`)
      await run(p.uv, ['python', 'install', v.python], { env: uvEnv })
      await run(p.uv, ['venv', '--python', v.python, p.venv], { env: uvEnv })
    }

    step('torch', 'Installing PyTorch with CUDA (about 2.5 GB)…')
    const torchIndex = process.env.CAR_TORCH_INDEX ?? v.torchIndex
    await run(p.uv, ['pip', 'install', '--python', p.python, `torch==${v.torch}`, `torchvision==${v.torchvision}`, '--index-url', torchIndex], { env: uvEnv })

    step('packages', 'Installing the other Python packages…')
    await run(p.uv, ['pip', 'install', '--python', p.python, '-r', path.join(resourcesEngineDir(), 'requirements.lock.txt')], { env: uvEnv })

    const srcDir = plan.hy3dSourceDir(p, v)
    if (!fs.existsSync(path.join(srcDir, 'hy3dgen'))) {
      step('source', 'Downloading Hunyuan3D 2.0 (Tencent)…')
      const d = plan.sourceDownload(v)
      const archive = path.join(p.root, d.file)
      await download(d.url, archive, 'source')
      await fsp.mkdir(p.src, { recursive: true })
      await run(tarCmd(), ['-xzf', archive, '-C', p.src])
      await fsp.rm(archive, { force: true })
    }

    step('native', 'Installing the prebuilt rasterizer…')
    await run(p.uv, ['pip', 'install', '--python', p.python, '--no-deps', '--reinstall', path.join(native, nativeInfo.rasterizerWheel)], { env: uvEnv })
    await fsp.copyFile(path.join(native, nativeInfo.meshProcessor), path.join(srcDir, 'hy3dgen', 'texgen', 'differentiable_renderer', nativeInfo.meshProcessor))

    step('check', 'Checking the installation…')
    await run(p.python, [path.join(resourcesEngineDir(), 'selftest.py'), '--offline'], { env: plan.engineEnv(p, v), cwd: resourcesEngineDir() })

    if (!process.env.CAR_UV_CACHE) {
      step('cleanup', 'Freeing the download cache…')
      await run(p.uv, ['cache', 'clean'], { env: uvEnv }).catch(() => {})
    }
    await fsp.writeFile(p.state, JSON.stringify({ done: true, hunyuan3d: v.hunyuan3d.commit, torch: v.torch, at: new Date().toISOString() }, null, 2))
    step('done', 'Engine installed.')
    return await status()
  } finally {
    current.installing = false
  }
}

// ------------------------------------------------------------------ helper process
const server = { proc: null, ready: null, nextId: 1, pending: new Map(), buf: '' }

function startServer () {
  if (server.proc !== null) return server.ready
  if (!installedOk()) return Promise.reject(new EngineError('not-installed', 'The engine is not installed yet.'))
  const p = P()
  const v = versions()
  log('starting engine server')
  const proc = spawn(p.python, ['-u', path.join(resourcesEngineDir(), 'server.py')], {
    cwd: resourcesEngineDir(), env: plan.engineEnv(p, v), windowsHide: true, stdio: ['pipe', 'pipe', 'pipe']
  })
  server.proc = proc
  server.buf = ''
  server.ready = new Promise((resolve, reject) => {
    server.onReady = resolve
    server.onFail = reject
  })
  proc.stderr.on('data', d => { try { fs.appendFileSync(p.log, d.toString()) } catch {} })
  proc.stdout.on('data', d => {
    server.buf += d.toString()
    let i
    while ((i = server.buf.indexOf('\n')) >= 0) {
      const line = server.buf.slice(0, i).trim()
      server.buf = server.buf.slice(i + 1)
      if (!line) continue
      let msg
      try { msg = JSON.parse(line) } catch { log(`engine (not JSON): ${line}`); continue }
      if (msg.event === 'ready') { server.onReady?.(); continue }
      const req = server.pending.get(msg.id)
      if (req === undefined) continue
      if (msg.event === 'progress') { progress({ phase: req.phase, ...msg }); continue }
      server.pending.delete(msg.id)
      if (msg.ok) req.resolve(msg.result); else req.reject(new EngineError(msg.code ?? 'engine', msg.error ?? 'Engine error'))
    }
  })
  proc.on('exit', code => {
    log(`engine server exited (${code})`)
    const err = new EngineError(current.cancelled ? 'cancelled' : 'crashed', current.cancelled ? 'Cancelled.' : `The engine stopped unexpectedly (exit code ${code}). See the log for details.`)
    server.onFail?.(err)
    for (const r of server.pending.values()) r.reject(err)
    server.pending.clear()
    server.proc = null
    server.ready = null
  })
  proc.on('error', e => server.onFail?.(e))
  return server.ready
}

async function ask (cmd, args, phase) {
  await startServer()
  const id = server.nextId++
  return await new Promise((resolve, reject) => {
    server.pending.set(id, { resolve, reject, phase })
    server.proc.stdin.write(JSON.stringify({ id, cmd, ...args }) + '\n')
  })
}

function stopServer () {
  if (server.proc !== null) { try { server.proc.kill() } catch {} }
}

// ------------------------------------------------------------------ IPC
function register (ipcMain) {
  const wrap = fn => async (e, arg) => {
    progressTarget = e.sender
    try {
      return { ok: true, value: await fn(arg ?? {}, e) }
    } catch (err) {
      log(`error: ${err?.stack ?? err}`)
      return { ok: false, code: err?.code ?? 'error', error: String(err?.message ?? err) }
    }
  }
  ipcMain.handle('gen:status', wrap(() => status()))
  ipcMain.handle('gen:install', wrap(() => install()))
  ipcMain.handle('gen:download-models', wrap(async ({ views }) => {
    current.cancelled = false
    await ask('download', views === true ? { views: true } : {}, 'models')
    return await status()
  }))
  ipcMain.handle('gen:cutout', wrap(async ({ data, name, keepBackground, upscale, tidy, view }) => {
    current.cancelled = false
    const p = P()
    await fsp.mkdir(p.work, { recursive: true })
    const ext = (path.extname(String(name)).toLowerCase().match(/^\.(png|jpe?g|webp|bmp)$/) ?? ['.png'])[0]
    const files = plan.cutoutFiles(p, view)
    const input = files.photo + ext
    const out = files.cutout
    const sourceOut = files.source
    await fsp.writeFile(input, Buffer.from(data))
    const r = await ask('cutout', {
      image: input, out, sourceOut, keepBackground: Boolean(keepBackground), upscale: upscale !== false, tidy: tidy !== false
    }, 'cutout')
    return {
      png: new Uint8Array(await fsp.readFile(out)),
      source: new Uint8Array(await fsp.readFile(sourceOut)),
      coverage: r.coverage,
      notes: Array.isArray(r.notes) ? r.notes : []
    }
  }))
  // The touch-up brush's result replaces the cut-out the models will see.
  ipcMain.handle('gen:set-cutout', wrap(async ({ png, view }) => {
    const bytes = Buffer.from(png)
    if (bytes.length < 8 || bytes.readUInt32BE(0) !== 0x89504e47) throw new EngineError('bad-image', 'The edited picture is not a PNG.')
    await fsp.writeFile(plan.cutoutFiles(P(), view).cutout, bytes)
    return true
  }))
  ipcMain.handle('gen:generate', wrap(async ({ faces, texture, textured, seed, photoMatch, cleanColors, mirrorHidden, views }) => {
    current.cancelled = false
    const p = P()
    const cut = plan.cutoutFiles(p).cutout
    const extra = Object.fromEntries((Array.isArray(views) ? views : []).map(v => [v, plan.cutoutFiles(p, v).cutout]))
    if (Object.values(extra).some(f => !fs.existsSync(f))) throw new EngineError('no-photo', 'A side or back picture is missing. Choose it again.')
    if (!fs.existsSync(cut)) throw new EngineError('no-photo', 'Choose a photo first.')
    const out = path.join(p.work, 'model.glb')
    await fsp.rm(out, { force: true })
    const stats = await ask('generate', { image: cut, out, faces, texture, textured, seed, photoMatch: photoMatch !== false, cleanColors: cleanColors !== false, mirrorHidden: mirrorHidden !== false, views: extra }, 'generate')
    return { glb: new Uint8Array(await fsp.readFile(out)), stats }
  }))
  ipcMain.handle('gen:cancel', wrap(() => {
    current.cancelled = true
    if (current.child !== null) { try { current.child.kill() } catch {} }
    stopServer()
    return true
  }))
  ipcMain.handle('gen:open-folder', wrap(() => shell.openPath(engineRoot())))
  ipcMain.handle('gen:log', wrap(async () => {
    try { const t = await fsp.readFile(P().log, 'utf8'); return t.slice(-20000) } catch { return '' }
  }))
  ipcMain.handle('gen:uninstall', wrap(async (_a, e) => {
    const win = BrowserWindow.fromWebContents(e.sender)
    const choice = await dialog.showMessageBox(win, {
      type: 'warning', buttons: ['Remove', 'Cancel'], defaultId: 1, cancelId: 1,
      title: 'Remove the photo-to-3D engine', message: 'Remove the engine and its models?',
      detail: `This deletes ${engineRoot()} (Python, packages and the downloaded models). You can install it again later.`
    })
    if (choice.response !== 0) return false
    stopServer()
    await fsp.rm(engineRoot(), { recursive: true, force: true })
    return true
  }))
  app.on('before-quit', stopServer)
}

module.exports = { register, status, install, stopServer }
