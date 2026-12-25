/// <reference types="vite/client" />
import Module from 'manifold-3d'
import url from 'manifold-3d/manifold.wasm?url'
import { crownFit, type FitInput } from './crownFit'

self.onmessage = async ({ data }: MessageEvent<FitInput>) => {
  try {
    const lib = await Module({ locateFile: () => new URL(url,import.meta.url).href })
    lib.setup()
    const report = crownFit(lib,data)
    self.postMessage({report})
  } catch (e) {
    self.postMessage({error:e instanceof Error ? e.message : String(e)})
  }
}
