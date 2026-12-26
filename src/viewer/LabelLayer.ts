import { Vector3, type Camera } from 'three'

export interface LabelSpot {
  id: string
  text: string
  position: [number, number, number]
  /** Border color (the joint's own color). */
  color: string
}

interface Placed { x: number, y: number, w: number, h: number }

/**
 * Name tags next to the joint dots, drawn as HTML over the 3D view. Tags that would cover
 * another tag move to the other side of their dot (or above or below it), or hide (the hovered and selected joints
 * always show theirs, on top).
 */
export class LabelLayer {
  readonly el: HTMLDivElement
  private spots: LabelSpot[] = []
  private readonly tags = new Map<string, HTMLDivElement>()
  private emphasized: string[] = []
  private visible = false
  private readonly v = new Vector3()

  constructor (parent: HTMLElement) {
    this.el = document.createElement('div')
    this.el.className = 'joint-labels'
    this.el.dataset.testid = 'joint-labels'
    parent.appendChild(this.el)
  }

  set (spots: LabelSpot[], visible: boolean, selected: string | null, hovered: string | null): void {
    this.spots = spots
    this.visible = visible
    this.emphasized = [selected, hovered].filter((x): x is string => x !== null)
    const wanted = new Set(spots.map(s => s.id))
    for (const [id, tag] of this.tags) if (!wanted.has(id)) { tag.remove(); this.tags.delete(id) }
    for (const s of spots) {
      let tag = this.tags.get(s.id)
      if (tag === undefined) {
        tag = document.createElement('div')
        tag.className = 'joint-label'
        tag.dataset.joint = s.id
        this.el.appendChild(tag)
        this.tags.set(s.id, tag)
      }
      if (tag.textContent !== s.text) tag.textContent = s.text
      tag.style.borderColor = s.color
      tag.classList.toggle('on', this.emphasized.includes(s.id))
    }
    this.el.style.display = visible ? '' : 'none'
  }

  /** Moves the tags to their joints as seen by `camera` (call after each render). */
  update (camera: Camera, width: number, height: number): void {
    if (!this.visible) return
    const pad = 8
    const placed: Placed[] = []
    const overlaps = (r: Placed): boolean => placed.some(p => r.x < p.x + p.w && r.x + r.w > p.x && r.y < p.y + p.h && r.y + r.h > p.y)
    // Emphasized joints first, so theirs always get a place.
    const order = [...this.spots].sort((a, b) => Number(this.emphasized.includes(b.id)) - Number(this.emphasized.includes(a.id)))
    for (const s of order) {
      const tag = this.tags.get(s.id)!
      this.v.set(...s.position).project(camera)
      if (this.v.z > 1 || Math.abs(this.v.x) > 1.2 || Math.abs(this.v.y) > 1.2) { tag.style.display = 'none'; continue }
      const sx = (this.v.x * 0.5 + 0.5) * width
      const sy = (-this.v.y * 0.5 + 0.5) * height
      tag.style.display = ''
      const w = tag.offsetWidth; const h = tag.offsetHeight
      const right: Placed = { x: sx + pad, y: sy - h / 2, w, h }
      const options: Placed[] = [
        right,
        { x: sx - pad - w, y: sy - h / 2, w, h },
        { x: sx - w / 2, y: sy - pad - h, w, h },
        { x: sx - w / 2, y: sy + pad, w, h }
      ]
      const must = this.emphasized.includes(s.id)
      const spot = options.find(o => !overlaps(o)) ?? (must ? right : null)
      if (spot === null) { tag.style.display = 'none'; continue }
      placed.push(spot)
      tag.style.transform = `translate(${Math.round(spot.x)}px, ${Math.round(spot.y)}px)`
    }
  }

  dispose (): void { this.el.remove() }
}
