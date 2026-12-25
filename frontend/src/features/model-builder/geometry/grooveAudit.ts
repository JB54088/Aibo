import type { Manifold, Vec3 } from 'manifold-3d'
import type { Finish, XY } from '../types'
import { firstExit } from './variableGroove.ts'

// Convert the oriented crossings of a complete vertical ray into occupied
// intervals. A single top hit cannot distinguish a roof over a cut channel
// from stock that was never removed.
function intervals(solid: Manifold, low: Vec3, high: Vec3) {
  const spans: [number,number][] = []
  let winding = 0, bottom = 0
  for (const { crossing, position } of solid.rayCast(low,high)) {
    if (!winding) bottom = position[2]
    winding += crossing
    if (winding < 0 || winding > 1) return
    if (!winding) spans.push([bottom,position[2]])
  }
  if (!winding) return spans
}

// Check the actual boolean output against the actual non-planar cutter.
// This is a sampled +Z accessibility check, not a crown seating analysis.
export function auditGroove(stock: Manifold, result: Manifold, cutter: Manifold,
  rim: Vec3[], { width }: NonNullable<Finish['groove']>, path?: XY[]) {
  const material = stock.boundingBox(), tool = cutter.boundingBox()
  const z0 = Math.min(material.min[2],tool.min[2])-1
  const z1 = Math.max(material.max[2],tool.max[2])+1
  const eps = Math.max(Math.abs(z0),Math.abs(z1),1) * 2**-21
  let samples = 0, cutSamples = 0, residual = 0, roof = 0, maxRoof = 0
  let roofPoint: Vec3 | undefined
  function probe(x: number, y: number) {
    const low: Vec3 = [x,y,z0], high: Vec3 = [x,y,z1]
    const range = intervals(cutter,low,high)
    if (range?.length !== 1) return
    const [floor,ceiling] = range[0]
    const before = intervals(stock,low,high), after = intervals(result,low,high)
    if (!before || !after) return
    const overlap = ([a,b]: [number,number]) => Math.min(b,ceiling)-Math.max(a,floor) > eps
    samples++
    if (after.some(overlap)) residual++
    if (!before.some(overlap)) return
    if (!after.some(overlap)) cutSamples++
    const surface = after.at(-1)?.[1]
    if (surface != null && surface-ceiling > eps) {
      roof++
      if (surface-ceiling > maxRoof) {
        maxRoof = surface-ceiling
        roofPoint = [x,y,surface]
      }
    }
  }
  // Sample outward normals along the oriented margin. Also cover rounded
  // convex corners, where normals of adjacent segments leave a sector out.
  function strip(x: number, y: number, nx: number, ny: number) {
    const local = path ? Math.min(width,firstExit(path,x,y,nx,ny)) : width
    const across = Math.max(3,Math.ceil(local/0.15))
    for (let k=0; k<across; k++) {
      const r = (k+0.5)*local/across
      probe(x+r*nx,y+r*ny)
    }
  }
  for (let i=0; i<rim.length; i++) {
    const [x,y] = rim[i], [u,v] = rim[(i+1)%rim.length]
    const dx = u-x, dy = v-y, length = Math.hypot(dx,dy)
    const n = Math.ceil(length/0.1)
    for (let j=0; j<n; j++) {
      const t = (j+0.5)/n
      strip(x+t*dx,y+t*dy,dy/length,-dx/length)
    }
    const [a,b] = rim[(i+2)%rim.length]
    const turn = Math.atan2(dx*(b-v)-dy*(a-u),dx*(a-u)+dy*(b-v))
    const steps = Math.ceil(turn*width/0.1)
    if (steps < 2) continue
    for (let j=0; j<steps; j++) {
      const angle = Math.atan2(-dx,dy)+turn*(j+0.5)/steps
      strip(u,v,Math.cos(angle),Math.sin(angle))
    }
  }
  return { samples, cutSamples, residual, roof, maxRoof, roofPoint }
}
