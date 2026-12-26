import { describe, expect, it } from 'vitest'
import { fillFromSurroundings } from '../../src/ui/fill'

function image (w: number, h: number, at: (x: number, y: number) => [number, number, number, number]): Uint8ClampedArray {
  const d = new Uint8ClampedArray(w * h * 4)
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) d.set(at(x, y), (y * w + x) * 4)
  return d
}

describe('fillFromSurroundings (touch-up Fill brush)', () => {
  it('fills a patch inside a plain body with the body colour', () => {
    const w = 64; const h = 64
    const d = image(w, h, (x, y) => (x > 20 && x < 40 && y > 20 && y < 40 ? [255, 255, 255, 255] : [200, 40, 30, 255]))
    const mask = new Uint8Array(w * h)
    for (let y = 18; y < 42; y++) for (let x = 18; x < 42; x++) mask[y * w + x] = 1
    expect(fillFromSurroundings(d, w, h, mask)).toBe(24 * 24)
    const i = (30 * w + 30) * 4
    expect([d[i], d[i + 1], d[i + 2], d[i + 3]]).toEqual([200, 40, 30, 255])
  })
  it('takes colours from the subject, not the transparent background', () => {
    const w = 64; const h = 64
    const d = image(w, h, (_x, y) => (y < 32 ? [30, 160, 60, 255] : [255, 255, 255, 0]))
    const mask = new Uint8Array(w * h)
    for (let y = 28; y < 40; y++) for (let x = 10; x < 50; x++) mask[y * w + x] = 1
    fillFromSurroundings(d, w, h, mask)
    const i = (38 * w + 30) * 4
    expect([d[i], d[i + 1], d[i + 2], d[i + 3]]).toEqual([30, 160, 60, 255])
    const outside = (50 * w + 30) * 4
    expect(d[outside + 3]).toBe(0)
  })
  it('blends between two colours across the gap and changes nothing without a mask', () => {
    const w = 64; const h = 8
    const d = image(w, h, x => (x < 32 ? [0, 0, 0, 255] : [200, 200, 200, 255]))
    const before = d.slice()
    expect(fillFromSurroundings(d, w, h, new Uint8Array(w * h))).toBe(0)
    expect(d).toEqual(before)
    const mask = new Uint8Array(w * h)
    for (let y = 0; y < h; y++) for (let x = 24; x < 40; x++) mask[y * w + x] = 1
    fillFromSurroundings(d, w, h, mask)
    const left = d[(4 * w + 25) * 4]; const mid = d[(4 * w + 32) * 4]; const right = d[(4 * w + 38) * 4]
    expect(left).toBeLessThan(mid)
    expect(mid).toBeLessThan(right)
  })
})
