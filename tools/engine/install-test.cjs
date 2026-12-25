// Runs the app's real engine installer (electron/engine.cjs) outside Electron, for CI:
//   node tools/engine/install-test.cjs <engine folder>
// Installs uv, Python, PyTorch (CUDA build), the locked packages, the Hunyuan3D source and the
// prebuilt native parts from engine-native/, then the installer runs engine/selftest.py --offline.
// CI machines have no NVIDIA GPU, so the GPU check is skipped and the CUDA code is not exercised.
const path = require('node:path')
const Module = require('node:module')

const root = path.resolve(process.argv[2] ?? 'engine-test')
process.env.CAR_ENGINE_DIR = root

// A stand-in for the few Electron APIs engine.cjs touches during install.
const electronStub = {
  app: { isPackaged: false, getPath: () => root, on: () => {} },
  BrowserWindow: { fromWebContents: () => null },
  dialog: {},
  shell: { openPath: async () => '' }
}
const load = Module._load
Module._load = function (request, ...rest) {
  if (request === 'electron') return electronStub
  return load.call(this, request, ...rest)
}

const engine = require('../../electron/engine.cjs')
const t0 = Date.now()
engine.install()
  .then(status => {
    console.log(`\nInstalled in ${Math.round((Date.now() - t0) / 1000)} s`)
    console.log(JSON.stringify({ installed: status.installed, gpu: status.gpu.reason }, null, 1))
    if (!status.installed) process.exit(1)
  })
  .catch(err => {
    console.error(`\nInstall failed (${err.code ?? 'error'}): ${err.message}`)
    try { console.error(require('node:fs').readFileSync(path.join(root, 'engine.log'), 'utf8').slice(-6000)) } catch {}
    process.exit(1)
  })
