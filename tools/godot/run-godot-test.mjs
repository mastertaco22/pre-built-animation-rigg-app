#!/usr/bin/env node
// Verifies rigged character files (GLB and FBX) inside a real Godot 4 engine (headless).
//
// Usage:
//   GODOT_BIN=/path/to/godot node tools/godot/run-godot-test.mjs [file.glb|file.fbx ...]
//   (on Windows: set GODOT_BIN=C:\Godot\Godot_v4.x-stable_win64_console.exe)
//
// With no files it checks every .glb and .fbx in test-output/ (written by `npm test`).
// Each file is checked twice:
//   1. runtime: loaded with GLTFDocument / FBXDocument, the way a game loads user content;
//   2. editor import: copied into tools/godot/project, imported by the Godot editor,
//      and the imported scene is checked.
import { spawnSync } from 'node:child_process'
import { copyFileSync, existsSync, readdirSync, rmSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const project = join(here, 'project')
const repo = resolve(here, '..', '..')
const godot = process.env.GODOT_BIN
if (!godot || !existsSync(godot)) {
  console.error('Set GODOT_BIN to the path of a Godot 4.x executable (the console build on Windows).')
  console.error('Download: https://godotengine.org/download')
  process.exit(2)
}

let files = process.argv.slice(2).map(f => resolve(f))
if (files.length === 0) {
  const dir = join(repo, 'test-output')
  files = existsSync(dir) ? readdirSync(dir).filter(f => /\.(glb|gltf|fbx)$/i.test(f)).map(f => join(dir, f)) : []
}
if (files.length === 0) {
  console.error('No .glb/.gltf/.fbx files given and none in test-output/. Run `npm test` first.')
  process.exit(2)
}

function run (args) {
  const r = spawnSync(godot, args, { encoding: 'utf8', timeout: 180000 })
  const out = (r.stdout ?? '') + (r.stderr ?? '')
  return { code: r.status, out }
}

let failed = 0
for (const file of files) {
  const name = basename(file)
  console.log(`\n=== ${name} ===`)
  // 1) Runtime load.
  const rt = run(['--headless', '--path', project, '--script', 'res://check_rig.gd', '--', file])
  const rtPass = /RESULT: PASS/.test(rt.out)
  console.log(rt.out.split('\n').filter(l => /^(MODE|SKELETONS|BONES|SKINNED|FAIL|RESULT|WARN)/.test(l)).join('\n'))
  // 2) Editor import.
  const local = join(project, name)
  copyFileSync(file, local)
  run(['--headless', '--path', project, '--import'])
  const ed = run(['--headless', '--path', project, '--script', 'res://check_rig.gd', '--', `res://${name}`, '--imported'])
  const edPass = /RESULT: PASS/.test(ed.out)
  console.log(ed.out.split('\n').filter(l => /^(MODE|BONES|SKINNED|FAIL|RESULT)/.test(l)).join('\n'))
  rmSync(local, { force: true })
  rmSync(local + '.import', { force: true })
  // The importer extracts embedded textures next to the file (e.g. fox_0.png); remove them too.
  const stem = name.replace(/\.(glb|fbx)$/i, '')
  for (const f of readdirSync(project)) if (f.startsWith(stem + '_') && /\.(png|jpg|jpeg)(\.import)?$/.test(f)) rmSync(join(project, f), { force: true })
  if (!rtPass || !edPass) {
    failed++
    if (!rtPass && !/RESULT/.test(rt.out)) console.log(rt.out.slice(-3000))
    if (!edPass && !/RESULT/.test(ed.out)) console.log(ed.out.slice(-3000))
  }
  console.log(`${name}: runtime ${rtPass ? 'PASS' : 'FAIL'}, editor import ${edPass ? 'PASS' : 'FAIL'}`)
}
console.log(failed === 0 ? `\nAll ${files.length} file(s) passed in Godot.` : `\n${failed} file(s) failed.`)
process.exit(failed === 0 ? 0 : 1)
