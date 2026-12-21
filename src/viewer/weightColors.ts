import { Color } from 'three'
import type { SkinData } from '../core/rig/creature'

/** Heat-map color for a weight in [0,1]: dark blue -> cyan -> green -> yellow -> red. */
export function heat (w: number, out: Color): Color {
  const stops: Array<[number, number, number, number]> = [
    [0, 0.08, 0.06, 0.22], [0.01, 0.05, 0.15, 0.55], [0.25, 0.0, 0.65, 0.85], [0.5, 0.2, 0.85, 0.3], [0.75, 0.98, 0.85, 0.15], [1, 0.95, 0.15, 0.1]
  ]
  if (w <= 0) return out.setRGB(stops[0][1], stops[0][2], stops[0][3])
  for (let i = 1; i < stops.length; i++) {
    if (w <= stops[i][0]) {
      const a = stops[i - 1]; const b = stops[i]
      const t = (w - a[0]) / (b[0] - a[0])
      return out.setRGB(a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t, a[3] + (b[3] - a[3]) * t)
    }
  }
  return out.setRGB(0.95, 0.15, 0.1)
}

/** Distinct color per bone index for the "all bones" weight view. */
export function boneHue (i: number, out: Color): Color {
  return out.setHSL(((i * 0.61803398875) % 1), 0.75, 0.55)
}

/**
 * Vertex colors for weight visualization. With a bone selected, shows that bone's influence as a
 * heat map; otherwise blends a distinct color per bone so every bone's region is visible.
 */
export function weightColors (skin: SkinData, bone: number | null): Float32Array {
  const n = skin.weights.length / 4
  const out = new Float32Array(n * 3)
  const c = new Color()
  for (let v = 0; v < n; v++) {
    let r = 0; let g = 0; let b = 0
    if (bone !== null) {
      let w = 0
      for (let s = 0; s < 4; s++) if (skin.indices[v * 4 + s] === bone) w += skin.weights[v * 4 + s]
      heat(w, c); r = c.r; g = c.g; b = c.b
    } else {
      for (let s = 0; s < 4; s++) {
        const w = skin.weights[v * 4 + s]
        if (w <= 0) continue
        boneHue(skin.indices[v * 4 + s], c)
        r += c.r * w; g += c.g * w; b += c.b * w
      }
    }
    out[v * 3] = r; out[v * 3 + 1] = g; out[v * 3 + 2] = b
  }
  return out
}
