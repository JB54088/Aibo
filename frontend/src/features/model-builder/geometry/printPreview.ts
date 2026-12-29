import type { Geometry } from '../types'

// Preserve the floor, hexagonal corners and port lips as hard creases. The
// source indices are still needed for exact contact queries in crownFit.
// Only the low, manufactured part of the arch needs corner classification.
export function preparePrintPreview(part: Geometry, height: number, honeycomb = false) {
  const { positions: p, indices: f } = part
  const start = p.length / 3
  type Group = { x: number; y: number; z: number; index: number }
  const groups = new Map<number, Group[]>()
  const copies: number[] = []
  const crease = Math.cos(43 * Math.PI / 180)
  const ceiling = new Set<number>()
  for (let i = 0; i < f.length; i += 3) {
    const a = 3*f[i], b = 3*f[i+1], c = 3*f[i+2]
    const za = p[a+2], zb = p[b+2], zc = p[c+2]
    const shelf = honeycomb && za > 0 && za < height && za === zb && za === zc
    if (Math.min(za,zb,zc) >= height) continue
    const u = p[b]-p[a], v = p[b+1]-p[a+1], w = zb-za
    const l = p[c]-p[a], m = p[c+1]-p[a+1], n = zc-za
    const x = v*n-w*m, y = w*l-u*n, z = u*m-v*l
    const length = Math.hypot(x,y,z)
    if (!length) continue
    for (let j = i; j < i+3; j++) {
      const src = f[j]
      if (p[3*src+2] >= height) continue
      let bins = groups.get(src)
      if (!bins) groups.set(src, bins = [])
      let group = bins.find(g => g.x*x + g.y*y + g.z*z > crease*length)
      if (!group) {
        const index = bins.length ? start + copies.length : src
        if (bins.length) copies.push(src)
        bins.push(group = { x:x/length, y:y/length, z:z/length, index })
      }
      f[j] = group.index
      if (shelf && z < 0) ceiling.add(group.index)
    }
  }
  if (copies.length) {
    const points = new Float32Array(p.length + copies.length*3)
    points.set(p)
    copies.forEach((src,i) => points.set(p.subarray(3*src,3*src+3),3*(start+i)))
    part.positions = points
    part.floorSources = Uint32Array.from(copies)
  }
  // Illuminate actual recessed ceilings less than the bed. Both can be
  // parallel to the screen, so directional lighting alone hides their depth.
  if (ceiling.size) {
    const tones = new Float32Array(part.positions.length).fill(1)
    for (const k of ceiling) tones.fill(0.42,3*k,3*k+3)
    part.tones = tones
  }
  const q = part.positions, normals = new Float32Array(q.length)
  for (let i = 0; i < f.length; i += 3) {
    const a = 3*f[i], b = 3*f[i+1], c = 3*f[i+2]
    const x = q[c]-q[b], y = q[c+1]-q[b+1], z = q[c+2]-q[b+2]
    const u = q[a]-q[b], v = q[a+1]-q[b+1], w = q[a+2]-q[b+2]
    const nx = y*w-z*v, ny = z*u-x*w, nz = x*v-y*u
    for (let j=i; j<i+3; j++) {
      const k = 3*f[j]
      normals[k] += nx
      normals[k+1] += ny
      normals[k+2] += nz
    }
  }
  for (let i = 0; i < normals.length; i += 3) {
    const length = Math.hypot(normals[i],normals[i+1],normals[i+2]) || 1
    normals[i] /= length
    normals[i+1] /= length
    normals[i+2] /= length
  }
  part.normals = normals
}
