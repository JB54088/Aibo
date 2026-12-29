import type { Manifold, ManifoldToplevel, Vec3 } from 'manifold-3d'
import type { Finish, Report, XY } from '../types'
import { variableGroove } from './variableGroove.ts'

type Groove = NonNullable<Finish['groove']>
type Profile = {
  rim: Vec3[]
  center: XY
  minZ: number
  maxZ: number
  offset: (distance: number, exact?: boolean) => XY[]
}

const project = ([x,y]: Vec3): XY => [x,y]
const cross = (a: Vec3, b: Vec3, c: Vec3) =>
  (b[0]-a[0])*(c[1]-a[1]) - (c[0]-a[0])*(b[1]-a[1])

// The print axis must see a single simple loop. Do not let a polygon union
// silently discard a lobe of a crossed or folded preparation margin.
function validate(rim: Vec3[]) {
  const n = rim.length
  if (n < 3) throw Error('代型边缘线有效点不足，请重新确认边缘线')
  for (let i=0; i<n; i++) {
    const a = rim[i], b = rim[(i+1)%n]
    for (let j=i+2; j<n; j++) {
      if (!i && j === n-1) continue
      const c = rim[j], d = rim[(j+1)%n]
      if (Math.max(a[0],b[0]) < Math.min(c[0],d[0]) || Math.max(c[0],d[0]) < Math.min(a[0],b[0]) ||
          Math.max(a[1],b[1]) < Math.min(c[1],d[1]) || Math.max(c[1],d[1]) < Math.min(a[1],b[1])) continue
      if (cross(a,b,c)*cross(a,b,d) <= 0 && cross(c,d,a)*cross(c,d,b) <= 0)
        throw Error('代型边缘线沿打印方向投影自交，请修正边缘线或调整模型方向')
    }
  }
}

export function dieProfile(lib: ManifoldToplevel, margin: number[]): Profile {
  if (margin.length % 3 || !margin.every(Number.isFinite))
    throw Error('代型边缘线三维坐标无效')
  const rim: Vec3[] = []
  function duplicate(a: Vec3, b: Vec3) {
    if (Math.hypot(a[0]-b[0],a[1]-b[1]) > 1e-5) return false
    if (Math.abs(a[2]-b[2]) > 1e-5) throw Error('代型边缘线投影重叠，请调整模型方向')
    return true
  }
  for (let i=0; i<margin.length; i+=3) {
    const p: Vec3 = [margin[i],margin[i+1],margin[i+2]]
    if (!rim.length || !duplicate(p,rim[rim.length-1])) rim.push(p)
  }
  if (rim.length > 1 && duplicate(rim[0],rim[rim.length-1])) rim.pop()
  validate(rim)
  // Area centroid is invariant to non-uniform sample spacing along a side.
  let area2 = 0, cx = 0, cy = 0, minZ = Infinity, maxZ = -Infinity
  rim.forEach(([x,y,z],i) => {
    const [u,v] = rim[(i+1)%rim.length]
    const w = x*v-y*u
    area2 += w
    cx += (x+u)*w
    cy += (y+v)*w
    minZ = Math.min(minZ,z)
    maxZ = Math.max(maxZ,z)
  })
  if (![area2,cx,cy].every(Number.isFinite) || Math.abs(area2) < 1e-6)
    throw Error('代型边缘线投影退化，请检查模型方向')
  if (area2 < 0) rim.reverse()
  const center: XY = [cx/(3*area2),cy/(3*area2)]
  const polygon = rim.map(project)
  function offset(distance: number, exact=false): XY[] {
    if (!Number.isFinite(distance)) throw Error('代型轮廓偏移无效')
    if (!distance) return polygon.slice()
    // Rounded parallel offsets also handle concavities. Simplify only the
    // generated outer contour (at most 1 µm), never the preparation margin.
    const src = new lib.CrossSection(polygon)
    const expanded = src.offset(distance,'Round',2,96)
    const clean = exact ? undefined : expanded.simplify(Math.min(0.001,Math.abs(distance)/100))
    try {
      const paths = (clean ?? expanded).toPolygons()
      if (paths.length !== 1 || paths[0].length < 3)
        throw Error('代型轮廓偏移后断裂或形成内孔，请减小偏移或检查边缘线')
      return paths[0]
    } finally { clean?.delete(); expanded.delete(); src.delete() }
  }
  return { rim, center, minZ, maxZ, offset }
}

// Interpolate height on the closest *segment*, not just its closest sample.
// This preserves a sloping collar even with unevenly sampled control points.
export function heightAt(rim: Vec3[], [x,y]: XY) {
  let best = Infinity, height = 0
  for (let i=0; i<rim.length; i++) {
    const [a,b,z] = rim[i], [c,d,w] = rim[(i+1)%rim.length]
    const u = c-a, v = d-b
    const t = Math.max(0, Math.min(1, ((x-a)*u+(y-b)*v)/(u*u+v*v)))
    const distance = (x-a-t*u)**2 + (y-b-t*v)**2
    if (distance < best) {
      best = distance
      height = z+t*(w-z)
    }
  }
  return height
}

// One welded annulus in print space. Triangulate the two caps identically so
// their vertical separation is constant. The inner wall follows every sample
// of the original 3D margin and leaves the entire projected interior intact.
export function grooveCutter(lib: ManifoldToplevel, own: (part: Manifold) => Manifold,
  profile: Profile, {width, gingival, top}: Groove, refine = false, contour?: XY[], report?: Report,
  shoulder?: {lip: number; end: number}, protectedRim?: Vec3[], avoid?: XY[][]): Manifold {
  if (!(width >= 0.01 && width <= 5 && gingival >= 0 && gingival <= 5 &&
        top >= 0 && top <= 5 && gingival+top > 0))
    throw Error('代型开沟宽度须为 0.01–5 mm，向龈端和向颌面距离须为 0–5 mm，且不能同时为零')
  const inner = (protectedRim ?? profile.rim).slice().reverse()
  const protectedBand = protectedRim && protectedRim!==profile.rim
  const adaptive = contour && variableGroove(lib,protectedRim ?? profile.rim,contour,width,gingival,
    report?.dieTaper ?? 0,protectedBand ? profile.rim : undefined,avoid)
  function offsetRing(width: number, exact: boolean, fraction: number) {
    // Even a perfectly straight XY span can hide a narrow peak in Z.
    // Project the original breakpoints onto their offset span, then refine
    // between them. Quantise only the corners so inserted samples stay on
    // one line until the cap triangulation is fixed.
    const path = adaptive?.ring?.(fraction) ?? profile.offset(width,exact)
    const outer: Vec3[] = path.map(([x,y]) => [Math.fround(x),Math.fround(y),heightAt(profile.rim,[x,y])])
    const points: Vec3[] = []
    function sample(a: Vec3, b: Vec3) {
      const [x,y,z] = a, [u,v,w] = b
      const dx = u-x, dy = v-y, length = Math.hypot(dx,dy)
      const count = Math.ceil(length/0.25)
      let split: Vec3 | undefined, error = 0.001
      function probe(t: number) {
        const p: XY = [x+dx*t,y+dy*t]
        const h = heightAt(profile.rim,p), d = Math.abs(h-z-(w-z)*t)
        if (d > error) { error = d; split = [p[0],p[1],h] }
      }
      // A vertex whose foot lies on the parallel edge can support a height
      // change even if neither of the regular samples flanking it does.
      if (length > 0.002) for (const [px,py] of profile.rim) {
        const s = ((px-x)*dx+(py-y)*dy)/length
        if (s <= 0.001 || s >= length-0.001) continue
        const d = ((py-y)*dx-(px-x)*dy)/length
        if (Math.abs(d-width) <= 0.002 || (adaptive?.ring && d>0 && d<width)) probe(s/length)
      }
      for (let k=1; k<count; k++) probe(k/count)
      if (split) {
        sample(a,split)
        sample(split,b)
      } else points.push(a)
    }
    outer.forEach((p,i)=>sample(p,outer[(i+1)%outer.length]))
    return points
  }
  // Subdivide across the annulus as well as around it. A triangle spanning
  // the full groove can bridge two crests and cut past an intervening trough.
  // Interior rings share indices on both sides. Do not simplify those seams.
  const rings: Vec3[][] = []
  // Narrow, warped strips need shorter spans across the groove to keep
  // the lateral slope from shifting the interpolated floor at the seam.
  const span = adaptive?.ring ? 0.08 : 0.125
  const bands = (profile.maxZ === profile.minZ ? 1 : Math.ceil(width/span)) + Number(refine)
  for (let i=bands; i>0; i--) rings.push(offsetRing(width*i/bands,i!==bands,i/bands))
  if (adaptive) {
    const measure = () => adaptive.measure(rings[0].map(([x,y])=>[Math.fround(x),Math.fround(y)]))
    let widths = measure()
    if (!adaptive.ring && widths.max > width) {
      // A nominal fixed offset can exceed the requested cap after polygon
      // simplification. Reconstruct only its outer ring, without simplifying
      // and budgeting for the final binary32 coordinates. Re-measure it.
      const scale = profile.rim.reduce((m,[x,y]) => Math.max(m,Math.abs(x),Math.abs(y)),1)
      const inset = (scale+width)*2**-22
      if (width-inset <= width*(bands-1)/bands) throw Error('坐标精度不足以构建指定沟宽')
      rings[0] = offsetRing(width-inset,true,1)
      widths = measure()
    }
    if (widths.max>width) throw Error('沟宽实测超过处方上限，请复核边缘线与模型单位')
    if (report) report.grooveWidths = widths
  }
  const points = rings.flat()
  const count = points.length
  points.push(...inner)
  const n = points.length, positions = new Float32Array(6*n)
  points.forEach(([x,y,z],i) => {
    positions.set([x,y,shoulder ? z+shoulder.lip : z-gingival],3*i)
    positions.set([x,y,shoulder ? shoulder.end : z+top],3*(i+n))
  })
  const faces: number[] = []
  // Triangulate the original bends at STL precision. Keep intermediate
  // samples on the straight outer edges until the triangulation is fixed.
  const projected = points.map((p,i): XY => i<count ? project(p) : [positions[3*i],positions[3*i+1]])
  let off = 0
  for (let i=0; i<bands; i++) {
    const mid = off+rings[i].length
    const last = i+1 === bands
    const end = last ? n : mid+rings[i+1].length
    const poly = projected.slice(mid,end)
    // Each inner path must run clockwise here; only the last already does.
    if (!last) poly.reverse()
    const caps = lib.triangulate([projected.slice(off,mid),poly],1e-8,false)
    const index = (j: number) => j+off < mid || last ? j+off : end-1-(j+off-mid)
    for (const face of caps) {
      const [a,b,c] = face.map(index)
      faces.push(c,b,a, a+n,b+n,c+n)
    }
    off = mid
  }
  for (const [start,end] of [[0,rings[0].length],[count,n]]) {
    for (let a=start; a<end; a++) {
      const b = a+1 === end ? start : a+1
      faces.push(a,b,b+n, a,b+n,a+n)
    }
  }
  const cutter = own(new lib.Manifold(new lib.Mesh({
    numProp: 3, vertProperties: positions, triVerts: new Uint32Array(faces),
  })))
  if (cutter.status() !== 'NoError' || !(cutter.volume() > 0))
    throw Error('无法沿边缘线构建封闭的开沟轮廓，请检查开沟参数和模型方向')
  return cutter
}
