// Coordinates are in the original intraoral scan frame. No camera, crown,
// printing orientation or nearest-surface search enters the correspondence.
type Mesh = { positions: Float32Array; indices: Uint32Array }
type Source = { vertexCount: number; triangleCount: number }
export type PreparationDelta = Source & {
  source: number
  ids: Uint32Array
  before: Float32Array
  after: Float32Array
}

export function preparationSync(scan: Mesh & { labels?: Uint32Array }, focus: Mesh, component: number,
  patchFaces: Uint32Array | undefined, sources: Source[], originalPositions?: Float32Array): PreparationDelta | undefined {
  const count = focus.positions.length / 3, total = scan.positions.length / 3
  const indices = scan.indices, labels = scan.labels
  if (!Number.isInteger(count) || count === 0 || count > total ||
      !focus.indices.length || focus.indices.length % 3 || indices.length % 3 ||
      (originalPositions && originalPositions.length !== focus.positions.length) ||
      (labels && labels.length !== total) || (patchFaces && patchFaces.length * 3 !== focus.indices.length) ||
      sources.some(s => !Number.isInteger(s.vertexCount) || s.vertexCount <= 0 ||
        !Number.isInteger(s.triangleCount) || s.triangleCount <= 0) ||
      sources.reduce((n,s) => n+s.vertexCount,0) !== total ||
      sources.reduce((n,s) => n+s.triangleCount*3,0) !== indices.length)
    throw Error('预备体与整颌网格的尺寸或拓扑不一致，请重新定位目标牙')

  // extract_patch uses the requested face order. split_components preserves
  // input face order within each component. Verify every corner, not just
  // the first occurrence of a vertex, and require a one-to-one mapping.
  const sourceIds = new Int32Array(count).fill(-1)
  const used = new Uint8Array(total)
  let corner = 0, source = -1, start = 0, end = 0, firstFace = 0, lastFace = 0
  function mapFace(face: number) {
    if (face >= indices.length/3 || corner+3 > focus.indices.length)
      throw Error('预备体与整颌网格的三角面不匹配')
    if (source < 0) {
      while (lastFace <= face) {
        start = end
        firstFace = lastFace
        const part = sources[++source]
        end += part.vertexCount
        lastFace += part.triangleCount
      }
    }
    if (face < firstFace || face >= lastFace) throw Error('预备体跨越多个口扫文件，请重新定位')
    for (let k=0; k<3; k++) {
      const id = indices[face*3+k], local = focus.indices[corner++]
      if (id < start || id >= end || local >= count) throw Error('预备体顶点与来源文件不匹配')
      if (sourceIds[local] === -1) {
        if (used[id]) throw Error('预备体存在重复顶点映射')
        used[id] = 1
        sourceIds[local] = id
      } else if (sourceIds[local] !== id) throw Error('预备体顶点对应关系不一致')
    }
  }
  if (patchFaces) {
    for (const face of patchFaces) mapFace(face)
  } else {
    for (let i=0; i<indices.length; i+=3)
      if ((labels?.[indices[i]] ?? 0) === component) mapFace(i/3)
  }
  if (corner !== focus.indices.length) throw Error('预备体分片与原始网格不一致')

  const ids: number[] = [], before: number[] = [], after: number[] = []
  for (let v=0; v<count; v++) {
    const id = sourceIds[v]
    if (id < 0) throw Error('预备体包含未对应的顶点')
    const i = 3*id, j = 3*v
    let changed = false
    for (let k=0; k<3; k++) {
      const a = scan.positions[i+k], b = focus.positions[j+k]
      if (!Number.isFinite(a) || !Number.isFinite(b)) throw Error('预备体坐标无效')
      if (originalPositions && originalPositions[j+k] !== a)
        throw Error('预备体原始坐标与当前网格不匹配，请重新定位')
      if (a !== b) changed = true
    }
    if (!changed) continue
    ids.push(id-start)
    before.push(scan.positions[i],scan.positions[i+1],scan.positions[i+2])
    after.push(focus.positions[j],focus.positions[j+1],focus.positions[j+2])
  }
  if (!ids.length) return
  const { vertexCount, triangleCount } = sources[source]
  return { source, vertexCount, triangleCount, ids:Uint32Array.from(ids),
    before:Float32Array.from(before), after:Float32Array.from(after) }
}

// The demo consists of overlapping shells. Apply changes to a private copy
// of its fixed-format PLY before continuousSample rasterises the envelope.
// Patient scans always go through ModelBuilder.with_preparation instead.
export function applySamplePreparation(bytes: Uint8Array, delta: PreparationDelta): Uint8Array {
  const { ids, before, after, vertexCount, triangleCount } = delta
  const header = new TextEncoder().encode(
    'ply\nformat binary_little_endian 1.0\ncomment DentCraft\nelement vertex '+vertexCount+
    '\nproperty float x\nproperty float y\nproperty float z\nelement face '+triangleCount+
    '\nproperty list uchar int vertex_indices\nend_header\n')
  if (bytes.length !== header.length+12*vertexCount+13*triangleCount || header.some((v,i)=>bytes[i]!==v) ||
      ids.length === 0 || ids.length*3 !== before.length || before.length !== after.length)
    throw Error('预备体与内置示例的原始网格不匹配')
  const result = new Uint8Array(bytes)
  const view = new DataView(result.buffer)
  const seen = new Set<number>()
  for (let i=0; i<ids.length; i++) {
    const id = ids[i]
    if (id >= vertexCount || seen.has(id)) throw Error('示例预备体顶点编号无效')
    seen.add(id)
    for (let k=0; k<3; k++) {
      const pos = header.length+12*id+4*k, v = after[3*i+k]
      if (view.getFloat32(pos,true) !== before[3*i+k] || !Number.isFinite(v))
        throw Error('示例预备体坐标不匹配，请重新定位')
      view.setFloat32(pos,v,true)
    }
  }
  return result
}
