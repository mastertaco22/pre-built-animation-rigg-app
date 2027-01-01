// Pure helpers for the photo-to-3D engine manager (no Electron, no side effects), so they can be
// unit-tested: reading nvidia-smi output, deciding whether this PC can run the engine, the
// install steps and the files that must exist.
const path = require('node:path')

/** Minimum graphics memory for Hunyuan3D 2.0 with offloading (the shape model alone needs ~6 GB). */
const MIN_VRAM_GB = 6
/** CUDA 12.6 needs NVIDIA driver 560 or newer on Windows. */
const MIN_DRIVER = 560

/**
 * Parses `nvidia-smi --query-gpu=name,memory.total,driver_version --format=csv,noheader,nounits`.
 * Returns the GPUs found, biggest memory first.
 */
function parseNvidiaSmi (text) {
  const gpus = []
  for (const line of String(text).split(/\r?\n/)) {
    const parts = line.split(',').map(s => s.trim())
    if (parts.length < 3 || parts[0] === '') continue
    const mib = Number(parts[1])
    if (!Number.isFinite(mib)) continue
    gpus.push({ name: parts[0], vramGB: Math.round(mib / 1024 * 10) / 10, driver: parts[2] })
  }
  return gpus.sort((a, b) => b.vramGB - a.vramGB)
}

/** Decides whether the best GPU can run the engine; `reason` is shown to the user. */
function assessGpu (gpus) {
  if (gpus.length === 0) {
    return { ok: false, gpu: null, reason: 'No NVIDIA graphics card was found. Hunyuan3D needs an NVIDIA card (CUDA) with at least 6 GB of memory.' }
  }
  const g = gpus[0]
  const major = parseInt(String(g.driver).split('.')[0], 10)
  // nvidia-smi rounds 8 GB cards down to e.g. 7.996 GB (8188 MiB): allow a little slack.
  if (g.vramGB < MIN_VRAM_GB - 0.5) {
    return { ok: false, gpu: g, reason: `${g.name} has ${g.vramGB} GB of graphics memory; Hunyuan3D needs at least ${MIN_VRAM_GB} GB.` }
  }
  if (Number.isFinite(major) && major < MIN_DRIVER) {
    return { ok: false, gpu: g, reason: `The NVIDIA driver (${g.driver}) is too old. Update it to version ${MIN_DRIVER} or newer (GeForce Experience or nvidia.com/drivers), then reopen the app.` }
  }
  const lowMem = g.vramGB < 14
  return {
    ok: true,
    gpu: g,
    lowMemory: lowMem,
    reason: `${g.name} (${Math.round(g.vramGB)} GB)` + (lowMem ? ' — low-memory mode: texturing takes a few minutes.' : '')
  }
}

/** Where everything lives under the engine folder. */
function enginePaths (root, platform = process.platform) {
  const win = platform === 'win32'
  const venv = path.join(root, 'venv')
  return {
    root,
    bin: path.join(root, 'bin'),
    uv: path.join(root, 'bin', win ? 'uv.exe' : 'uv'),
    pythonInstalls: path.join(root, 'python'),
    cache: path.join(root, 'cache'),
    venv,
    python: win ? path.join(venv, 'Scripts', 'python.exe') : path.join(venv, 'bin', 'python'),
    src: path.join(root, 'src'),
    models: path.join(root, 'models'),
    u2net: path.join(root, 'u2net'),
    hf: path.join(root, 'hf'),
    work: path.join(root, 'work'),
    log: path.join(root, 'engine.log'),
    state: path.join(root, 'installed.json')
  }
}

function hy3dSourceDir (paths, versions) {
  return path.join(paths.src, `Hunyuan3D-2-${versions.hunyuan3d.commit}`)
}

function uvDownload (versions, platform = process.platform) {
  const file = platform === 'win32' ? 'uv-x86_64-pc-windows-msvc.zip' : 'uv-x86_64-unknown-linux-gnu.tar.gz'
  return { url: `https://github.com/astral-sh/uv/releases/download/${versions.uv}/${file}`, file }
}

function sourceDownload (versions) {
  return {
    url: `https://codeload.github.com/${versions.hunyuan3d.repo}/tar.gz/${versions.hunyuan3d.commit}`,
    file: `hunyuan3d-${versions.hunyuan3d.commit.slice(0, 12)}.tar.gz`
  }
}

/** Model files the engine reads; if all exist the models are downloaded. Mirrors hunyuan_engine.models_present. */
function modelFiles (paths, versions) {
  const s = versions.models.shape
  const t = versions.models.texture
  return [
    path.join(paths.models, s.repo, s.subfolder, 'model.fp16.safetensors'),
    path.join(paths.models, s.repo, 'hunyuan3d-vae-v2-mini-turbo', 'model.fp16.safetensors'),
    path.join(paths.models, t.repo, t.subfolders[0], 'unet', 'diffusion_pytorch_model.safetensors'),
    path.join(paths.models, t.repo, t.subfolders[1], 'unet', 'diffusion_pytorch_model.bin')
  ]
}

/** Files of the shape model for side and back pictures (an optional download). Mirrors hunyuan_engine.views_present. */
function viewModelFiles (paths, versions) {
  const v = versions.models.shapeViews
  return [[v.repo, v.subfolder], [v.vaeRepo, v.vaeSubfolder]].map(([repo, sub]) => path.join(paths.models, repo, sub, 'model.fp16.safetensors'))
}

/** The extra pictures a creature can have: its own left side, its back, its right side. */
const EXTRA_VIEWS = ['left', 'back', 'right']

/** Cut-out files in the work folder: the main photo's, or an extra picture's. */
function cutoutFiles (paths, view) {
  const main = view === undefined || view === null
  if (!main && !EXTRA_VIEWS.includes(view)) throw new Error(`Unknown view ${String(view)}`)
  const tag = main ? '' : `-${view}`
  return { photo: path.join(paths.work, `photo${tag}`), cutout: path.join(paths.work, `cutout${tag}.png`), source: path.join(paths.work, `cutout-source${tag}.png`) }
}

/** Environment for the engine's Python process. */
function engineEnv (paths, versions, base = process.env) {
  return {
    ...base,
    HY3D_SRC: hy3dSourceDir(paths, versions),
    HY3DGEN_MODELS: paths.models,
    U2NET_HOME: paths.u2net,
    HF_HOME: paths.hf,
    HF_HUB_DISABLE_TELEMETRY: '1',
    PYTHONUTF8: '1',
    PYTHONUNBUFFERED: '1',
    // Fewer fragmentation failures on small GPUs.
    PYTORCH_CUDA_ALLOC_CONF: 'expandable_segments:True'
  }
}

/** Approximate sizes for the setup screen (GB). */
const SIZES = { packages: 6, models: 18, views: 5 }

module.exports = { parseNvidiaSmi, assessGpu, enginePaths, hy3dSourceDir, uvDownload, sourceDownload, modelFiles, viewModelFiles, cutoutFiles, EXTRA_VIEWS, engineEnv, SIZES, MIN_VRAM_GB, MIN_DRIVER }
