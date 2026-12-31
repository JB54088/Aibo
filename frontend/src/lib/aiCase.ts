import {scanDirectory, scanRole, scanTexture} from './scanSelection.ts'

export interface AiCase {
  scans: [File, File] // Upper then lower, both in original scanner coordinates.
  crown: File
  tooth?: number
  margin?: Float32Array
  axis?: [number, number, number]
  preparation?: File
  segments: {tooth: number; file: File}[]
  images: File[]
  skipped: number
}

async function readAxis(file: File): Promise<[number, number, number]> {
  if (file.size > 65536) throw Error('direction.txt 超出方向记录大小限制')
  const lines = (await file.text()).split(/\r?\n/).filter(s => /^\s*axis_i\s*:/i.test(s))
  const parts = lines[0]?.match(/^\s*axis_i\s*:\s*\[([^\]]*)\]\s*$/i)?.[1].split(',') ?? []
  const xyz = parts.map(s => s.trim() ? Number(s) : NaN)
  const length = Math.hypot(xyz[0], xyz[1], xyz[2])
  if (lines.length !== 1 || xyz.length !== 3 || !Number.isFinite(length) || length < 1e-8)
    throw Error('direction.txt 中缺少唯一有效的 axis_i 就位方向')
  return [xyz[0]/length, xyz[1]/length, xyz[2]/length]
}

// ex_line is a PLY line graph. The CAD mesh importer only handles faces.
// Parse bounded scalar rows here and keep the large surface files for WASM.
const widths: Record<string, number> = {
  char:1, uchar:1, int8:1, uint8:1, short:2, ushort:2, int16:2, uint16:2,
  int:4, uint:4, int32:4, uint32:4, float:4, float32:4, double:8, float64:8,
}

async function readMargin(file: File): Promise<Float32Array> {
  if (file.size > 4_000_000) throw Error('ex_line.ply 边缘线文件过大')
  const buffer = await file.arrayBuffer()
  const decoder = new TextDecoder('ascii')
  const header = decoder.decode(new Uint8Array(buffer, 0, Math.min(65536, buffer.byteLength)))
    .match(/^ply\r?\n[\s\S]*?\nend_header[ \t]*\r?\n/)?.[0]
  if (!header) throw Error('ex_line.ply 边缘线头无效')
  const blocks = header.split(/\r?\n/).map(s => s.trim().replace(/\s+/g, ' '))
    .filter(s => /^(format|element|property) /.test(s)).join('\n').split('\nelement ')
  const [format, vertices, edges] = blocks
  const ascii = format === 'format ascii 1.0'
  const little = format === 'format binary_little_endian 1.0'
  if (!ascii && !little && format !== 'format binary_big_endian 1.0') throw Error('ex_line.ply 编码不支持')
  const n = Number(vertices?.match(/^vertex (\d+)\n/)?.[1])
  if (blocks.length !== 3 || !n || n < 3 || n > 10000 || Number(edges?.match(/^edge (\d+)\n/)?.[1]) !== n)
    throw Error('ex_line.ply 需要一条带连边的完整闭合边缘线')
  const view = new DataView(buffer)
  const lines = ascii ? decoder.decode(new Uint8Array(buffer, header.length)).trim().split(/\r?\n/) : []
  let pos = header.length, line = 0
  const invalid = () => Error('ex_line.ply 边缘线数据缺失或格式无效')
  function readRows(block: string, columns: string[], consume: (index: number, row: number[]) => void) {
    const fields = block.split('\n').slice(1).map(row => row.split(' '))
    let stride = 0
    const offsets = fields.map(([,type,name]) => {
      if (!name || !Object.hasOwn(widths, type)) throw invalid()
      const start = stride
      stride += widths[type]
      return start
    })
    const selected = columns.map(name => {
      const i = fields.findIndex(f => f[2] === name)
      if (i < 0 || fields.filter(f => f[2] === name).length !== 1) throw invalid()
      return i
    })
    if (!ascii && pos + n*stride > buffer.byteLength) throw invalid()
    for (let j=0; j<n; j++) {
      const row = ascii ? lines[line++]?.trim().split(/\s+/) : undefined
      if (ascii && row?.length !== fields.length) throw invalid()
      const values = selected.map(i => {
        if (row) return Number(row[i])
        const type = fields[i][1], p = pos + offsets[i]
        switch (type) {
          case 'float': case 'float32': return view.getFloat32(p, little)
          case 'double': case 'float64': return view.getFloat64(p, little)
          case 'uchar': case 'uint8': return view.getUint8(p)
          case 'char': case 'int8': return view.getInt8(p)
          case 'short': case 'int16': return view.getInt16(p, little)
          case 'ushort': case 'uint16': return view.getUint16(p, little)
          case 'int': case 'int32': return view.getInt32(p, little)
          default: return view.getUint32(p, little)
        }
      })
      if (!values.every(Number.isFinite)) throw invalid()
      consume(j, values)
      pos += stride
    }
  }
  const points = new Float32Array(n*3)
  readRows(vertices, ['x','y','z'], (i, p) => points.set(p, i*3))
  if (!points.every(Number.isFinite)) throw invalid()
  const neighbors: number[][] = Array.from({length:n}, () => [])
  readRows(edges, ['vertex1','vertex2'], (_, [a,b]) => {
    if (!Number.isInteger(a) || !Number.isInteger(b) || !neighbors[a] || !neighbors[b] || a === b ||
        neighbors[a].includes(b) || neighbors[a].length >= 2 || neighbors[b].length >= 2)
      throw Error('ex_line.ply 边缘线存在分叉、重复边或错误连边')
    neighbors[a].unshift(b)
    neighbors[b].push(a)
  })
  if (ascii ? line !== lines.length : pos !== buffer.byteLength) throw invalid()
  // PLY edge order is independent of vertex order. Do not bridge a gap by
  // assuming vertices i and i+1 are adjacent, or close two separate loops.
  const path = new Float32Array(points.length)
  const visited = new Set<string>()
  const normal = [0,0,0]
  let prev = -1, current = 0
  for (let j=0; j<n; j++) {
    const point = points.subarray(3*current, 3*current+3)
    const key = point.join(',')
    if (visited.has(key)) throw Error('ex_line.ply 边缘线存在重合点或多个独立环')
    visited.add(key)
    path.set(point, j*3)
    // Vector area of the ordered ring, with the first vertex as origin.
    // Reject straight or cancelling loops even if every vertex has degree two.
    if (j >= 2) for (let k=0; k<3; k++) {
      const u = (k+1)%3, v = (k+2)%3
      normal[k] += (points[3*prev+u]-points[u])*(point[v]-points[v]) -
        (points[3*prev+v]-points[v])*(point[u]-points[u])
    }
    const [a,b] = neighbors[current]
    const next = a === prev ? b : a
    prev = current
    current = next
  }
  if (current !== 0) throw Error('ex_line.ply 边缘线未闭合')
  if (Math.hypot(...normal) < 1e-8) throw Error('ex_line.ply 边缘线面积退化，请核对闭环')
  return path
}

// The filename of a segmented tooth is not a request for a restoration.
// Only the dedicated target box or an explicitly numbered final crown supplies FDI.
const finalCrown = /^(?:(\d+)[_. -])?(?:(?:tooth|final)[_. -]crown|crown[_. -]final)(?:[_. -](\d+))?\.stl$/i
const targetBox = /^label_(\d+)_oriented_bbox\.ply$/i
const segment = /^label_(\d+)\.ply$/i
const sidecar = /^(?:ex_line\.ply|direction\.txt|diemesh\.ply|prepared\.ply)$/i
const fdi = (s: string) => {
  if (!/^[1-4][1-8]$/.test(s)) throw Error('AI 病例牙位编号无效，请核对 FDI 牙号')
  return Number(s)
}

/** Select one registered AI case. No signature means the ordinary single
 * crown or manually selected three-file workflow remains in charge. */
export async function readAiCase(entries: File[]): Promise<AiCase | undefined> {
  if (entries.length < 2) return
  const candidates = entries.filter(f => finalCrown.test(f.name))
  const folder = entries.some(f => !!scanDirectory(f))
  const clues = entries.some(f => targetBox.test(f.name) || /^ex_line\.ply$/i.test(f.name))
  if (!candidates.length) {
    if ((clues || (folder && entries.some(f => /^crown\.ply$/i.test(f.name)))) &&
        !entries.some(f => /\.stl$/i.test(f.name)) && entries.some(f => scanRole(f)))
      throw Error('未找到最终牙冠 tooth_crown.stl。crown.ply 为初始牙冠，请使用完整 AI 病例。')
    return
  }
  if (!folder && !clues && entries.length <= 3) return
  if (candidates.length > 1 || entries.some(f => f !== candidates[0] && /[.]stl$/i.test(f.name)))
    throw Error('检测到多个 STL 候选，请一次选择一个病例和唯一的最终牙冠')
  const crown = candidates[0], dir = scanDirectory(crown)
  const used = new Set<File>([crown])
  const targets = new Set<number>()
  const labels = new Map<number, File>()
  const attachments = new Map<string, File>()
  const named = crown.name.match(finalCrown)!
  for (const s of named.slice(1)) if (s) targets.add(fdi(s))
  let upper: File | undefined, lower: File | undefined
  for (const file of entries) {
    const name = file.name.toLowerCase()
    const path = scanDirectory(file)
    const box = name.match(targetBox)
    const label = name.match(segment)
    if (label && ((path.startsWith(dir) && path.slice(dir.length).toLowerCase()==='segments/') || (!path && !dir))) {
      const tooth = fdi(label[1])
      if (labels.has(tooth)) throw Error('同一牙位存在多份分牙数据，请核对 segments 目录')
      labels.set(tooth, file)
      used.add(file)
      continue
    }
    const role = scanRole(file)?.role
    if (path !== dir) {
      if (box || label || role || sidecar.test(name)) throw Error('发现不同目录的病例文件，请只选择同一病例的上下颌和牙冠')
      continue
    }
    if (role === 'upper' || role === 'lower') {
      if ((role === 'upper' ? upper : lower) || !name.endsWith('.ply'))
        throw Error('AI 病例需要唯一的上颌和下颌 PLY 文件')
      if (role === 'upper') upper = file
      else lower = file
      used.add(file)
    } else if (box || sidecar.test(name) || name.endsWith('.ply.png')) {
      if (attachments.has(name)) throw Error('AI 病例包含重复附件，请检查文件')
      attachments.set(name, file)
      if (box) {
        targets.add(fdi(box[1]))
        used.add(file)
      }
    }
  }
  if (!upper || !lower || scanRole(upper)?.group !== scanRole(lower)?.group)
    throw Error('未识别到同组的上颌和下颌口扫，请核对 upper.ply 和 lower.ply')
  if (targets.size > 1) throw Error('AI 病例目标牙位冲突，请核对最终牙冠和定位框')
  const scans: [File,File] = [upper,lower]
  const images = scans.map(f => scanTexture(f,entries)).filter((f): f is File => !!f)
  const preparation = attachments.get('diemesh.ply') ?? attachments.get('prepared.ply')
  const line = attachments.get('ex_line.ply'), direction = attachments.get('direction.txt')
  for (const f of [...images,preparation,line,direction]) if (f) used.add(f)
  if ([...used].some(f => !f.size)) throw Error('AI 病例含空文件，请重新导出完整数据')
  const [margin,axis] = await Promise.all([line && readMargin(line), direction && readAxis(direction)])
  return {
    crown, scans, images, tooth:[...targets][0], preparation, margin, axis,
    segments:[...labels].sort(([a],[b]) => a-b).map(([tooth,file]) => ({tooth,file})),
    skipped:entries.length - used.size,
  }
}
