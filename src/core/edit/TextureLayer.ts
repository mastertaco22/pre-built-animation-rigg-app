import type { Texture } from 'three'

const TILE = 64

/** A square of the picture: its pixels before the current step, and what the current stroke did there. */
export interface Tile { x: number, y: number, w: number, h: number, before: Uint8ClampedArray, amount: Float32Array, source: Uint8ClampedArray | null }

export interface TileChange { x: number, y: number, w: number, h: number, before: Uint8ClampedArray, after: Uint8ClampedArray }

export interface Pixels { data: Uint8ClampedArray, width: number, height: number }

/** One picture of the model (shared by every material that uses it) whose pixels can be changed, with undo. */
export class TextureLayer {
  readonly data: Uint8ClampedArray
  readonly width: number
  readonly height: number
  readonly flipY: boolean
  private tiles = new Map<number, Tile>()
  /** Changed area not yet sent to the screen: x0, y0, x1, y1. */
  dirty: [number, number, number, number] | null = null

  constructor (pixels: Pixels, readonly texture: Texture) {
    this.data = pixels.data
    this.width = pixels.width
    this.height = pixels.height
    this.flipY = texture.flipY
    texture.updateMatrix()
  }

  /** Texture coordinates to pixels (pixel centres on whole numbers) and back. */
  toPixel (u: number, v: number): [number, number] {
    const e = this.texture.matrix.elements
    const x = e[0] * u + e[3] * v + e[6]; const y = e[1] * u + e[4] * v + e[7]
    return [x * this.width - 0.5, (this.flipY ? 1 - y : y) * this.height - 0.5]
  }

  toUv (px: number, py: number): [number, number] {
    const e = this.texture.matrix.clone().invert().elements
    const x = (px + 0.5) / this.width; const t = (py + 0.5) / this.height; const y = this.flipY ? 1 - t : t
    return [e[0] * x + e[3] * y + e[6], e[1] * x + e[4] * y + e[7]]
  }

  /** The tile around a pixel, keeping its pixels for undo when it is first touched. */
  touch (x: number, y: number): Tile {
    const key = Math.floor(y / TILE) * 65536 + Math.floor(x / TILE)
    let t = this.tiles.get(key)
    if (t === undefined) {
      const tx = x - x % TILE; const ty = y - y % TILE
      const w = Math.min(TILE, this.width - tx); const h = Math.min(TILE, this.height - ty)
      t = { x: tx, y: ty, w, h, before: this.read(tx, ty, w, h), amount: new Float32Array(w * h), source: null }
      this.tiles.set(key, t)
    }
    return t
  }

  mark (x: number, y: number): void {
    const d = this.dirty
    if (d === null) this.dirty = [x, y, x + 1, y + 1]
    else { if (x < d[0]) d[0] = x; if (y < d[1]) d[1] = y; if (x >= d[2]) d[2] = x + 1; if (y >= d[3]) d[3] = y + 1 }
  }

  /** Changes a pixel; its transparency stays unless `alpha` is given. */
  set (x: number, y: number, r: number, g: number, b: number, alpha?: number): void {
    this.touch(x, y)
    const o = (y * this.width + x) * 4
    this.data[o] = r; this.data[o + 1] = g; this.data[o + 2] = b
    if (alpha !== undefined) this.data[o + 3] = alpha
    this.mark(x, y)
  }

  /** Smoothly read colour at a pixel position; `original` ignores what the current stroke has painted. */
  sample (x: number, y: number, out: number[], original = false): number[] {
    const W = this.width; const H = this.height
    const x0 = Math.floor(x); const y0 = Math.floor(y); const fx = x - x0; const fy = y - y0
    out[0] = out[1] = out[2] = 0
    for (let j = 0; j < 2; j++) {
      for (let i = 0; i < 2; i++) {
        const w = (i === 0 ? 1 - fx : fx) * (j === 0 ? 1 - fy : fy)
        if (w === 0) continue
        const px = ((x0 + i) % W + W) % W; const py = ((y0 + j) % H + H) % H
        const t = original ? this.tiles.get(Math.floor(py / TILE) * 65536 + Math.floor(px / TILE)) : undefined
        const from = t !== undefined ? t.before : this.data
        const o = t !== undefined ? ((py - t.y) * t.w + px - t.x) * 4 : (py * W + px) * 4
        out[0] += from[o] * w; out[1] += from[o + 1] * w; out[2] += from[o + 2] * w
      }
    }
    return out
  }

  /** Ends the step: what changed since the last one. */
  takeChanges (): TileChange[] {
    const out = [...this.tiles.values()].map(t => ({ x: t.x, y: t.y, w: t.w, h: t.h, before: t.before, after: this.read(t.x, t.y, t.w, t.h) }))
      .filter(c => c.after.some((v, i) => v !== c.before[i]))
    this.tiles.clear()
    return out
  }

  put (c: TileChange, which: 'before' | 'after'): void {
    for (let y = 0; y < c.h; y++) this.data.set(c[which].subarray(y * c.w * 4, (y + 1) * c.w * 4), ((c.y + y) * this.width + c.x) * 4)
    this.mark(c.x, c.y); this.mark(c.x + c.w - 1, c.y + c.h - 1)
  }

  private read (x: number, y: number, w: number, h: number): Uint8ClampedArray {
    const out = new Uint8ClampedArray(w * h * 4)
    for (let j = 0; j < h; j++) out.set(this.data.subarray(((y + j) * this.width + x) * 4, ((y + j) * this.width + x + w) * 4), j * w * 4)
    return out
  }
}
