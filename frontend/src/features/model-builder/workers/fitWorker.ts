/// <reference types="vite/client" />
import Module from 'manifold-3d'
import url from 'manifold-3d/manifold.wasm?url'
import { crownFit, type FitInput } from '../geometry/crownFit'

self.onmessage = async ({ data }: MessageEvent<FitInput>) => {
  try {
    const lib = await Module({ locateFile: () => new URL(url,import.meta.url).href })
    lib.setup()
    const report = crownFit(lib,data)
    const buffers = new Set<ArrayBufferLike>()
    for (const mesh of [report.motion?.crown, report.jaw.mesh, report.die?.mesh]) {
      if (!mesh) continue
      buffers.add(mesh.positions.buffer)
      buffers.add(mesh.indices.buffer)
    }
    self.postMessage({report}, {transfer:[...buffers].filter(b => b instanceof ArrayBuffer)})
  } catch (e) {
    self.postMessage({error:e instanceof Error ? e.message : String(e)})
  }
}
