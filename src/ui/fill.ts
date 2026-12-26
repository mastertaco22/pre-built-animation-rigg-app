/**
 * Fills masked pixels from the subject's pixels around them, for the touch-up "Fill" brush
 * (painting over the stump of an erased leg, a white patch, a seam). Pull-push: the known pixels
 * are averaged down an image pyramid, and each masked pixel takes the smooth blend of the levels
 * above it. Transparent pixels (background) do not count as known, so a fill next to the
 * background takes the subject's colours, not the background's.
 */
export function fillFromSurroundings (data: Uint8ClampedArray, w: number, h: number, mask: Uint8Array): number {
  interface Level { w: number, h: number, c: Float32Array, wt: Float32Array }
  const n = w * h
  const base: Level = { w, h, c: new Float32Array(n * 3), wt: new Float32Array(n) }
  let known = 0
  for (let i = 0; i < n; i++) {
    if (mask[i] === 0 && data[i * 4 + 3] > 127) {
      base.wt[i] = 1
      base.c[i * 3] = data[i * 4]; base.c[i * 3 + 1] = data[i * 4 + 1]; base.c[i * 3 + 2] = data[i * 4 + 2]
      known++
    }
  }
  let filled = 0
  for (let i = 0; i < n; i++) if (mask[i] !== 0) filled++
  if (known === 0 || filled === 0) return 0

  // Pull: average known colours down to 1 x 1; weights are capped at 1.
  const levels: Level[] = [base]
  while (levels[levels.length - 1].w > 1 || levels[levels.length - 1].h > 1) {
    const a = levels[levels.length - 1]
    const lw = Math.max(1, Math.ceil(a.w / 2))
    const lh = Math.max(1, Math.ceil(a.h / 2))
    const b: Level = { w: lw, h: lh, c: new Float32Array(lw * lh * 3), wt: new Float32Array(lw * lh) }
    for (let y = 0; y < lh; y++) {
      for (let x = 0; x < lw; x++) {
        let sw = 0; let r = 0; let g = 0; let bl = 0
        for (let dy = 0; dy < 2; dy++) {
          for (let dx = 0; dx < 2; dx++) {
            const sx = x * 2 + dx; const sy = y * 2 + dy
            if (sx >= a.w || sy >= a.h) continue
            const j = sy * a.w + sx
            const wt = a.wt[j]
            sw += wt; r += a.c[j * 3] * wt; g += a.c[j * 3 + 1] * wt; bl += a.c[j * 3 + 2] * wt
          }
        }
        const k = y * lw + x
        if (sw > 0) { b.c[k * 3] = r / sw; b.c[k * 3 + 1] = g / sw; b.c[k * 3 + 2] = bl / sw }
        b.wt[k] = Math.min(1, sw)
      }
    }
    levels.push(b)
  }
  // Push: each level's gaps take the (bilinear) colour of the level above.
  for (let li = levels.length - 2; li >= 0; li--) {
    const a = levels[li]; const p = levels[li + 1]
    for (let y = 0; y < a.h; y++) {
      for (let x = 0; x < a.w; x++) {
        const k = y * a.w + x
        const wt = a.wt[k]
        if (wt >= 1) continue
        const px = Math.min(p.w - 1, Math.max(0, (x + 0.5) / 2 - 0.5))
        const py = Math.min(p.h - 1, Math.max(0, (y + 0.5) / 2 - 0.5))
        const x0 = Math.floor(px); const y0 = Math.floor(py)
        const x1 = Math.min(p.w - 1, x0 + 1); const y1 = Math.min(p.h - 1, y0 + 1)
        const fx = px - x0; const fy = py - y0
        for (let ch = 0; ch < 3; ch++) {
          const v = (p.c[(y0 * p.w + x0) * 3 + ch] * (1 - fx) + p.c[(y0 * p.w + x1) * 3 + ch] * fx) * (1 - fy) +
                    (p.c[(y1 * p.w + x0) * 3 + ch] * (1 - fx) + p.c[(y1 * p.w + x1) * 3 + ch] * fx) * fy
          a.c[k * 3 + ch] = a.c[k * 3 + ch] * wt + v * (1 - wt)
        }
        a.wt[k] = 1
      }
    }
  }
  for (let i = 0; i < n; i++) {
    if (mask[i] === 0) continue
    data[i * 4] = Math.round(base.c[i * 3]); data[i * 4 + 1] = Math.round(base.c[i * 3 + 1]); data[i * 4 + 2] = Math.round(base.c[i * 3 + 2])
    data[i * 4 + 3] = 255
  }
  return filled
}
