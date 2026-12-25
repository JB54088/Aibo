// The built-in training jaw is a set of overlapping teeth and a gum shell
// for FDI selection, not a scan. Sample its occlusal envelope in the same
// case frame for printing. Never use this projection to repair patient data.
export function continuousSample(bytes: Uint8Array, upper: boolean): Uint8Array {
  const header = new TextDecoder().decode(bytes.subarray(0, 256)).split('end_header\n')[0]
  const count = Number(header.match(/element vertex (\d+)/)?.[1])
  const faces = Number(header.match(/element face (\d+)/)?.[1])
  const offset = header.length + 'end_header\n'.length
  const start = offset + 12 * count
  if (!header.startsWith('ply\nformat binary_little_endian 1.0\ncomment DentCraft\n') ||
      !count || !faces || bytes.byteLength !== start + 13 * faces) throw Error('双颌示例的网格格式异常')
  const data = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const side = upper ? -1 : 1
  const step = 0.18
  const size = 512
  const xy = new Float32Array(count * 3)
  for (let k = 0; k < xy.length; k += 3) {
    xy[k] = data.getFloat32(offset + k * 4, true) / step + size / 2
    xy[k+1] = data.getFloat32(offset + k * 4 + 4, true) / step + size / 2
    xy[k+2] = data.getFloat32(offset + k * 4 + 8, true) * side
    if (!(xy[k] > 1 && xy[k] < size-2 && xy[k+1] > 1 && xy[k+1] < size-2 && Number.isFinite(xy[k+2])))
      throw Error('双颌示例超过采样范围')
  }
  // Rasterise both windings. Each hit is interpolated on the input
  // triangle itself, in millimetres. Keep the first hit facing the bite.
  const z = new Float32Array(size * size).fill(-Infinity)
  for (let i = start; i < bytes.length; i += 13) {
    const a = data.getUint32(i+1, true) * 3
    const b = data.getUint32(i+5, true) * 3
    const c = data.getUint32(i+9, true) * 3
    if (data.getUint8(i) !== 3 || Math.max(a,b,c) >= xy.length) throw Error('双颌示例的面索引异常')
    const ax = xy[a], ay = xy[a+1]
    const bx = xy[b] - ax, by = xy[b+1] - ay
    const cx = xy[c] - ax, cy = xy[c+1] - ay
    const det = bx * cy - by * cx
    if (Math.abs(det) < 1e-12) continue
    const left = Math.ceil(Math.min(ax,xy[b],xy[c]))
    const right = Math.floor(Math.max(ax,xy[b],xy[c]))
    const bottom = Math.ceil(Math.min(ay,xy[b+1],xy[c+1]))
    const top = Math.floor(Math.max(ay,xy[b+1],xy[c+1]))
    for (let y = bottom; y <= top; y++) for (let x = left; x <= right; x++) {
      const u = ((x-ax)*cy - (y-ay)*cx) / det
      const v = (bx*(y-ay) - by*(x-ax)) / det
      if (u < -1e-9 || v < -1e-9 || u + v > 1 + 1e-9) continue
      const k = x + size * y
      z[k] = Math.max(z[k], (1-u-v)*xy[a+2] + u*xy[b+2] + v*xy[c+2])
    }
  }
  const ids = new Uint32Array(z.length)
  let vertices = 0
  for (let k = 0; k < z.length; k++) if (Number.isFinite(z[k])) ids[k] = ++vertices
  const indices = new Uint32Array(6 * vertices)
  let n = 0
  function triangle(a: number, b: number, c: number) {
    if (!ids[a] || !ids[b] || !ids[c]) return
    indices[n++] = ids[a] - 1
    indices[n++] = ids[upper ? c : b] - 1
    indices[n++] = ids[upper ? b : c] - 1
  }
  for (let a = 0; a < z.length - size - 1; a++) {
    const b = a + 1, c = b + size, d = a + size
    if (ids[a] && ids[c] && (!ids[b] || !ids[d] || Math.abs(z[a]-z[c]) < Math.abs(z[b]-z[d]))) {
      triangle(a,b,c)
      triangle(a,c,d)
    } else {
      triangle(a,b,d)
      triangle(b,c,d)
    }
  }
  const prefix = new TextEncoder().encode(header
    .replace(/element vertex \d+/, 'element vertex ' + vertices)
    .replace(/element face \d+/, 'element face ' + n/3) + 'end_header\n')
  const result = new Uint8Array(prefix.length + 12 * vertices + 13 * (n/3))
  result.set(prefix)
  const output = new DataView(result.buffer)
  let pos = prefix.length
  for (let k = 0; k < z.length; k++) if (ids[k]) {
    output.setFloat32(pos, (k % size - size/2) * step, true)
    output.setFloat32(pos+4, (Math.floor(k/size) - size/2) * step, true)
    output.setFloat32(pos+8, side * z[k], true)
    pos += 12
  }
  for (let i = 0; i < n; i += 3) {
    output.setUint8(pos,3)
    output.setUint32(pos+1,indices[i],true)
    output.setUint32(pos+5,indices[i+1],true)
    output.setUint32(pos+9,indices[i+2],true)
    pos += 13
  }
  return result
}
