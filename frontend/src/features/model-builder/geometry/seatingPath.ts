import type { Surface } from './crownFit'

type Point = [number, number, number]
export type SeatingPath = {
  /** Start offset in mm from the final crown pose, along the withdrawal axis. */
  travel: number
  /** Offset remaining at first surface contact, including exact tangency. */
  first?: number
  /** Contact on the stationary part in print coordinates. */
  point?: Point
  /** Same contact in the unrotated scan, and the matching crown point at rest. */
  scanPoint?: Point
  crownPoint?: Point
  /** Signed lateral distance to the projected margin, positive outside. */
  marginDistance?: number
  stage?: 'path' | 'endpoint'
}

function unit(p: Point): Point {
  const size = Math.hypot(...p)
  if (p.length !== 3 || !(size > 0) || !Number.isFinite(size)) throw Error('就位方向无效，请重新确认就位轴')
  return [p[0]/size, p[1]/size, p[2]/size]
}

function project({ positions:p, indices:f }: Surface, origin: Point, u: Point, v: Point, w: Point) {
  if (!p.length || p.length%3 || !f.length || f.length%3)
    throw Error('就位检查需要有效的三角网格')
  const xyz = new Float64Array(p.length)
  let left = Infinity, bottom = Infinity, low = Infinity
  let right = -Infinity, top = -Infinity, high = -Infinity
  for (let i=0; i<p.length; i+=3) {
    const x = p[i]-origin[0], y = p[i+1]-origin[1], z = p[i+2]-origin[2]
    const a = xyz[i]   = u[0]*x + u[1]*y + u[2]*z
    const b = xyz[i+1] = v[0]*x + v[1]*y + v[2]*z
    const h = xyz[i+2] = w[0]*x + w[1]*y + w[2]*z
    left = Math.min(left,a); right = Math.max(right,a)
    bottom = Math.min(bottom,b); top = Math.max(top,b)
    low = Math.min(low,h); high = Math.max(high,h)
  }
  if (![left,right,bottom,top,low,high].every(Number.isFinite)) throw Error('就位检查的坐标无效')
  for (let i=0; i<f.length; i++) if (f[i]>=p.length/3) throw Error('就位检查的三角面索引无效')
  return {xyz,left,right,bottom,top,low,high}
}

export function seatingFrame(axis: Point) {
  const w = unit(axis)
  const u = unit(Math.abs(w[2]) > 0.8 ? [0,w[2],-w[1]] : [w[1],-w[0],0])
  const v: Point = [w[1]*u[2]-w[2]*u[1], w[2]*u[0]-w[0]*u[2], w[0]*u[1]-w[1]*u[0]]
  return {u,v,w}
}

// Move the entire rigid crown from +axis back to its designed position. At
// contact, the projection perpendicular to the axis must coincide and the
// remaining translation equals target height minus crown height. Over the
// intersection of two projected triangles this is a linear maximisation:
// every extremum is a vertex against a face or a crossing of two edges.
// Thus a transient contact cannot fall between sampled poses. A zero-volume
// touch also counts here; final material overlap is checked independently.
export function seatingPath(crown: Surface, target: Surface, axis: Point): SeatingPath {
  const {u,v,w} = seatingFrame(axis)
  const origin: Point = [crown.positions[0],crown.positions[1],crown.positions[2]]
  const a = project(crown,origin,u,v,w), b = project(target,origin,u,v,w)
  // 1 mm of free approach above globally disjoint axial bounds.
  const travel = 1+Math.max(0,b.high-a.low)
  const extent = Math.max(a.right-a.left, a.top-a.bottom)
  // Bound roundoff of projection in binary64, not a clinical contact tolerance.
  const eps = 64*Number.EPSILON*Math.max(1,extent,a.high-a.low,b.right-b.left,b.top-b.bottom,
    Math.abs(b.low),Math.abs(b.high))
  if (b.high < a.low-eps || b.left > a.right+eps || b.right < a.left-eps ||
      b.bottom > a.top+eps || b.top < a.bottom-eps) return { travel }

  const p = a.xyz, q = b.xyz, f = crown.indices, g = target.indices
  let best = -eps, hx = 0, hy = 0, hz = 0
  function contact(x: number, y: number, crownZ: number, targetZ: number) {
    const t = targetZ-crownZ
    if (t <= best) return
    best = t
    hx = x; hy = y; hz = targetZ
  }

  // Collinear projections occur on walls parallel to the path. At a given
  // projected vertex, the extreme heights are on edges, including edges
  // projected to a single point. Also handles parallel overlapping segments.
  function onEdge(x: number, y: number, h: number, tri: Float64Array, i: number, j: number, moving: boolean) {
    const dx = tri[j]-tri[i], dy = tri[j+1]-tri[i+1]
    const ax = x-tri[i], ay = y-tri[i+1], length2 = dx*dx+dy*dy
    const t = length2 ? Math.min(1,Math.max(0,(ax*dx+ay*dy)/length2)) : 0
    if ((ax-t*dx)**2 + (ay-t*dy)**2 > eps*eps) return
    const z = tri[i+2]+t*(tri[j+2]-tri[i+2])
    if (moving) contact(x,y,h,z)
    else contact(x,y,z,h)
  }

  function vertex(x: number, y: number, h: number, tri: Float64Array, i: number, j: number, k: number,
    moving: boolean) {
    const ax = x-tri[i], ay = y-tri[i+1]
    const bx = tri[j]-tri[i], by = tri[j+1]-tri[i+1]
    const cx = tri[k]-tri[i], cy = tri[k+1]-tri[i+1]
    const d = bx*cy-by*cx
    const roundoff = eps*(Math.abs(bx)+Math.abs(by)+Math.abs(cx)+Math.abs(cy))
    const s = ax*cy-ay*cx, t = bx*ay-by*ax
    if (Math.abs(d)>roundoff) {
      if (d>0 ? (s < -roundoff || t < -roundoff || s+t > d+roundoff)
        : (s > roundoff || t > roundoff || s+t < d-roundoff)) return
    }
    if (d !== 0 && s/d >= 0 && t/d >= 0 && (s+t)/d <= 1) {
      const z = tri[i+2]+(s/d)*(tri[j+2]-tri[i+2])+(t/d)*(tri[k+2]-tri[i+2])
      if (moving) contact(x,y,h,z)
      else contact(x,y,z,h)
      if (Math.abs(d)>roundoff) return
    }
    onEdge(x,y,h,tri,i,j,moving)
    onEdge(x,y,h,tri,j,k,moving)
    onEdge(x,y,h,tri,k,i,moving)
  }

  function crossEdges(i: number, j: number, k: number, l: number) {
    const ax = p[j]-p[i], ay = p[j+1]-p[i+1]
    const bx = q[l]-q[k], by = q[l+1]-q[k+1]
    const d = ax*by-ay*bx
    if (!d) return // Collinear extrema are covered by vertex contacts.
    const dx = q[k]-p[i], dy = q[k+1]-p[i+1]
    const s = (dx*by-dy*bx)/d, t = (dx*ay-dy*ax)/d
    if (s < 0 || s > 1 || t < 0 || t > 1) return
    contact(q[k]+t*bx,q[k+1]+t*by,p[i+2]+s*(p[j+2]-p[i+2]),q[k+2]+t*(q[l+2]-q[k+2]))
  }

  // Spatial hash of the crown footprint. The cells filter pairs only; their
  // dimensions do not limit the lateral or axial resolution of the test.
  const count = f.length/3
  const boxes = new Float64Array(count*5)
  const seen = new Uint32Array(count)
  let widths = 0, areas = 0
  for (let i=0; i<f.length; i+=3) {
    const j = 3*f[i], k = 3*f[i+1], l = 3*f[i+2], base = i/3*5
    const low = boxes[base+4] = Math.min(p[j+2],p[k+2],p[l+2])
    if (low > b.high+eps) continue
    const left = boxes[base] = Math.min(p[j],p[k],p[l])-eps
    const right = boxes[base+1] = Math.max(p[j],p[k],p[l])+eps
    const bottom = boxes[base+2] = Math.min(p[j+1],p[k+1],p[l+1])-eps
    const top = boxes[base+3] = Math.max(p[j+1],p[k+1],p[l+1])+eps
    widths += (right-left)+(top-bottom)
    areas += (right-left)*(top-bottom)
  }
  // A bounding rectangle spans at most (2+w*scale)*(2+h*scale) cells.
  // Bound memory even for pathological meshes of long overlapping faces.
  let size = Math.max(8,Math.min(160,Math.ceil(Math.sqrt(count/4))))
  let scale = size/Math.max(extent,eps)
  while (size>4 && 4*count + 2*widths*scale + areas*scale*scale > 32*count) {
    size = Math.ceil(size/2)
    scale = size/Math.max(extent,eps)
  }
  const col = (x: number) => Math.min(size-1,Math.max(0,Math.floor((x-a.left)*scale)))
  const row = (y: number) => Math.min(size-1,Math.max(0,Math.floor((y-a.bottom)*scale)))
  const grid: number[][] = Array.from({length:size*size},()=>[])
  for (let i=0; i<f.length; i+=3) {
    const base = i/3*5
    if (boxes[base+4] > b.high+eps) continue
    const x0=col(boxes[base]), x1=col(boxes[base+1]), y0=row(boxes[base+2]), y1=row(boxes[base+3])
    for (let y=y0; y<=y1; y++) for (let x=x0; x<=x1; x++) grid[y*size+x].push(i)
  }
  for (let i=0; i<g.length; i+=3) {
    const d=3*g[i], e=3*g[i+1], h=3*g[i+2]
    const high = Math.max(q[d+2],q[e+2],q[h+2])
    if (high-a.low <= best) continue
    const left=Math.min(q[d],q[e],q[h]), right=Math.max(q[d],q[e],q[h])
    if (left > a.right+eps || right < a.left-eps) continue
    const bottom=Math.min(q[d+1],q[e+1],q[h+1]), top=Math.max(q[d+1],q[e+1],q[h+1])
    if (bottom > a.top+eps || top < a.bottom-eps) continue
    const x0=col(left), x1=col(right), y0=row(bottom), y1=row(top)
    for (let y=y0; y<=y1; y++) for (let x=x0; x<=x1; x++) {
      for (const n of grid[y*size+x]) {
        const index = n/3, base = index*5
        if (seen[index] === i+1) continue
        seen[index] = i+1
        if (high-boxes[base+4] <= best || left>boxes[base+1] || right<boxes[base] ||
            bottom>boxes[base+3] || top<boxes[base+2]) continue
        const j=3*f[n], k=3*f[n+1], l=3*f[n+2]
        vertex(p[j],p[j+1],p[j+2],q,d,e,h,true)
        vertex(p[k],p[k+1],p[k+2],q,d,e,h,true)
        vertex(p[l],p[l+1],p[l+2],q,d,e,h,true)
        vertex(q[d],q[d+1],q[d+2],p,j,k,l,false)
        vertex(q[e],q[e+1],q[e+2],p,j,k,l,false)
        vertex(q[h],q[h+1],q[h+2],p,j,k,l,false)
        crossEdges(j,k,d,e); crossEdges(j,k,e,h); crossEdges(j,k,h,d)
        crossEdges(k,l,d,e); crossEdges(k,l,e,h); crossEdges(k,l,h,d)
        crossEdges(l,j,d,e); crossEdges(l,j,e,h); crossEdges(l,j,h,d)
      }
    }
  }
  if (best === -eps) return { travel }
  const point = [0,1,2].map(i=>origin[i]+u[i]*hx+v[i]*hy+w[i]*hz) as Point
  return { travel, point, first:best>eps ? best : 0, stage:best>eps ? 'path' : 'endpoint' }
}
