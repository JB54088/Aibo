// The built-in training jaw is a set of overlapping teeth and a gum shell
// for FDI selection, not a scan. Sample its occlusal envelope in the same
// case frame for printing. Never use this projection to repair patient data.
const step = 0.18
const size = 512
const factor = 8
const radius = 5 // mm around the preparation in the generated arch

// Fine and coarse cells share the same origin. Moving the margin centre
// within a single coarse cell does not change any sampling coordinates.
export const sampleCell = (mm: number) => Math.round(mm/step)

// focus is a point in scan millimetres, not a position on the print bed.
export function continuousSample(bytes: Uint8Array, upper: boolean, focus?: number[]): Uint8Array {
  const header = new TextDecoder().decode(bytes.subarray(0, 256)).split('end_header\n')[0]
  const count = Number(header.match(/element vertex (\d+)/)?.[1])
  const faces = Number(header.match(/element face (\d+)/)?.[1])
  const offset = header.length + 'end_header\n'.length
  const start = offset + 12 * count
  if (!header.startsWith('ply\nformat binary_little_endian 1.0\ncomment DentCraft\n') ||
      !count || !faces || bytes.byteLength !== start + 13 * faces) throw Error('双颌示例的网格格式异常')
  const data = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const side = upper ? -1 : 1
  const xy = new Float64Array(count * 3)
  for (let k = 0; k < xy.length; k += 3) {
    xy[k] = data.getFloat32(offset + k * 4, true) / step + size / 2
    xy[k+1] = data.getFloat32(offset + k * 4 + 4, true) / step + size / 2
    xy[k+2] = data.getFloat32(offset + k * 4 + 8, true) * side
    if (!(xy[k] > 1 && xy[k] < size-2 && xy[k+1] > 1 && xy[k+1] < size-2 && Number.isFinite(xy[k+2])))
      throw Error('双颌示例超过采样范围')
  }
  // Rasterise both windings. Each hit is interpolated on the input
  // triangle itself, in millimetres. Keep the first hit facing the bite.
  function raster(x0: number, y0: number, width: number, scale: number) {
    const z = new Float32Array(width*width).fill(-Infinity)
    for (let i = start; i < bytes.length; i += 13) {
      const a = data.getUint32(i+1, true) * 3
      const b = data.getUint32(i+5, true) * 3
      const c = data.getUint32(i+9, true) * 3
      if (data.getUint8(i) !== 3 || Math.max(a,b,c) >= xy.length) throw Error('双颌示例的面索引异常')
      const ax = xy[a], ay = xy[a+1]
      const left = Math.max(0,Math.ceil((Math.min(ax,xy[b],xy[c])-x0)*scale))
      const right = Math.min(width-1,Math.floor((Math.max(ax,xy[b],xy[c])-x0)*scale))
      if (left>right) continue
      const bottom = Math.max(0,Math.ceil((Math.min(ay,xy[b+1],xy[c+1])-y0)*scale))
      const top = Math.min(width-1,Math.floor((Math.max(ay,xy[b+1],xy[c+1])-y0)*scale))
      const bx = xy[b] - ax, by = xy[b+1] - ay
      const cx = xy[c] - ax, cy = xy[c+1] - ay
      const det = bx * cy - by * cx
      if (Math.abs(det) < 1e-12) continue
      for (let y = bottom; y <= top; y++) for (let x = left; x <= right; x++) {
        const dx = x/scale + x0 - ax, dy = y/scale + y0 - ay
        const u = (dx*cy - dy*cx) / det
        const v = (bx*dy - by*dx) / det
        if (u < -1e-9 || v < -1e-9 || u + v > 1 + 1e-9) continue
        const k = x + width * y
        z[k] = Math.max(z[k], (1-u-v)*xy[a+2] + u*xy[b+2] + v*xy[c+2])
      }
    }
    return z
  }

  const z = raster(0,0,size,1)
  const ids = new Uint32Array(z.length)
  const points: number[] = [], indices: number[] = []
  function add(x: number, y: number, h: number) {
    points.push((x-size/2)*step,(y-size/2)*step,side*h)
    return points.length/3
  }
  for (let k=0; k<z.length; k++) if (Number.isFinite(z[k]))
    ids[k] = add(k%size,Math.floor(k/size),z[k])
  const triangle = (a: number,b: number,c: number) =>
    indices.push(a-1, (upper ? c : b)-1, (upper ? b : c)-1)
  const omitted = new Uint8Array(z.length)
  if (focus) {
    const n = Math.ceil(radius/step)
    const x0 = sampleCell(focus[0])+size/2-n, y0 = sampleCell(focus[1])+size/2-n
    if (!(x0>=0 && y0>=0 && Math.max(x0,y0)+2*n<size)) throw Error('示例预备体超出采样范围')
    const width = 2*n*factor+1
    const h = raster(x0,y0,width,factor)
    refine(h,width,x0,y0,ids,omitted,add,triangle)
  }
  for (let a = 0; a < z.length - size - 1; a++) {
    if (omitted[a]) continue
    const b = a + 1, c = b + size, d = a + size
    if (ids[a] && ids[c] && (!ids[b] || !ids[d] || Math.abs(z[a]-z[c]) < Math.abs(z[b]-z[d]))) {
      if (ids[b]) triangle(ids[a],ids[b],ids[c])
      if (ids[d]) triangle(ids[a],ids[c],ids[d])
    } else if (ids[b] && ids[d]) {
      if (ids[a]) triangle(ids[a],ids[b],ids[d])
      if (ids[c]) triangle(ids[b],ids[c],ids[d])
    }
  }
  const prefix = new TextEncoder().encode(header
    .replace(/element vertex \d+/, 'element vertex ' + points.length/3)
    .replace(/element face \d+/, 'element face ' + indices.length/3) + 'end_header\n')
  const result = new Uint8Array(prefix.length + 4 * points.length + 13 * (indices.length/3))
  result.set(prefix)
  const output = new DataView(result.buffer)
  let pos = prefix.length
  for (const v of points) {
    output.setFloat32(pos,v,true)
    pos += 4
  }
  for (let i = 0; i < indices.length; i += 3) {
    output.setUint8(pos,3)
    output.setUint32(pos+1,indices[i],true)
    output.setUint32(pos+5,indices[i+1],true)
    output.setUint32(pos+9,indices[i+2],true)
    pos += 13
  }
  return result
}

// Coarse cells can bridge sharp steps at the shoulder and intrude into the
// intaglio. Measure the error at the edge midpoints and diagonal, subdividing
// only where actual source hits disagree. All cells share one vertex map.
function refine(h: Float32Array, width: number, x0: number, y0: number,
  ids: Uint32Array, omitted: Uint8Array, add: (x:number,y:number,h:number)=>number,
  triangle: (a:number,b:number,c:number)=>void) {
  const refs = new Uint32Array(h.length)
  const corners: number[] = []
  const index = (x:number,y:number) => (x0+x/factor) + size*(y0+y/factor)
  for (let y=0;y<width;y+=factor) for (let x=0;x<width;x+=factor)
    refs[x+width*y] = ids[index(x,y)]

  function insert(i:number) {
    return refs[i] ||= add(x0+(i%width)/factor,y0+Math.floor(i/width)/factor,h[i])
  }
  function split(a:number, s:number) {
    const b=a+s,d=a+s*width,c=d+s
    if (s>1) {
      const m=(a+c)/2, ab=(a+b)/2, ad=(a+d)/2, bc=(b+c)/2, cd=(c+d)/2
      const pitch = s*step/factor
      // Use the slope of each chord to avoid refining a steep but planar
      // wall. The 8 µm subdivision target does not filter fit measurements.
      const curved = (i:number,j:number) => {
        const error = h[(i+j)/2]-(h[i]+h[j])/2
        return Math.abs(error)*pitch > 0.008*Math.hypot(pitch,h[i]-h[j])
      }
      const diagonal = Math.abs(h[a]-h[c]) < Math.abs(h[b]-h[d]) ? curved(a,c) : curved(b,d)
      if (diagonal || curved(a,b) || curved(b,c) || curved(c,d) || curved(d,a)) {
        insert(m); insert(ab); insert(ad); insert(bc); insert(cd)
        split(a,s/2); split(ab,s/2); split(ad,s/2); split(m,s/2)
        return
      }
    }
    corners.push(a,s)
  }
  const extent = width-1
  // Only fully covered cells with an unrefined guard ring can subdivide.
  // Leave the entire outer boundary of the arch to the original sampler.
  for (let y=0;y<extent;y+=factor) for (let x=0;x<extent;x+=factor) {
    const a=x+y*width, j=index(x,y)
    if (!ids[j] || !ids[j+1] || !ids[j+size] || !ids[j+size+1]) continue
    let safe=x>=factor && y>=factor && x+factor*2<=extent && y+factor*2<=extent
    for (let k=-1;safe && k<=2;k++) for (let l=-1;l<=2;l++) if (!ids[j+k*size+l]) safe=false
    if (safe) for (let k=0;safe && k<=factor;k++) for (let l=0;l<=factor;l++) if (!Number.isFinite(h[a+k*width+l])) safe=false
    omitted[j]=1
    if (safe) split(a,factor)
    else corners.push(a,factor)
  }
  // Stitch hanging edges with a fan to the centre sample. Inspect every
  // dyadic split on the common edge, even if a neighbour refined repeatedly.
  const path:number[] = []
  function edge(a:number,b:number) {
    const m=(a+b)/2
    if (Number.isInteger(m) && refs[m]) {
      edge(a,m); edge(m,b)
    } else path.push(refs[a])
  }
  for (let k=0;k<corners.length;k+=2) {
    const a=corners[k], s=corners[k+1], b=a+s,d=a+s*width,c=d+s
    path.length=0
    edge(a,b); edge(b,c); edge(c,d); edge(d,a)
    if (path.length>4) {
      const m=(a+c)/2
      if (!Number.isFinite(h[m])) throw Error('示例预备体采样存在缺口')
      const center=insert(m)
      for (let i=0;i<path.length;i++) triangle(path[i],path[(i+1)%path.length],center)
    } else if (Math.abs(h[a]-h[c]) < Math.abs(h[b]-h[d])) {
      triangle(refs[a],refs[b],refs[c]); triangle(refs[a],refs[c],refs[d])
    } else {
      triangle(refs[a],refs[b],refs[d]); triangle(refs[b],refs[c],refs[d])
    }
  }
}
