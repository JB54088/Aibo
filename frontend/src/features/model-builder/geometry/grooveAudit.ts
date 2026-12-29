import type { Manifold, Vec3 } from 'manifold-3d'
import type { Finish, XY } from '../types'
import { firstExit } from './variableGroove.ts'

// Near a seam Manifold's rayCast may extrapolate an adjacent face just
// outside its projected triangle. The tool and the cut have different face
// ordering there. Even a coincident floor can look like residual material.
// Index the actual double-precision faces once, then evaluate the SAME XY
// probes with a half-open edge rule on every solid. No hit-distance padding.
function verticalIntervals(solid: Manifold) {
  const {vertProperties:p,triVerts:f,numProp:s} = solid.getMesh64()
  const {min,max} = solid.boundingBox()
  const pitch = Math.max(0.25,(max[0]-min[0])/96,(max[1]-min[1])/96)
  const col = (x:number) => Math.floor((x-min[0])/pitch)
  const row = (y:number) => Math.floor((y-min[1])/pitch)
  const stride = col(max[0])+1
  const cells: number[][] = []
  for (let i=0; i<f.length; i+=3) {
    const a=s*f[i], b=s*f[i+1], c=s*f[i+2]
    const x0=col(Math.min(p[a],p[b],p[c])), x1=col(Math.max(p[a],p[b],p[c]))
    const y0=row(Math.min(p[a+1],p[b+1],p[c+1])), y1=row(Math.max(p[a+1],p[b+1],p[c+1]))
    for (let y=y0; y<=y1; y++) for (let x=x0; x<=x1; x++)
      (cells[y*stride+x] ??= []).push(i)
  }
  // Use the same two products in reverse order on the neighbouring face.
  // A probe exactly on the shared edge belongs to one triangle only.
  const contains = (v:number,a:number,b:number) => v>0 || (v===0 &&
    (p[b+1]>p[a+1] || (p[b+1]===p[a+1] && p[b]<p[a])))
  return (x:number, y:number) => {
    const spans: [number,number][] = []
    if (x<min[0] || x>max[0] || y<min[1] || y>max[1]) return spans
    const hits: {z:number; crossing:number}[] = []
    for (const i of cells[row(y)*stride+col(x)] ?? []) {
      const a=s*f[i], b=s*f[i+1], c=s*f[i+2]
      const ax=p[a]-x, ay=p[a+1]-y, bx=p[b]-x, by=p[b+1]-y, cx=p[c]-x, cy=p[c+1]-y
      const u=bx*cy-by*cx, v=cx*ay-cy*ax, w=ax*by-ay*bx
      const area=u+v+w
      if (area>0 ? !contains(u,b,c) || !contains(v,c,a) || !contains(w,a,b) :
          !area || !contains(-u,c,b) || !contains(-v,a,c) || !contains(-w,b,a)) continue
      hits.push({z:(u*p[a+2]+v*p[b+2]+w*p[c+2])/area,crossing:area>0 ? -1 : 1})
    }
    hits.sort((a,b)=>a.z-b.z)
    let winding = 0, bottom = 0
    for (const {crossing,z} of hits) {
      if (!winding) bottom = z
      winding += crossing
      if (winding < 0 || winding > 1) throw Error('开沟射线穿越次序异常，请复核网格与边缘线')
      if (!winding) spans.push([bottom,z])
    }
    if (winding) throw Error('开沟射线未闭合，请复核网格与边缘线')
    return spans
  }
}

// Check the actual boolean output against the actual non-planar cutter.
// This is a sampled +Z accessibility check, not a crown seating analysis.
export function auditGroove(stock: Manifold, result: Manifold, cutter: Manifold,
  rim: Vec3[], { width }: NonNullable<Finish['groove']>, path?: XY[],
  witnesses?: { required: XY[]; failed: XY[] }) {
  const material = stock.boundingBox(), tool = cutter.boundingBox()
  const z0 = Math.min(material.min[2],tool.min[2])-1
  const z1 = Math.max(material.max[2],tool.max[2])+1
  const eps = Math.max(Math.abs(z0),Math.abs(z1),1) * 2**-21
  const toolAt = verticalIntervals(cutter), stockAt = verticalIntervals(stock), resultAt = verticalIntervals(result)
  let samples = 0, cutSamples = 0, residual = 0, roof = 0, maxRoof = 0
  let roofPoint: Vec3 | undefined
  function probe(x: number, y: number, recheck = false) {
    const range = toolAt(x,y)
    if (!range.length) return
    if (range.length !== 1) throw Error('开沟刀具在同一投影位置存在多层，请复核沟槽与边缘线')
    const [floor,ceiling] = range[0]
    const before = stockAt(x,y), after = resultAt(x,y)
    const overlap = ([a,b]: [number,number]) => Math.min(b,ceiling)-Math.max(a,floor) > eps
    const remaining = after.some(overlap)
    if (recheck) return before.some(overlap) && !remaining
    samples++
    if (remaining) {
      residual++
      witnesses?.failed.push([x,y])
    }
    if (!before.some(overlap)) return
    if (!remaining) cutSamples++
    const surface = after.at(-1)?.[1]
    if (surface != null && surface-ceiling > eps) {
      roof++
      if (surface-ceiling > maxRoof) {
        maxRoof = surface-ceiling
        roofPoint = [x,y,surface]
      }
    }
  }
  // Rebuilding a cutter cannot make a former failure disappear by changing
  // sample spacing or moving a probe outside the revised swept volume.
  if (witnesses) for (const [x,y] of witnesses.required)
    if (!probe(x,y,true)) throw Error('开沟复测未能确认原残留位置切通，请复核沟槽尺寸和边缘线')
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
