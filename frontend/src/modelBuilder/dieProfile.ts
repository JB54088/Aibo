import type { Manifold, ManifoldToplevel, Vec3 } from 'manifold-3d'
import type { Finish, XY } from './types'

type Groove = NonNullable<Finish['groove']>
type Profile = {
  rim: Vec3[]
  center: XY
  minZ: number
  maxZ: number
  offset: (distance: number) => XY[]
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
  function offset(distance: number): XY[] {
    if (!Number.isFinite(distance)) throw Error('代型轮廓偏移无效')
    if (!distance) return polygon.slice()
    // Rounded parallel offsets also handle concavities. Simplify only the
    // generated outer contour (at most 1 µm), never the preparation margin.
    const src = new lib.CrossSection(polygon)
    const expanded = src.offset(distance,'Round',2,96)
    const clean = expanded.simplify(Math.min(0.001,Math.abs(distance)/100))
    try {
      const paths = clean.toPolygons()
      if (paths.length !== 1 || paths[0].length < 3)
        throw Error('代型轮廓偏移后断裂或形成内孔，请减小偏移或检查边缘线')
      return paths[0]
    } finally { clean.delete(); expanded.delete(); src.delete() }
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
  profile: Profile, {width, gingival, top}: Groove): Manifold {
  if (!(width >= 0.01 && width <= 5 && gingival >= 0 && gingival <= 5 &&
        top >= 0 && top <= 5 && gingival+top > 0))
    throw Error('代型开沟宽度须为 0.01–5 mm，向龈端和向颌面距离须为 0–5 mm，且不能同时为零')
  const inner = profile.rim.slice().reverse()
  // A straight XY span can still have a strongly varying Z on the margin.
  // Probe at 0.25 mm intervals and subdivide where the measured elevation
  // differs by over 1 µm from the linear edge. Quantise corners before
  // subdivision so all inserted points on one straight edge stay collinear.
  const path = profile.offset(width)
  const outer: Vec3[] = path.map(([x,y]) => [Math.fround(x),Math.fround(y),heightAt(profile.rim,[x,y])])
  const points: Vec3[] = []
  function sample(a: Vec3, b: Vec3) {
    const [x,y,z] = a, [u,v,w] = b
    const count = Math.ceil(Math.hypot(u-x,v-y)/0.25)
    let split: Vec3 | undefined, error = 0.001
    for (let k=1; k<count; k++) {
      const t = k/count, p: XY = [x+(u-x)*t,y+(v-y)*t]
      const h = heightAt(profile.rim,p), d = Math.abs(h-z-(w-z)*t)
      if (d > error) { error = d; split = [p[0],p[1],h] }
    }
    if (split) {
      sample(a,split)
      sample(split,b)
    } else points.push(a)
  }
  outer.forEach((p,i)=>sample(p,outer[(i+1)%outer.length]))
  const count = points.length
  points.push(...inner)
  const n = points.length, positions = new Float32Array(6*n)
  points.forEach(([x,y,z],i) => {
    positions.set([x,y,z-gingival],3*i)
    positions.set([x,y,z+top],3*(i+n))
  })
  const faces: number[] = []
  // Triangulate the original bends at STL precision. Keep intermediate
  // samples on the straight outer edges until the triangulation is fixed.
  const projected = points.map((p,i): XY => i<count ? project(p) : [positions[3*i],positions[3*i+1]])
  const caps = lib.triangulate([projected.slice(0,count),projected.slice(count)],1e-8,false)
  for (const [a,b,c] of caps) faces.push(c,b,a, a+n,b+n,c+n)
  for (const [start,end] of [[0,count],[count,n]]) {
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
