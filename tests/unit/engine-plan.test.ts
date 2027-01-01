import { describe, expect, it } from 'vitest'
import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'

const require = createRequire(import.meta.url)
// eslint-disable-next-line @typescript-eslint/no-var-requires
const plan = require('../../electron/engine-plan.cjs')
const versions = JSON.parse(readFileSync(new URL('../../engine/versions.json', import.meta.url), 'utf8'))

describe('photo-to-3D engine planning', () => {
  it('reads nvidia-smi output, biggest GPU first', () => {
    const gpus = plan.parseNvidiaSmi('Intel junk line\r\nNVIDIA GeForce RTX 4060 Laptop GPU, 8188, 576.02\r\nNVIDIA T400, 2048, 576.02\r\n')
    expect(gpus).toHaveLength(2)
    expect(gpus[0]).toEqual({ name: 'NVIDIA GeForce RTX 4060 Laptop GPU', vramGB: 8, driver: '576.02' })
  })

  it('accepts an 8 GB laptop GPU in low-memory mode', () => {
    const a = plan.assessGpu(plan.parseNvidiaSmi('NVIDIA GeForce RTX 4060 Laptop GPU, 8188, 576.02'))
    expect(a.ok).toBe(true)
    expect(a.lowMemory).toBe(true)
    expect(a.reason).toContain('RTX 4060')
  })

  it('accepts a 24 GB card without low-memory mode', () => {
    const a = plan.assessGpu(plan.parseNvidiaSmi('NVIDIA GeForce RTX 4090, 24564, 580.10'))
    expect(a.ok).toBe(true)
    expect(a.lowMemory).toBe(false)
  })

  it('refuses no GPU, a small GPU and an old driver, with a reason', () => {
    expect(plan.assessGpu([]).ok).toBe(false)
    const small = plan.assessGpu(plan.parseNvidiaSmi('NVIDIA GeForce GTX 1650, 4096, 576.02'))
    expect(small.ok).toBe(false)
    expect(small.reason).toMatch(/4 GB/)
    const old = plan.assessGpu(plan.parseNvidiaSmi('NVIDIA GeForce RTX 3060, 12288, 531.79'))
    expect(old.ok).toBe(false)
    expect(old.reason).toMatch(/driver/)
  })

  it('lays out the install folder for Windows', () => {
    const p = plan.enginePaths('C:\\Users\\x\\AppData\\Local\\CreatureAutoRigger\\engine', 'win32')
    expect(p.python.endsWith('python.exe')).toBe(true)
    expect(p.uv.endsWith('uv.exe')).toBe(true)
    expect(plan.hy3dSourceDir(p, versions)).toContain(versions.hunyuan3d.commit)
  })

  it('downloads pinned versions only', () => {
    expect(plan.uvDownload(versions, 'win32').url).toBe(`https://github.com/astral-sh/uv/releases/download/${versions.uv}/uv-x86_64-pc-windows-msvc.zip`)
    expect(plan.sourceDownload(versions).url).toMatch(/^https:\/\/codeload\.github\.com\/Tencent-Hunyuan\/Hunyuan3D-2\/tar\.gz\/[0-9a-f]{40}$/)
    expect(versions.torchIndex).toMatch(/cu126$/)
  })

  it('keeps the side and back pictures and their model apart from the photo', () => {
    const p = plan.enginePaths('/e', 'linux')
    const all = [undefined, ...plan.EXTRA_VIEWS].map(v => plan.cutoutFiles(p, v).cutout)
    expect(new Set(all).size).toBe(4)
    expect(all[0]).toMatch(/cutout\.png$/)
    expect(() => plan.cutoutFiles(p, '../x')).toThrow()
    const files = plan.viewModelFiles(p, versions) as string[]
    expect(files).toHaveLength(2)
    expect(files[0]).toContain('Hunyuan3D-2mv')
    for (const f of files) expect(plan.modelFiles(p, versions)).not.toContain(f)
    // The Python engine knows the same views.
    const py = readFileSync(new URL('../../engine/hunyuan_engine.py', import.meta.url), 'utf8')
    for (const v of plan.EXTRA_VIEWS) expect(py).toMatch(new RegExp(`EXTRA_VIEWS = .*"${v}"`))
  })

  it('checks the same model files as the Python engine', () => {
    const py = readFileSync(new URL('../../engine/hunyuan_engine.py', import.meta.url), 'utf8')
    const files = plan.modelFiles(plan.enginePaths('/e', 'linux'), versions) as string[]
    expect(files).toHaveLength(4)
    for (const f of files) {
      // Every file the app checks is also checked by hunyuan_engine.models_present.
      const last = f.split(/[\\/]/).slice(-1)[0]
      expect(py).toContain(`"${last}"`)
    }
    expect(files.some(f => f.includes('hunyuan3d-dit-v2-mini-turbo'))).toBe(true)
    expect(files.some(f => f.includes('hunyuan3d-paint-v2-0-turbo'))).toBe(true)
  })

  it('gives the engine its folders through the environment', () => {
    const p = plan.enginePaths('/e', 'linux')
    const env = plan.engineEnv(p, versions, { PATH: '/bin' })
    expect(env.PATH).toBe('/bin')
    expect(env.HY3DGEN_MODELS).toBe(p.models)
    expect(env.HY3D_SRC).toBe(plan.hy3dSourceDir(p, versions))
    expect(env.HF_HUB_DISABLE_TELEMETRY).toBe('1')
  })
})
