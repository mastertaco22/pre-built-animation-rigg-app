import type { Mesh } from 'three'
import type { RigData } from '../rig/types'
import { computeSkin, type SkinRequest, type SkinResponse } from './autoSkin'

export function skinRequestFromMeshes (meshes: Mesh[], rig: RigData, useVisibility = true): SkinRequest {
  return {
    meshes: meshes.map(m => {
      const g = m.geometry
      const pos = g.getAttribute('position')
      const positions = new Float32Array(pos.count * 3)
      for (let i = 0; i < pos.count; i++) {
        positions[i * 3] = pos.getX(i); positions[i * 3 + 1] = pos.getY(i); positions[i * 3 + 2] = pos.getZ(i)
      }
      const index = g.index !== null ? Uint32Array.from(g.index.array as ArrayLike<number>) : null
      return { positions, index }
    }),
    bones: rig.bones.map(b => ({ head: b.head, tail: b.tail, deform: b.deform })),
    useVisibility
  }
}

/**
 * Runs automatic skinning in a Web Worker so the interface stays responsive.
 * Falls back to the main thread where workers are unavailable (tests, old browsers).
 */
export async function computeSkinAsync (req: SkinRequest, onProgress?: (fraction: number, label: string) => void): Promise<SkinResponse> {
  if (typeof Worker === 'undefined') return computeSkin(req, onProgress)
  return await new Promise<SkinResponse>((resolve, reject) => {
    const worker = new Worker(new URL('./skin.worker.ts', import.meta.url), { type: 'module' })
    worker.onmessage = (ev: MessageEvent) => {
      const msg = ev.data
      if (msg.type === 'progress') onProgress?.(msg.fraction, msg.label)
      else if (msg.type === 'done') { worker.terminate(); resolve(msg.result as SkinResponse) } else if (msg.type === 'error') { worker.terminate(); reject(new Error(msg.message)) }
    }
    worker.onerror = (e) => {
      worker.terminate()
      // Some environments block module workers; run on the main thread instead.
      try { resolve(computeSkin(req, onProgress)) } catch (err) { reject(err instanceof Error ? err : new Error(String(e.message))) }
    }
    worker.postMessage(req)
  })
}
