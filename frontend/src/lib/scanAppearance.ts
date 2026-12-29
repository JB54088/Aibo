// Read only the appearance channel. DentCraft remains the authoritative
// geometry reader. Never change the vertex order or split the mesh at UV seams.
type Cloud = { positions: Float32Array; colors: Float32Array; kind: 'RGB' | 'PNG' }
export type Appearance = { cloud?: Cloud; warning?: string }
const linear = Float32Array.from({ length: 256 }, (_,i) =>
  i <= 10 ? i / 3294.6 : ((i / 255 + 0.055) / 1.055) ** 2.4)
const widths: Record<string,number> = {
  char:1, uchar:1, int8:1, uint8:1, short:2, ushort:2, int16:2, uint16:2,
  int:4, uint:4, int32:4, uint32:4, float:4, float32:4, double:8, float64:8,
}

async function sampleTexture(view: DataView, start: number, faces: number, le: boolean,
  image: Blob, colors: Float32Array) {
  if (!faces || start + 38 * faces > view.byteLength) throw Error('PLY 纹理数据不完整')
  const bitmap = await createImageBitmap(image)
  const { width:w, height:h } = bitmap
  let pixels: Uint8ClampedArray
  try {
    if (w*h > 8192*8192) throw Error('口扫纹理过大')
    const canvas = new OffscreenCanvas(w,h)
    const ctx = canvas.getContext('2d',{ willReadFrequently:true })
    if (!ctx) throw Error('无法解码口扫纹理')
    ctx.drawImage(bitmap,0,0)
    pixels = ctx.getImageData(0,0,w,h).data
    canvas.width = canvas.height = 1
  } finally { bitmap.close() }
  const weights = new Uint32Array(colors.length/3)
  let valid = 0
  for (let j=start, k=0; k<faces; k++, j+=38) {
    if (view.getUint8(j)!==3 || view.getUint8(j+13)!==6) throw Error('仅支持带 UV 的三角网格')
    for (let t=0; t<3; t++) {
      const vi = view.getUint32(j+1+4*t,le)
      const u = view.getFloat32(j+14+8*t,le), v = view.getFloat32(j+18+8*t,le)
      if (vi>=weights.length || u<0 || v<0 || u>1 || v>1 || !Number.isFinite(u+v)) continue
      const pixel = 4*(Math.min(w-1,Math.floor(u*w))+w*Math.min(h-1,Math.floor((1-v)*h)))
      if (!pixels[pixel+3]) continue
      weights[vi]++
      valid++
      for (let l=0; l<3; l++) colors[vi*3+l] += linear[pixels[pixel+l]]
    }
  }
  if (!valid) throw Error('口扫缺少有效的纹理坐标')
  for (let i=0; i<colors.length; i++) {
    const weight = weights[Math.floor(i/3)]
    colors[i] = weight ? colors[i]/weight : 0.5
  }
}

// The header length is a byte offset even when scanner comments contain UTF-8.
export async function readAppearance(data: Uint8Array, texture?: Blob): Promise<Appearance> {
  try {
    const header = new TextDecoder('ascii').decode(data.subarray(0,65536))
      .match(/^ply\r?\n[\s\S]*?\nend_header[ \t]*\r?\n/)?.[0]
    if (!header) throw Error('无法识别 PLY 颜色头')
    const [format, vertices, faces] = header.split(/\r?\n/)
      .map(line=>line.trim().replace(/\s+/g,' '))
      .filter(line=>/^(format|element|property) /.test(line)).join('\n').split('\nelement ')
    const lines = vertices?.split('\n') ?? []
    const n = Number(lines[0]?.match(/^vertex (\d+)$/)?.[1])
    const props = lines.slice(1).map(line=>line.split(' '))
    const rgb = [['red','r'],['green','g'],['blue','b']].map(names=>props.findIndex(p=>
      names.includes(p[2]?.toLowerCase().replace(/^diffuse_/,''))))
    const hasRGB = rgb.every(i=>i>=0)
    const uv = faces?.includes(' texcoord')
    if (!hasRGB && !uv) return {}
    if (!hasRGB && !texture) return { warning:'缺少同名 .ply.png 纹理' }
    const xyz = ['x','y','z'].map(name=>props.findIndex(p=>p[2]===name))
    const offsets: number[] = []
    let stride = 0
    for (const prop of props) {
      if (prop.length!==3 || !Object.hasOwn(widths,prop[1])) throw Error('不支持此 PLY 顶点布局')
      offsets.push(stride)
      stride += widths[prop[1]]
    }
    const ascii = format.startsWith('format ascii ')
    const le = format.startsWith('format binary_little_endian ')
    if (!ascii && !le && !format.startsWith('format binary_big_endian ')) throw Error('无法识别 PLY 编码')
    if (!n || n*(ascii ? props.length*2 : stride) > data.length-header.length+1 ||
        xyz.some(i=>i<0 || !/^(float|double|float32|float64)$/.test(props[i][1])))
      throw Error('PLY 颜色与顶点数据不匹配')
    if (hasRGB && rgb.some(i=>!/^(uchar|uint8)$/.test(props[i][1]))) throw Error('仅支持 8 位 RGB 顶点色')
    const positions = new Float32Array(n*3), colors = new Float32Array(n*3)
    const view = new DataView(data.buffer,data.byteOffset,data.byteLength)
    let j = header.length
    const decoder = new TextDecoder()
    for (let i=0; i<n; i++) {
      let row: number[] | undefined
      if (ascii) {
        const end = data.indexOf(10,j)
        if (end<0) throw Error('PLY 顶点颜色不完整')
        row = decoder.decode(data.subarray(j,end)).trim().split(/\s+/).map(Number)
        j = end+1
      }
      for (let k=0; k<3; k++) {
        const col = xyz[k], off = j+offsets[col]
        positions[i*3+k] = row ? row[col] : widths[props[col][1]]===4 ? view.getFloat32(off,le) : view.getFloat64(off,le)
        if (!Number.isFinite(positions[i*3+k])) throw Error('口扫颜色坐标无效')
        if (hasRGB) {
          const value = row ? row[rgb[k]] : view.getUint8(j+offsets[rgb[k]])
          if (!Number.isInteger(value) || value<0 || value>255) throw Error('PLY 顶点颜色无效')
          colors[i*3+k] = linear[value]
        }
      }
      if (!ascii) j+=stride
    }
    if (hasRGB) return { cloud:{ positions, colors, kind:'RGB' } }
    const count = faces?.match(/^face (\d+)\nproperty list (?:uchar|uint8) (?:int|int32|uint|uint32) vertex_indices\nproperty list (?:uchar|uint8) (?:float|float32) texcoord$/)?.[1]
    if (!count || ascii) throw Error('不支持此 PLY 纹理布局')
    await sampleTexture(view,j,Number(count),le,texture!,colors)
    return { cloud:{ positions, colors, kind:'PNG' } }
  } catch (e) {
    return { warning:e instanceof Error && e.name==='Error' ? e.message : '口扫颜色解码失败' }
  }
}

// The fast path covers unchanged source meshes. For welded or registered
// meshes match in scanner space to within float32 round-off. Do not project
// colors onto a distant surface, e.g. a new base or the opposing jaw.
export function colorMapper({ positions:p, colors }: Cloud) {
  const size = 2 ** Math.ceil(Math.log2(p.length/3))
  const hash = (x:number,y:number,z:number) =>
    (Math.imul(x,73856093)^Math.imul(y,19349663)^Math.imul(z,83492791)) & (size-1)
  let heads: Int32Array, next: Int32Array
  return (vertices: Float32Array, m?: number[]) => {
    if (!m && p.length===vertices.length && p.every((v,i)=>v===vertices[i])) return colors.slice()
    if (!heads) {
      heads = new Int32Array(size).fill(-1)
      next = new Int32Array(p.length/3)
      for (let i=0; i<p.length; i+=3) {
        const h = hash(Math.floor(p[i]*100),Math.floor(p[i+1]*100),Math.floor(p[i+2]*100))
        next[i/3] = heads[h]
        heads[h] = i
      }
    }
    const out = new Float32Array(vertices.length).fill(0.5)
    let matches = 0
    const eps = 0.0001
    for (let i=0; i<vertices.length; i+=3) {
      const a=vertices[i], b=vertices[i+1], c=vertices[i+2]
      const x=m ? a*m[0]+b*m[4]+c*m[8]+m[12] : a
      const y=m ? a*m[1]+b*m[5]+c*m[9]+m[13] : b
      const z=m ? a*m[2]+b*m[6]+c*m[10]+m[14] : c
      if (!(Math.max(Math.abs(x),Math.abs(y),Math.abs(z)) < Number.MAX_SAFE_INTEGER / 100)) continue
      let nearest=-1, d=eps*eps
      for (let u=Math.floor((x-eps)*100);u<=Math.floor((x+eps)*100);u++)
        for (let v=Math.floor((y-eps)*100);v<=Math.floor((y+eps)*100);v++)
          for (let w=Math.floor((z-eps)*100);w<=Math.floor((z+eps)*100);w++)
            for (let j=heads[hash(u,v,w)]; j>=0; j=next[j/3]) {
              const d2=(p[j]-x)**2+(p[j+1]-y)**2+(p[j+2]-z)**2
              if (d2<d) { d=d2; nearest=j }
            }
      if (nearest<0) continue
      for (let k=0; k<3; k++) out[i+k]=colors[nearest+k]
      matches++
    }
    return matches ? out : undefined
  }
}
