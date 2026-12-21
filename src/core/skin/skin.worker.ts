/// <reference lib="webworker" />
import { computeSkin, type SkinRequest } from './autoSkin'

self.onmessage = (ev: MessageEvent<SkinRequest>) => {
  try {
    const res = computeSkin(ev.data, (fraction, label) => {
      self.postMessage({ type: 'progress', fraction, label })
    })
    const transfer: ArrayBuffer[] = []
    res.perMesh.forEach(m => { transfer.push(m.indices.buffer as ArrayBuffer, m.weights.buffer as ArrayBuffer) })
    self.postMessage({ type: 'done', result: res }, { transfer })
  } catch (err) {
    self.postMessage({ type: 'error', message: err instanceof Error ? err.message : String(err) })
  }
}
