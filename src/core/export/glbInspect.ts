import { readAccessor, readGlb } from './glb'

export interface GlbReport {
  ok: boolean
  errors: string[]
  warnings: string[]
  fileSize: number
  meshes: number
  skinnedPrimitives: number
  skins: number
  joints: number
  jointNames: string[]
  animations: Array<{ name: string, channels: number, duration: number, loop?: boolean }>
  materials: number
  textures: number
  vertices: number
  maxWeightSumError: number
}

/**
 * Structural check of an exported GLB: verifies there is a skeleton (skin with joints and
 * inverse bind matrices), that every skinned primitive has JOINTS_0 / WEIGHTS_0 with valid
 * joint indices and weights summing to 1, and that animation channels target joint nodes
 * with consistent sampler data. Export is only reported as successful when this passes.
 */
export function inspectGlb (data: ArrayBuffer): GlbReport {
  const errors: string[] = []
  const warnings: string[] = []
  const report: GlbReport = {
    ok: false, errors, warnings, fileSize: data.byteLength, meshes: 0, skinnedPrimitives: 0, skins: 0,
    joints: 0, jointNames: [], animations: [], materials: 0, textures: 0, vertices: 0, maxWeightSumError: 0
  }
  let parts
  try { parts = readGlb(data) } catch (e) { errors.push(`Unreadable GLB: ${(e as Error).message}`); return report }
  const j = parts.json
  if (j.asset?.version !== '2.0') errors.push('asset.version is not "2.0".')
  const nodes: any[] = j.nodes ?? []
  report.meshes = (j.meshes ?? []).length
  report.skins = (j.skins ?? []).length
  report.materials = (j.materials ?? []).length
  report.textures = (j.textures ?? []).length

  if (report.skins === 0) errors.push('No skin (skeleton) found.')
  const jointSet = new Set<number>()
  for (const [si, skin] of (j.skins ?? []).entries()) {
    if (!Array.isArray(skin.joints) || skin.joints.length === 0) { errors.push(`Skin ${si} has no joints.`); continue }
    skin.joints.forEach((n: number) => { if (nodes[n] === undefined) errors.push(`Skin ${si} references missing node ${n}.`); jointSet.add(n) })
    if (skin.inverseBindMatrices === undefined) errors.push(`Skin ${si} has no inverse bind matrices.`)
    else {
      const ibm = j.accessors[skin.inverseBindMatrices]
      if (ibm.count !== skin.joints.length) errors.push(`Skin ${si}: inverse bind matrix count (${ibm.count}) != joints (${skin.joints.length}).`)
    }
  }
  report.joints = jointSet.size
  report.jointNames = [...jointSet].map(n => nodes[n]?.name ?? `node_${n}`)
  const names = report.jointNames
  const dupes = names.filter((n, i) => names.indexOf(n) !== i)
  if (dupes.length > 0) errors.push(`Duplicate bone names: ${[...new Set(dupes)].join(', ')}`)

  // Skinned primitives
  nodes.forEach((node, ni) => {
    if (node.mesh === undefined) return
    const mesh = j.meshes[node.mesh]
    for (const prim of mesh.primitives) {
      report.vertices += j.accessors[prim.attributes.POSITION]?.count ?? 0
      const hasJ = prim.attributes.JOINTS_0 !== undefined
      const hasW = prim.attributes.WEIGHTS_0 !== undefined
      if (node.skin === undefined) { if (hasJ || hasW) warnings.push(`Mesh node ${node.name ?? ni} has weights but no skin.`); continue }
      if (!hasJ || !hasW) { errors.push(`Skinned mesh "${node.name ?? ni}" is missing JOINTS_0/WEIGHTS_0.`); continue }
      report.skinnedPrimitives++
      const skinJoints = j.skins[node.skin].joints.length
      const J = readAccessor(parts, prim.attributes.JOINTS_0)
      const W = readAccessor(parts, prim.attributes.WEIGHTS_0)
      let badIndex = 0
      for (let v = 0; v < W.count; v++) {
        let sum = 0
        for (let c = 0; c < 4; c++) {
          const w = W.values[v * 4 + c]
          sum += w
          if (w > 0 && J.values[v * 4 + c] >= skinJoints) badIndex++
        }
        report.maxWeightSumError = Math.max(report.maxWeightSumError, Math.abs(sum - 1))
      }
      if (badIndex > 0) errors.push(`Mesh "${node.name ?? ni}": ${badIndex} weights reference joints outside the skin.`)
    }
  })
  if (report.skins > 0 && report.skinnedPrimitives === 0) errors.push('No mesh is bound to the skeleton.')
  if (report.maxWeightSumError > 0.01) errors.push(`Vertex weights do not sum to 1 (max error ${report.maxWeightSumError.toFixed(4)}).`)

  // Animations
  for (const anim of j.animations ?? []) {
    let duration = 0
    let bad = 0
    for (const ch of anim.channels ?? []) {
      const s = anim.samplers[ch.sampler]
      if (s === undefined) { bad++; continue }
      const input = j.accessors[s.input]
      const output = j.accessors[s.output]
      duration = Math.max(duration, input.max?.[0] ?? 0)
      const comps = ch.target.path === 'rotation' ? 4 : ch.target.path === 'weights' ? 0 : 3
      const expected = comps === 0 ? output.count : input.count * (s.interpolation === 'CUBICSPLINE' ? 3 : 1)
      if (comps !== 0 && output.count !== expected) bad++
      if (ch.target.node === undefined || nodes[ch.target.node] === undefined) bad++
      else if (!jointSet.has(ch.target.node) && ch.target.path !== 'weights') warnings.push(`Animation "${anim.name}" animates non-bone node "${nodes[ch.target.node].name}".`)
    }
    if (bad > 0) errors.push(`Animation "${anim.name}" has ${bad} invalid channel(s).`)
    if ((anim.channels ?? []).length === 0) errors.push(`Animation "${anim.name}" has no channels.`)
    report.animations.push({ name: anim.name ?? '(unnamed)', channels: (anim.channels ?? []).length, duration, loop: anim.extras?.loop })
  }
  const animNames = report.animations.map(a => a.name)
  if (new Set(animNames).size !== animNames.length) errors.push('Two animations have the same name.')
  report.ok = errors.length === 0
  return report
}
