#!/usr/bin/env node
// Builds the two original sample models that have no Mesh2Motion counterpart:
//   public/samples/beetle.glb (insect) and public/samples/slime.glb (blob).
// They are made from simple primitives so the Insect and Blob body types can be tried and tested.
// Released under CC0 like the other samples. Run: node tools/samples/make-samples.mjs
import { writeFileSync } from 'node:fs'
import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import * as THREE from 'three'
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js'
import { GLTFExporter } from 'three/examples/jsm/exporters/GLTFExporter.js'

// GLTFExporter uses FileReader to pack the binary; Node does not have one.
globalThis.FileReader = class {
  readAsArrayBuffer (blob) { blob.arrayBuffer().then(b => { this.result = b; this.onloadend?.({ target: this }) }) }
  readAsDataURL (blob) { blob.arrayBuffer().then(b => { this.result = 'data:application/octet-stream;base64,' + Buffer.from(b).toString('base64'); this.onloadend?.({ target: this }) }) }
}

const out = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', 'public', 'samples')
const V = (x, y, z) => new THREE.Vector3(x, y, z)

function ellipsoid (c, r, seg = 18) {
  const g = new THREE.SphereGeometry(1, seg, Math.round(seg * 0.7))
  g.scale(r.x, r.y, r.z); g.translate(c.x, c.y, c.z)
  return g
}
/** Tapered tube from a to b, subdivided along its length so it can bend. */
function tube (a, b, r0, r1, rings = 5) {
  const len = a.distanceTo(b)
  const g = new THREE.CylinderGeometry(r1, r0, len, 7, rings, false)
  g.translate(0, len / 2, 0)
  const q = new THREE.Quaternion().setFromUnitVectors(V(0, 1, 0), b.clone().sub(a).normalize())
  g.applyQuaternion(q); g.translate(a.x, a.y, a.z)
  return g
}
function merged (parts) {
  return mergeGeometries(parts.map(g => { g.deleteAttribute('uv'); return g }), false)
}

async function save (scene, file) {
  const data = await new GLTFExporter().parseAsync(scene, { binary: true })
  writeFileSync(resolve(out, file), Buffer.from(data))
  console.log('wrote', file, data.byteLength, 'bytes')
}

// ---------------------------------------------------------------- beetle
{
  const parts = []
  parts.push(ellipsoid(V(0, 0.32, -0.25), V(0.26, 0.2, 0.38)))   // abdomen
  parts.push(ellipsoid(V(0, 0.3, 0.17), V(0.18, 0.13, 0.15)))    // thorax
  parts.push(ellipsoid(V(0, 0.28, 0.38), V(0.12, 0.1, 0.1)))     // head
  parts.push(tube(V(0.05, 0.25, 0.46), V(0.02, 0.22, 0.56), 0.025, 0.01, 2))   // mandibles
  parts.push(tube(V(-0.05, 0.25, 0.46), V(-0.02, 0.22, 0.56), 0.025, 0.01, 2))
  for (const s of [1, -1]) {
    parts.push(tube(V(0.05 * s, 0.34, 0.45), V(0.22 * s, 0.5, 0.68), 0.012, 0.008, 6)) // antenna
    const legs = [
      [V(0.12, 0.26, 0.24), V(0.34, 0.4, 0.38), V(0.5, 0.0, 0.55)],
      [V(0.15, 0.25, 0.15), V(0.42, 0.4, 0.15), V(0.66, 0.0, 0.1)],
      [V(0.12, 0.25, 0.06), V(0.36, 0.4, -0.15), V(0.52, 0.0, -0.42)]
    ]
    for (const [a, k, t] of legs) {
      const m = v => V(v.x * s, v.y, v.z)
      parts.push(tube(m(a), m(k), 0.035, 0.028))
      parts.push(tube(m(k), m(t), 0.028, 0.012))
    }
  }
  const mesh = new THREE.Mesh(merged(parts), new THREE.MeshStandardMaterial({ color: 0x2f6b3a, roughness: 0.45, metalness: 0.3 }))
  mesh.name = 'Beetle'
  const scene = new THREE.Scene(); scene.add(mesh)
  await save(scene, 'beetle.glb')
}

// ---------------------------------------------------------------- slime
{
  const g = new THREE.SphereGeometry(0.4, 32, 24)
  const p = g.getAttribute('position')
  for (let i = 0; i < p.count; i++) {
    let y = p.getY(i)
    // Flatten the bottom and make it pear-shaped.
    if (y < -0.25) y = -0.25 + (y + 0.25) * 0.25
    const widen = 1 + 0.18 * Math.max(0, -y / 0.4)
    p.setXYZ(i, p.getX(i) * widen, y + 0.31, p.getZ(i) * widen)
  }
  g.computeVertexNormals()
  const body = new THREE.Mesh(g, new THREE.MeshStandardMaterial({ color: 0x5ad1a0, roughness: 0.25, transparent: false }))
  body.name = 'SlimeBody'
  const eyeMat = new THREE.MeshStandardMaterial({ color: 0x111122, roughness: 0.2 })
  const scene = new THREE.Scene(); scene.add(body)
  for (const s of [1, -1]) {
    const e = new THREE.Mesh(new THREE.SphereGeometry(0.06, 12, 8), eyeMat)
    e.position.set(0.13 * s, 0.42, 0.33); e.name = s > 0 ? 'EyeL' : 'EyeR'
    scene.add(e)
  }
  await save(scene, 'slime.glb')
}
