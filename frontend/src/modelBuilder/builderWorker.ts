import init, { ModelBuilder } from '../wasm/aier_core.js'
import type { Request, Reply, Geometry, Report } from './types'

let builder: ModelBuilder | undefined
let key = '', cachedReport = ''
let approved = false
let baseBytes: Uint8Array | undefined, dieBytes: Uint8Array | undefined
const ready = init()
function send(message: Reply) {
  const buffers = 'geometry' in message ? Object.values(message.geometry).map(a => a.buffer)
    : 'bytes' in message ? [message.bytes.buffer] : []
  if ('die' in message && message.die) buffers.push(...Object.values(message.die).map(a => a.buffer))
  self.postMessage(message, { transfer: buffers })
}
function read(builder: ModelBuilder): Geometry {
  return {
    positions: builder.positions(), indices: builder.indices(),
    handles: builder.handles(), boundary: builder.boundary(),
  }
}
self.onmessage = async ({ data }: MessageEvent<Request>) => {
  const { id, action } = data
  if (action !== 'export') {
    approved = false
    baseBytes = dieBytes = undefined
  }
  try {
    await ready
    if (action === 'open') {
      key = ''
      builder?.free()
      builder = undefined
      builder = new ModelBuilder(new Uint8Array(data.bytes), data.kind)
      send({ id, action, info: JSON.parse(builder.details()), geometry: read(builder) })
      return
    }
    if (!builder) throw Error('请先导入口扫文件')
    if (action === 'build') {
      const { finish: options, ...params } = data.settings
      const next = JSON.stringify(params)
      if (key !== next) {
        key = ''
        cachedReport = builder.generate(next)
        key = next
      }
      const report: Report = JSON.parse(cachedReport)
      const geometry = read(builder)
      if (options && options.mode !== 'solid') {
        const { finish } = await import('./finish')
        const { base, insert } = await finish(builder, geometry, options, params.height ?? 6, report)
        baseBytes = base.bytes
        dieBytes = insert?.bytes
        send({ id, action, report, geometry: base.geometry, die: insert?.geometry })
      } else {
        send({ id, action, report, geometry })
      }
      approved = true
    } else {
      if (!approved || (data.die && !dieBytes)) throw Error('请先完成实体质量检查')
      const bytes = data.die ? dieBytes!.slice() : baseBytes?.slice() ?? builder.stl()
      send({ id, action, bytes: bytes.buffer instanceof ArrayBuffer ? bytes as Uint8Array<ArrayBuffer> : bytes.slice() })
    }
  } catch (e) {
    send({ id, action: 'error', error: String(e) })
  }
}
