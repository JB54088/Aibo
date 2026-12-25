import init, { ModelBuilder } from '../../../../generated/wasm/aier_core.js'
import type { ScanCheck } from '../scanPreflight'

self.onmessage = async ({ data: files }: MessageEvent<File[]>) => {
  try {
    await init()
    const checks: ScanCheck[] = []
    // Read one arch at a time; the UI retains the original File objects.
    for (const file of files) {
      const kind = file.name.split('.').pop()!.toLowerCase()
      const bytes = new Uint8Array(await file.arrayBuffer())
      checks.push(JSON.parse(ModelBuilder.preflight(bytes, kind)))
    }
    self.postMessage(checks)
  } catch {
    self.postMessage(null)
  }
}
