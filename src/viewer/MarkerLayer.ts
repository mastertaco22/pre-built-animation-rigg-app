import { Color, Group, Mesh, MeshBasicMaterial, RingGeometry, SphereGeometry, Vector3, type Camera } from 'three'
import type { MarkerDef, MarkerPositions } from '../core/rig/types'

/** Colored, always-on-top joint markers that the user drags onto the body. */
export class MarkerLayer {
  readonly group = new Group()
  private readonly geom = new SphereGeometry(1, 20, 14)
  private readonly ringGeom = new RingGeometry(1.35, 1.75, 32)
  private readonly items = new Map<string, { mesh: Mesh, ring: Mesh, def: MarkerDef }>()
  private size = 1

  constructor () { this.group.name = 'MarkerLayer' }

  setSize (size: number): void { this.size = size; this.restyle(null, null) }

  sync (defs: MarkerDef[], positions: MarkerPositions, selected: string | null, hovered: string | null): void {
    const wanted = new Set(defs.map(d => d.id))
    for (const [id, it] of this.items) {
      if (!wanted.has(id)) { this.group.remove(it.mesh, it.ring); (it.mesh.material as MeshBasicMaterial).dispose(); (it.ring.material as MeshBasicMaterial).dispose(); this.items.delete(id) }
    }
    for (const d of defs) {
      let it = this.items.get(d.id)
      if (it === undefined) {
        const mat = new MeshBasicMaterial({ color: new Color(d.color), depthTest: false, transparent: true, opacity: 0.95 })
        const mesh = new Mesh(this.geom, mat)
        mesh.renderOrder = 1000
        const ring = new Mesh(this.ringGeom, new MeshBasicMaterial({ color: 0xffffff, depthTest: false, transparent: true, opacity: 0.9 }))
        ring.renderOrder = 1001
        ring.visible = false
        mesh.userData.markerId = d.id
        this.group.add(mesh, ring)
        it = { mesh, ring, def: d }
        this.items.set(d.id, it)
      }
      it.def = d
      const p = positions[d.id]
      it.mesh.visible = p !== undefined
      if (p !== undefined) { it.mesh.position.set(p[0], p[1], p[2]); it.ring.position.copy(it.mesh.position) }
    }
    this.restyle(selected, hovered)
  }

  private restyle (selected: string | null, hovered: string | null): void {
    const r = this.size * 0.012
    for (const [id, it] of this.items) {
      const big = id === selected ? 1.5 : id === hovered ? 1.3 : 1
      it.mesh.scale.setScalar(r * big)
      it.ring.scale.setScalar(r * big)
      it.ring.visible = id === selected
    }
  }

  /** Keeps selection rings facing the camera. */
  faceCamera (camera: Camera): void {
    for (const it of this.items.values()) if (it.ring.visible) it.ring.quaternion.copy(camera.quaternion)
  }

  /** Finds the marker closest to a screen position (pixels), within `maxPx`. */
  pick (camera: Camera, x: number, y: number, width: number, height: number, maxPx = 16): string | null {
    let best: string | null = null
    let bestD = maxPx
    const v = new Vector3()
    for (const [id, it] of this.items) {
      if (!it.mesh.visible || !this.group.visible) continue
      v.copy(it.mesh.position).project(camera)
      if (v.z > 1) continue
      const sx = (v.x * 0.5 + 0.5) * width
      const sy = (-v.y * 0.5 + 0.5) * height
      const d = Math.hypot(sx - x, sy - y)
      // Prefer the marker drawn on top (closer to the camera) when overlapping.
      if (d < bestD - 1 || (Math.abs(d - bestD) <= 1 && best !== null)) { bestD = d; best = id }
    }
    return best
  }

  screenPosition (id: string, camera: Camera, width: number, height: number): { x: number, y: number } | null {
    const it = this.items.get(id)
    if (it === undefined || !it.mesh.visible) return null
    const v = it.mesh.position.clone().project(camera)
    return { x: (v.x * 0.5 + 0.5) * width, y: (-v.y * 0.5 + 0.5) * height }
  }

  worldPosition (id: string): { x: number, y: number, z: number } | null {
    const it = this.items.get(id)
    if (it === undefined) return null
    const p = it.mesh.position
    return { x: p.x, y: p.y, z: p.z }
  }

  dispose (): void {
    for (const it of this.items.values()) { (it.mesh.material as MeshBasicMaterial).dispose(); (it.ring.material as MeshBasicMaterial).dispose() }
    this.geom.dispose(); this.ringGeom.dispose()
  }
}
