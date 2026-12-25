/// <reference types="vite/client" />
import Module from 'manifold-3d'
import url from 'manifold-3d/manifold.wasm?url'
import { prepareFit, type FitPose, type FitState, type FitTarget } from '../geometry/crownFit'

export type FitRequest = FitPose & { id: number; revision: number; target?: FitTarget }
export type FitReply = FitState & { id: number }

const ready = Module({ locateFile: () => new URL(url,import.meta.url).href })
  .then(lib => { lib.setup(); return lib })
let active: { revision: number; geometry: ReturnType<typeof prepareFit> } | undefined

self.onmessage = async ({ data }: MessageEvent<FitRequest>) => {
  const { id, revision, target } = data
  try {
    const lib = await ready
    if (target) {
      active?.geometry.dispose()
      active = undefined
      active = { revision, geometry:prepareFit(lib,target) }
    }
    if (!active || active.revision !== revision) throw Error('牙模版本不匹配，请重新核查')
    const report = active.geometry.check(data)
    const buffers = new Set<ArrayBufferLike>()
    for (const mesh of [report.motion?.crown, report.jaw.mesh, report.die?.mesh]) {
      if (!mesh) continue
      buffers.add(mesh.positions.buffer)
      buffers.add(mesh.indices.buffer)
    }
    self.postMessage({id,report} satisfies FitReply, {transfer:[...buffers].filter(b => b instanceof ArrayBuffer)})
  } catch (e) {
    self.postMessage({id,error:e instanceof Error ? e.message : String(e)} satisfies FitReply)
  }
}
