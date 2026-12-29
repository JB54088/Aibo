import type { ManifoldToplevel, Vec3 } from 'manifold-3d'
import type { XY } from '../types'

type Sample = { p: XY; nx: number; ny: number; length: number; limit: number }

// First exit on the outward normal, allowing a non-star-shaped collar.
// The same ray can meet the far bank of a narrow reentrant margin.
export function firstExit(path: XY[], x: number, y: number, nx: number, ny: number) {
  let nearest = Infinity
  for (let i=0; i<path.length; i++) {
    const [a,b] = path[i], [c,d] = path[(i+1)%path.length]
    const dx = c-a, dy = d-b, det = nx*dy-ny*dx
    if (Math.abs(det)<1e-12) continue
    const t = ((a-x)*ny-(b-y)*nx)/det
    if (t<0 || t>1) continue
    const s = ((a-x)*dy-(b-y)*dx)/det
    if (s>1e-7 && s<nearest) nearest = s
  }
  return nearest
}

function distance(path: XY[], x: number, y: number) {
  let best = Infinity
  for (let i=0; i<path.length; i++) {
    const [a,b] = path[i], [c,d] = path[(i+1)%path.length]
    const dx = c-a, dy = d-b
    const t = Math.max(0,Math.min(1,((x-a)*dx+(y-b)*dy)/(dx*dx+dy*dy || 1)))
    best = Math.min(best,(x-a-t*dx)**2 + (y-b-t*dy)**2)
  }
  return Math.sqrt(best)
}

// Construct nested bands from a single width field in millimetres
// along the local outward normals.
export function variableGroove(lib: ManifoldToplevel, rim: Vec3[], contour: XY[],
  width: number, gingival: number, taper: number, reference?: Vec3[], avoid?: XY[][]) {
  const polygon: XY[] = rim.map(([x,y])=>[x,y])
  // The protected prep silhouette may extend beyond the margin. Start all
  // nested tool bands on this silhouette, but budget and measure the
  // prescription from the actual margin so the outer bank never expands.
  const nominal: XY[] = reference?.map(([x,y])=>[x,y]) ?? polygon
  const samples: Sample[] = []
  // The wall tapers below the lowest margin. Reserve 0.10 mm of support
  // even at the deepest cut, plus a small budget for polygon discretisation.
  const reserve = 0.10 + gingival*Math.tan(taper*Math.PI/180)
  // Bound sag across a 0.08 mm sample chord at the minimum 0.20 mm
  // offset (4.1 µm), including ring simplification and STL rounding.
  const inset = reserve+0.006
  const main = new lib.CrossSection(contour)
  const safe = main.offset(-inset,'Round',2,96)
  const centre = new lib.CrossSection(polygon)
  const outside = centre.subtract(safe)
  try {
    if (!outside.isEmpty()) throw Error('代型外扩不足，无法在沟外保留 0.10 mm 支承，请增加轮廓外扩或减小锥度')
  } finally { outside.delete(); centre.delete(); safe.delete(); main.delete() }
  for (let i=0; i<polygon.length; i++) {
    const [x,y] = polygon[i], [u,v] = polygon[(i+1)%polygon.length]
    const dx = u-x, dy = v-y, length = Math.hypot(dx,dy)
    const n = Math.ceil(length/0.08)
    for (let j=0; j<n; j++) {
      const px = x+dx*j/n, py = y+dy*j/n
      let available = distance(contour,px,py)-inset
      // On a second pass treat a detached crest like a local wall. Keep a
      // support strip under it and leave the far side at the original width.
      if (avoid) for (const bank of avoid)
        available = Math.min(available,distance(bank,px,py)-inset)
      const setback = reference ? distance(nominal,px,py) : 0
      samples.push({ p:[px,py], nx:dy/length, ny:-dx/length,
        length:length/n, limit:Math.min(width-setback,available) })
    }
  }
  const n = samples.length
  // Limit both banks of a narrow inlet before the offsets touch each
  // other. Ignore incident edges at a corner (their normals meet at zero).
  for (let i=0; i<n; i++) {
    const a = samples[i], b = samples[(i+1)%n]
    const [x,y] = a.p
    const ux = x-a.ny*a.length/2, uy = y+a.nx*a.length/2
    const gap = firstExit(polygon,ux,uy,a.nx,a.ny)
    if (gap>=2.5*width) continue
    const vx = ux+gap*a.nx, vy = uy+gap*a.ny
    // A transverse edge near an inside corner is not an opposite bank.
    for (let k=0; k<polygon.length; k++) {
      const [px,py] = polygon[k], [qx,qy] = polygon[(k+1)%polygon.length]
      const dx = qx-px, dy = qy-py, len = Math.hypot(dx,dy)
      if ((a.nx*dy-a.ny*dx)/len > -0.65) continue
      if (Math.abs((vx-px)*dy-(vy-py)*dx)>1e-7*len) continue
      const along = (vx-px)*dx+(vy-py)*dy
      if (along < -1e-7 || along > len*len+1e-7) continue
      a.limit = Math.min(a.limit,0.4*gap)
      b.limit = Math.min(b.limit,0.4*gap)
      break
    }
  }
  // Propagate the tightest bound cyclically in both directions. Smooth
  // with an upper obstacle so no local width exceeds the available stock.
  for (let i=0; i<2*n; i++) {
    const a = samples[i%n], b = samples[(i+1)%n]
    b.limit = Math.min(b.limit,a.limit+0.5*a.length)
  }
  for (let i=2*n-1; i>=0; i--) {
    const a = samples[i%n], b = samples[(i+1)%n]
    a.limit = Math.min(a.limit,b.limit+0.5*a.length)
  }
  for (let k=0; k<3; k++) {
    const values = samples.map(s=>s.limit)
    samples.forEach((s,i) => {
      const prev = (i+n-1)%n, next = (i+1)%n
      const t = samples[prev].length/(samples[prev].length+s.length)
      s.limit = Math.min(s.limit,(s.limit+values[prev]*(1-t)+values[next]*t)/2)
    })
  }
  const min = samples.reduce((m,s)=>Math.min(m,s.limit),width)
  if (!(min>=0.01-1e-8)) throw Error('局部沟宽不足 0.01 mm，请检查边缘线凹部或增加轮廓外扩')

  // Budget the simplifier's 0.5 µm chord tolerance and STL rounding
  // inside the prescribed cap, only when a variable field is needed.
  const variable = min < width-1e-8
  if (variable) for (const sample of samples) sample.limit = reference
    ? sample.limit-0.0006 : Math.min(sample.limit,width-0.0006)
  if (reference && samples.some(s=>s.limit<0.01))
    throw Error('保护轮廓外的有效沟宽不足 0.01 mm，请检查边缘线与轮廓外扩')
  function ring(fraction: number) {
    // Join the tapered strips with round sectors on convex turns.
    // Positive winding resolves overlapping strips at concave corners.
    const paths: XY[][] = [samples.map(s=>s.p)]
    const corners = Math.max(96,Math.ceil(Math.PI*Math.sqrt(width/0.001)))
    samples.forEach((a,i)=>{
      const b = samples[(i+1)%n], [x,y] = a.p, [u,v] = b.p
      const r = fraction*a.limit, s = fraction*b.limit
      const start: XY = [x+r*a.nx,y+r*a.ny], end: XY = [u+s*a.nx,v+s*a.ny]
      paths.push([a.p,start,end,b.p])
      const angle = Math.atan2(a.nx*b.ny-a.ny*b.nx,a.nx*b.nx+a.ny*b.ny)
      if (angle<=1e-9) return
      const count = Math.ceil(angle*corners/(2*Math.PI))
      const arc: XY[] = [b.p,end]
      for (let j=1; j<count; j++) {
        const d = Math.atan2(a.ny,a.nx)+angle*j/count
        arc.push([u+s*Math.cos(d),v+s*Math.sin(d)])
      }
      arc.push([u+s*b.nx,v+s*b.ny])
      paths.push(arc)
    })
    const band = new lib.CrossSection(paths)
    const clean = band.simplify(Math.min(0.0005,min*fraction/100))
    try {
      const rings = clean.toPolygons()
      if (rings.length!==1 || rings[0].length<3)
        throw Error('局部沟宽轮廓断裂或形成内孔，请复核边缘线和沟宽')
      return rings[0]
    } finally { clean.delete(); band.delete() }
  }

  function measure(path: XY[]) {
    let low = Infinity, high = 0, limited = 0, total = 0
    for (let i=0; i<path.length; i++) {
      const [x,y] = path[i], [u,v] = path[(i+1)%path.length]
      const count = Math.ceil(Math.hypot(u-x,v-y)/0.05)
      for (let j=0; j<count; j++) {
        const px=x+(u-x)*j/count, py=y+(v-y)*j/count
        if (distance(contour,px,py) < reserve-1e-5 ||
            avoid?.some(bank=>distance(bank,px,py) < reserve-1e-5))
          throw Error('开沟外侧支承空间不足，请增加代型外扩或减小锥度')
        const d = distance(nominal,px,py)
        low = Math.min(low,d)
        high = Math.max(high,d)
        total++
        if (d<width-0.001) limited++
      }
    }
    return { min:low, max:high, limited, samples:total, path }
  }
  return { ring:variable ? ring : undefined, measure }
}
