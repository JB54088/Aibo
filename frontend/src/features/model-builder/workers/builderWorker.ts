import init, { ModelBuilder } from '../../../../generated/wasm/aier_core.js'
import { registeredFinish } from '../geometry/range'
import type { Request, Reply, Geometry, Report, Scan } from '../types'
import { colorMapper, readAppearance } from '../../../lib/scanAppearance'

let builder: ModelBuilder | undefined
let mapColors: ReturnType<typeof colorMapper> | undefined
let key = '', cachedReport = ''
let approved = false, preparationVertices = 0
let baseBytes: Uint8Array | undefined, dieBytes: Uint8Array | undefined
const ready = init()
// A flat end cap has a sharp crease. Sharing its normals with the side wall
// makes the long cap triangles look like vertical stripes. Duplicate only
// preview attributes on the crease, never the welded manufacturing mesh.
function creaseFloor(part: Geometry) {
  const { positions, indices } = part
  const bed = new Map<number, number>()
  for (let i=0; i<indices.length; i+=3) {
    if (positions[3*indices[i]+2] || positions[3*indices[i+1]+2] || positions[3*indices[i+2]+2]) continue
    for (let j=i; j<i+3; j++) {
      const k = indices[j]
      if (!bed.has(k)) bed.set(k, positions.length/3 + bed.size)
      indices[j] = bed.get(k)!
    }
  }
  if (!bed.size) return
  const points = new Float32Array(positions.length + bed.size * 3)
  points.set(positions)
  for (const [from,to] of bed) points.set(positions.subarray(3*from, 3*from+3),3*to)
  part.positions = points
  part.floorSources = Uint32Array.from(bed.keys())
}

function send(message: Reply) {
  // Match indexed BufferGeometry's area-weighted normals off the UI thread.
  // Transfer with the preview, leaving the export and the source scan untouched.
  if (message.action === 'build') {
    for (const part of [message.geometry, message.die]) {
      if (!part) continue
      creaseFloor(part)
      const { positions: p, indices } = part
      const n = new Float32Array(p.length)
      for (let i = 0; i < indices.length; i += 3) {
        const a = 3 * indices[i], b = 3 * indices[i+1], c = 3 * indices[i+2]
        const x = p[c]-p[b], y = p[c+1]-p[b+1], z = p[c+2]-p[b+2]
        const u = p[a]-p[b], v = p[a+1]-p[b+1], w = p[a+2]-p[b+2]
        const nx = y*w-z*v, ny = z*u-x*w, nz = x*v-y*u
        for (let j = i; j < i+3; ++j) {
          const k = 3 * indices[j]
          n[k] += nx
          n[k+1] += ny
          n[k+2] += nz
        }
      }
      for (let i = 0; i < n.length; i += 3) {
        const length = Math.hypot(n[i], n[i+1], n[i+2]) || 1
        n[i] /= length
        n[i+1] /= length
        n[i+2] /= length
      }
      part.normals = n
    }
  }
  if ('geometry' in message && mapColors) {
    const transform = message.action === 'open' ? message.info.sourceToScan : message.report.toScan
    try {
      const colors = transform && mapColors(message.geometry.positions,transform)
      if (colors) message.geometry.colors = colors
    } catch {
      // An optional preview attribute must not invalidate an audited solid.
      mapColors = undefined
    }
    if (!message.geometry.colors && message.action === 'open') message.info.colorWarning = '口扫颜色无法与网格对齐'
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
    send({ id, action: 'error', error: String(e), baseReady })
  }
}
