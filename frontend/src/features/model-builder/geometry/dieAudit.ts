import type { Geometry, XY } from '../types'

type Surface = Pick<Geometry, 'positions' | 'indices'>
type Point = [number, number, number]
type Face = {
  v: Point[]
  x0: number; x1: number; y0: number; y1: number; z0: number; z1: number
  visited: number
}

function face({ positions: p, indices }: Surface, i: number): Face {
  const point = (k: number): Point => [p[k], p[k+1], p[k+2]]
  const a = point(3*indices[i]), b = point(3*indices[i+1]), c = point(3*indices[i+2])
  return {
    v: [a,b,c], visited: -1,
    x0: Math.min(a[0],b[0],c[0]), x1: Math.max(a[0],b[0],c[0]),
    y0: Math.min(a[1],b[1],c[1]), y1: Math.max(a[1],b[1],c[1]),
    z0: Math.min(a[2],b[2],c[2]), z1: Math.max(a[2],b[2],c[2]),
  }
}

// Distance from the origin to a convex polygon, including degenerate
// projections of vertical triangles (one point or one segment).
function hullDistance(points: XY[]) {
  if (!points.length) throw Error('无法核对代型拔出方向')
  if (points.length === 1) return Math.hypot(...points[0])
  points.sort((a,b) => a[0]-b[0] || a[1]-b[1])
  const hull: XY[] = []
  function push(p: XY, start: number) {
    while (hull.length >= start + 2) {
      const a = hull[hull.length-2], b = hull[hull.length-1]
      if ((b[0]-a[0])*(p[1]-a[1]) > (b[1]-a[1])*(p[0]-a[0])) break
      hull.pop()
    }
    hull.push(p)
  }
  for (const p of points) push(p,0)
  const start = hull.length-1
  for (let i=points.length-2; i>=0; i--) push(points[i],start)
  let inside = hull.length > 3, min = Infinity
  for (let i=1; i<hull.length; i++) {
    const [x,y] = hull[i-1], [u,v] = hull[i]
    if (x*v < y*u) inside = false
    const dx = u-x, dy = v-y, length2 = dx*dx + dy*dy
    const t = length2 ? Math.min(1, Math.max(0, -(x*dx + y*dy)/length2)) : 0
    min = Math.min(min, (x+t*dx)**2 + (y+t*dy)**2)
  }
  return inside ? 0 : Math.sqrt(min)
}

// A point a on the die can meet b on the model during +Z extraction iff
// b.z >= a.z and their XY projections coincide. Clip the product of the
// two triangles by that height inequality, then project (b-a) onto XY.
// The vertices are surviving vertex pairs and edge/vertex crossings at
// equal height. This includes all travel distances, also between samples.
function sweepGap(die: Face, model: Face) {
  const points: XY[] = []
  function edge(p: Point, q: Point, r: Point, sign: number) {
    if ((q[2]-p[2])*(r[2]-p[2]) >= 0) return
    const t = (p[2]-q[2])/(r[2]-q[2])
    points.push([sign*(q[0]-p[0]+t*(r[0]-q[0])), sign*(q[1]-p[1]+t*(r[1]-q[1]))])
  }
  for (let i=0; i<3; i++) for (let j=0; j<3; j++) {
    const a = die.v[i], b = model.v[j]
    if (b[2] >= a[2]) points.push([b[0]-a[0], b[1]-a[1]])
    edge(a,b,model.v[(j+1)%3],1)
    edge(b,a,die.v[(i+1)%3],-1)
  }
  return hullDistance(points)
}

// Clip a potential floor triangle to the vertical prism of a pin end
// triangle. A raised edge inside the footprint can limit the axial gap
// even when all of the floor triangle's vertices lie outside it.
function floorHeight(cap: Face, floor: Face) {
  let polygon = floor.v
  for (let i=0; i<3 && polygon.length; i++) {
    const [x,y] = cap.v[i], [u,v] = cap.v[(i+1)%3]
    const side = (p: Point) => (u-x)*(p[1]-y)-(v-y)*(p[0]-x)
    const sign = Math.sign(side(cap.v[(i+2)%3]))
    if (!sign) throw Error('定位柱底面退化')
    const clipped: Point[] = []
    for (let j=0; j<polygon.length; j++) {
      const a = polygon[j], b = polygon[(j+1)%polygon.length]
      const d = sign*side(a), e = sign*side(b)
      if (d >= 0) clipped.push(a)
      if (d*e < 0) {
        const t = d/(d-e)
        clipped.push([a[0]+t*(b[0]-a[0]),a[1]+t*(b[1]-a[1]),a[2]+t*(b[2]-a[2])])
      }
    }
    polygon = clipped
  }
  return Math.max(...polygon.map(p => p[2]))
}

/** Audit the actual binary32 STL surfaces after the static volume and
 * topology checks. The flat seat is intentional contact at travel zero.
 * The keyed pin must also have axial room above the blind hole floor.
 */
export function auditDie(model: Surface, die: Surface, seatZ: number, clearance: number) {
  const seat = Math.fround(seatZ)
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity, tip = Infinity
  for (let i=0; i<die.positions.length; i+=3) {
    const x = die.positions[i], y = die.positions[i+1]
    x0 = Math.min(x0,x); x1 = Math.max(x1,x)
    y0 = Math.min(y0,y); y1 = Math.max(y1,y)
    tip = Math.min(tip,die.positions[i+2])
  }
  if (!(tip < seat && clearance >= 0.05 && clearance <= 0.4))
    throw Error('定位柱或配合间隙无效')
  // Index only the neighbourhood of the insert. The search radius exceeds
  // the largest nominal lateral clearance. An unmeasurable fit fails closed.
  const radius = 0.5
  const col = (x: number) => Math.floor((Math.min(x1+radius,Math.max(x0-radius,x))-x0)/radius)+1
  const row = (y: number) => Math.floor((Math.min(y1+radius,Math.max(y0-radius,y))-y0)/radius)+1
  const stride = col(x1+radius)+1
  const cells = new Map<number,Face[]>()
  let top = -Infinity
  for (let i=0; i<model.indices.length; i+=3) {
    const b = face(model,i)
    top = Math.max(top,b.z1)
    if (b.x1 < x0-radius || b.x0 > x1+radius || b.y1 < y0-radius || b.y0 > y1+radius) continue
    for (let y=row(b.y0); y<=row(b.y1); y++) for (let x=col(b.x0); x<=col(b.x1); x++) {
      const key = y*stride+x, list = cells.get(key)
      if (list) list.push(b)
      else cells.set(key,[b])
    }
  }

  let bodyGap = Infinity, pinGap = Infinity, axialGap = Infinity, supported = false
  for (let i=0; i<die.indices.length; i+=3) {
    const a = face(die,i)
    const pin = a.z0 < seat
    const r = Math.min(radius,pin ? pinGap : bodyGap)
    for (let y=row(a.y0-r); y<=row(a.y1+r); y++) for (let x=col(a.x0-r); x<=col(a.x1+r); x++) {
      const list = cells.get(y*stride+x)
      if (!list) continue
      for (const b of list) {
        if (b.visited === i) continue
        b.visited = i
        if (b.x1 < a.x0-r || b.x0 > a.x1+r || b.y1 < a.y0-r || b.y0 > a.y1+r) continue
        if (a.z1 === tip && b.z0 < tip && tip-b.z1 < axialGap)
          axialGap = Math.min(axialGap,tip-floorHeight(a,b))
        if (b.z1 < a.z0) continue
        if (!pin && b.z1 <= seat) {
          if (!supported && b.z0 === seat && a.z1 === seat) supported = sweepGap(a,b) === 0
          continue
        }
        const gap = sweepGap(a,b)
        if (pin) pinGap = Math.min(pinGap,gap)
        else bodyGap = Math.min(bodyGap,gap)
      }
    }
  }
  if (!supported || !Number.isFinite(axialGap) || !(bodyGap <= radius && pinGap <= radius))
    throw Error('未找到完整的代型承托、定位孔或配合面，请调整分区位置')
  const dieGap = Math.min(bodyGap,pinGap,axialGap)
  const zone = dieGap === axialGap ? '定位柱底部' : dieGap === pinGap ? '定位柱侧面' : '代型侧面'
  // Allow only coordinate quantisation in the two binary32 meshes.
  const ulp = Math.max(1,Math.abs(x0),Math.abs(y0),Math.abs(x1),Math.abs(y1),top) * 2**-23
  if (dieGap <= ulp) throw Error(zone+'沿打印方向拔出时发生干涉，请调整方向或分区')
  if (dieGap + ulp < clearance)
    throw Error(zone+'最小间隙 '+dieGap.toFixed(5)+' mm，低于设定值 '+clearance+' mm，请调整分区或方向')
  return { dieTravel: top-tip, dieGap }
}
