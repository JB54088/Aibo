import init, { ModelBuilder, open_mesh } from '../../../../generated/wasm/aier_core.js'
import { bindTeeth } from '../teeth'
import { registeredFinish } from '../geometry/range'
import { preparePrintPreview } from '../geometry/printPreview'
import type { Request, Reply, Geometry, Report, Scan } from '../types'
import { colorMapper, readAppearance } from '../../../lib/scanAppearance'

let builder: ModelBuilder | undefined
let mapColors: ReturnType<typeof colorMapper> | undefined
let key = '', cachedReport = ''
let approved = false, preparationVertices = 0
let teethWarning: string | undefined
let baseBytes: Uint8Array | undefined, dieBytes: Uint8Array | undefined
const ready = init()

function send(message: Reply, bedHeight = 6) {
  if (message.action === 'build') {
    preparePrintPreview(message.geometry,bedHeight,!!message.report.cells)
    if (message.die) preparePrintPreview(message.die,bedHeight)
  }
  // The coloured original and neutral print are independent layers.
  if (message.action === 'open' && mapColors) {
    const transform = message.info.sourceToScan
    try {
      const colors = transform && mapColors(message.geometry.positions,transform)
      if (colors) message.geometry.colors = colors
    } catch {
      // An optional preview attribute must not invalidate an audited solid.
      mapColors = undefined
    }
    if (!message.geometry.colors) message.info.colorWarning = '口扫颜色无法与网格对齐'
  }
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
  let baseReady = false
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
      mapColors = undefined
      let raw = new Uint8Array(data.bytes) as Uint8Array
      const edit = data.preparation
      preparationVertices = 0
      if (data.sample && edit) {
        const { applySamplePreparation } = await import('../preparationSync')
        raw = applySamplePreparation(raw,edit)
      }
      const scan = data.sample
        ? (await import('../geometry/sample')).continuousSample(raw, data.sample === 'upper', data.sampleFocus)
        : raw
      builder = edit && !data.sample
        ? ModelBuilder.with_preparation(scan, data.kind, edit.ids, edit.before, edit.after, edit.vertexCount, edit.triangleCount)
        : new ModelBuilder(scan, data.kind)
      preparationVertices = edit?.ids.length ?? 0
      const info: Scan = JSON.parse(builder.details())
      teethWarning = await bindTeeth(builder,data.teeth,open_mesh)
      if (teethWarning) info.teethWarning = teethWarning
      if (data.kind === 'ply' && !data.sample) {
        const { cloud, warning } = await readAppearance(scan,data.texture)
        if (cloud) {
          mapColors = colorMapper(cloud)
          info.colorSource = cloud.kind
        }
        info.colorWarning = warning
      }
      send({ id, action, info, geometry: read(builder) })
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
      if (teethWarning) report.teethWarning = teethWarning
      const geometry = read(builder)
      // True only after the current scan, orientation and trim have passed
      // the Rust solid audit. Never recover using an older worker result.
      baseReady = true
      if (preparationVertices) report.preparationVertices = preparationVertices
      const settings = options && registeredFinish(options, report.toScan)
      if (settings && (settings.mode !== 'solid' || settings.extra || settings.planes?.length)) {
        const { finish } = await import('../geometry/finish')
        const { base, insert } = await finish(builder, geometry, settings, params.height ?? 6, report)
        baseBytes = base.bytes
        dieBytes = insert?.bytes
        // Overlay the input curve on the independent die only, never on the STL.
        if (insert && settings.margin) insert.geometry.boundary = new Float32Array(settings.margin)
        send({ id, action, report, geometry: base.geometry, die: insert?.geometry }, params.height)
      } else {
        send({ id, action, report, geometry }, params.height)
      }
      approved = true
    } else {
      if (!approved || (data.die && !dieBytes)) throw Error('请先完成实体质量检查')
      const bytes = data.die ? dieBytes!.slice() : baseBytes?.slice() ?? builder.stl()
      send({ id, action, bytes: bytes.buffer instanceof ArrayBuffer ? bytes as Uint8Array<ArrayBuffer> : bytes.slice() })
    }
  } catch (e) {
    send({ id, action: 'error', error: String(e), baseReady })
  }
}
