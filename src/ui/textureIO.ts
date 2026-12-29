import { Texture } from 'three'
import type { TextureIO } from '../core/edit/EditSession'
import type { Pixels, TextureLayer } from '../core/edit/TextureLayer'

function canvasOf (w: number, h: number): { canvas: HTMLCanvasElement, ctx: CanvasRenderingContext2D } {
  const canvas = document.createElement('canvas')
  canvas.width = w; canvas.height = h
  return { canvas, ctx: canvas.getContext('2d', { willReadFrequently: true })! }
}

export function readImage (img: CanvasImageSource, w: number, h: number): Pixels {
  const { ctx } = canvasOf(w, h)
  ctx.drawImage(img, 0, 0, w, h)
  return { data: ctx.getImageData(0, 0, w, h).data, width: w, height: h }
}

/** The editor's pictures live on canvases: the 3D view shows them and the GLB writer saves them. */
export const canvasIO: TextureIO = {
  read: t => {
    const img = t.image as any
    if (img == null || !(img.width > 0) || (t as any).isCompressedTexture === true) return null
    if (img.data !== undefined) { // plain pixels (TGA)
      return img.data.length === img.width * img.height * 4 && img.data.BYTES_PER_ELEMENT === 1 ? { data: new Uint8ClampedArray(img.data), width: img.width, height: img.height } : null
    }
    try { return readImage(img, img.width, img.height) } catch { return null }
  },
  adopt: (pixels, textures) => {
    const { canvas, ctx } = canvasOf(pixels.width, pixels.height)
    ctx.putImageData(new ImageData(pixels.data as Uint8ClampedArray<ArrayBuffer>, pixels.width, pixels.height), 0, 0)
    let first: Texture | null = null
    const next = textures.map(old => {
      const t = new Texture().copy(old)
      if (first === null) { t.source = new Texture(canvas).source; first = t } else t.source = first.source
      t.userData = { ...old.userData }
      delete t.userData.mimeType // saved as PNG, so that nothing is lost by packing it again
      t.needsUpdate = true
      return t
    })
    textures.forEach(t => t.dispose())
    return next
  },
  show: (layer: TextureLayer, t) => {
    const d = layer.dirty
    if (d === null) return
    const ctx = (t.image as HTMLCanvasElement).getContext('2d')!
    ctx.putImageData(new ImageData(layer.data as Uint8ClampedArray<ArrayBuffer>, layer.width, layer.height), 0, 0, d[0], d[1], d[2] - d[0], d[3] - d[1])
  }
}
