import type { CrossSection, Manifold, ManifoldToplevel, Vec3 } from 'manifold-3d'
import type { Report, XY } from '../types'

type Cell = { x: number; y: number; top: number }

function segment(x: number, y: number, u: number, v: number) {
  const dx = u - x, dy = v - y
  const t = Math.max(0, Math.min(1, -(x * dx + y * dy) / (dx * dx + dy * dy || 1)))
  return (x + t * dx) ** 2 + (y + t * dy) ** 2
}

// Squared distance from the cell axis to the XY projection of a triangle.
// Vertical triangles can project to a line segment or even a point.
function distance(ax: number, ay: number, bx: number, by: number, cx: number, cy: number) {
  const a = ax * by - ay * bx, b = bx * cy - by * cx, c = cx * ay - cy * ax
  if ((a > 0 && b > 0 && c > 0) || (a < 0 && b < 0 && c < 0)) return 0
  return Math.min(segment(ax, ay, bx, by), segment(bx, by, cx, cy), segment(cx, cy, ax, ay))
}

// Each prism enters from below the floor. Bound its depth conservatively
// against EVERY non-floor triangle, including gingival undercuts, sidewalls
// and any vertical cuts made to select a partial arch. The only surface
// allowed to intersect a prism is the flat bottom at z=0.
function lattice(outer: Manifold, across: number, wall: number) {
  const { min, max } = outer.boundingBox()
  const pitch = across + wall, dx = Math.sqrt(3) * pitch / 2
  const radius = across / Math.sqrt(3), reach = radius + wall
  const nx = Math.floor((max[0] - min[0]) / dx) + 1
  const ny = Math.floor((max[1] - min[1]) / pitch) + 1
  if (nx * ny > 4000) throw Error('蜂窝区域过大，请检查毫米单位或缩小打印范围')
  const columns: Cell[][] = []
  for (let i = 0; i < nx; i++) {
    const x = (min[0] + max[0]) / 2 + (i - Math.floor(nx / 2)) * dx
    const y0 = (min[1] + max[1]) / 2 + ((i % 2) / 2 - Math.floor(ny / 2)) * pitch
    columns.push(Array.from({ length: ny }, (_, j) => ({ x, y: y0 + j * pitch, top: max[2] })))
  }
  const { vertProperties: p, triVerts: f } = outer.getMesh()
  const x0 = columns[0][0].x
  for (let k = 0; k < f.length; k += 3) {
    const a = 3 * f[k], b = 3 * f[k + 1], c = 3 * f[k + 2]
    if (p[a+2] === 0 && p[b+2] === 0 && p[c+2] === 0) continue
    const z = Math.min(p[a+2], p[b+2], p[c+2])
    const ax = p[a], ay = p[a+1], bx = p[b], by = p[b+1], cx = p[c], cy = p[c+1]
    const left = Math.max(0, Math.ceil((Math.min(ax, bx, cx) - reach - x0) / dx))
    const right = Math.min(nx - 1, Math.floor((Math.max(ax, bx, cx) + reach - x0) / dx))
    for (let i = left; i <= right; i++) {
      const col = columns[i], y0 = col[0].y
      const bottom = Math.max(0, Math.ceil((Math.min(ay, by, cy) - reach - y0) / pitch))
      const top = Math.min(ny - 1, Math.floor((Math.max(ay, by, cy) + reach - y0) / pitch))
      for (let j = bottom; j <= top; j++) {
        const cell = col[j], { x, y } = cell
        if (cell.top <= z - wall || cell.top <= 0) continue
        const d2 = distance(ax-x, ay-y, bx-x, by-y, cx-x, cy-y)
        if (d2 >= reach * reach) continue
        // Circumscribed circle and triangle minimum z both underestimate
        // clearance. Only shorten a cell, never move the dental surface.
        const gap = Math.max(0, Math.sqrt(d2) - radius)
        cell.top = Math.min(cell.top, z - Math.sqrt(Math.max(0, wall * wall - gap * gap)))
      }
    }
  }
  return columns.flat().filter(({ x, y, top }) => {
    if (top < 2) return false
    const hits = outer.rayCast([x, y, -1], [x, y, top])
    return hits.length === 1 && hits[0].crossing === 1 && Math.abs(hits[0].position[2]) < 1e-5
  })
}

type Own = (part: Manifold) => Manifold
type Opening = { path: XY[]; center: XY; area: number }
type Bore = { a: XY; b: XY; link: boolean; strip: XY[] }
const length = (a: XY,b: XY) => Math.hypot(b[0]-a[0],b[1]-a[1])
const axis = (a: XY,b: XY): XY => {
  const d = length(a,b)
  return [(b[0]-a[0])/d,(b[1]-a[1])/d]
}

// Clip full-size hexagons to the inset arch. Retaining the cut hexagons at
// both walls matters: a grid of whole hexagons alone misses most incisors.
function layout(inside: CrossSection, across: number, web: number) {
  const { min,max } = inside.bounds()
  const pitch = across + web, dx = Math.sqrt(3)*pitch/2
  const r = across/Math.sqrt(3)
  const nx = Math.ceil((max[0]-min[0])/(2*dx))+1
  const ny = Math.ceil((max[1]-min[1])/(2*pitch))+1
  if ((2*nx+1)*(2*ny+1)>4000) throw Error('蜂窝区域过大，请检查毫米单位或缩小打印范围')
  const hex: XY[] = Array.from({length:6}, (_,i)=>[r*Math.cos(i*Math.PI/3),r*Math.sin(i*Math.PI/3)])
  let best: Opening[] = [], score = 0
  // Search four lattice phases. Reward usable opening area, not slivers.
  for (const a of [0,0.5]) for (const b of [0,0.5]) {
    const cells: Opening[] = []
    let total = 0
    for (let i=-nx;i<=nx;i++) for (let j=-ny;j<=ny;j++) {
      const x=(min[0]+max[0])/2 + (i+a)*dx
      const y=(min[1]+max[1])/2 + (j+b+(i%2)*0.5)*pitch
      if (x+r<min[0] || x-r>max[0] || y+r<min[1] || y-r>max[1]) continue
      const clipped = inside.intersect(hex.map(([u,v])=>[u+x,v+y] as XY))
      try {
        const area = clipped.area()
        if (area < Math.max(5,0.13*across*across)) continue
        const paths = clipped.toPolygons()
        // Reject fragmented cells, enclosed islands and thin edge slits.
        if (paths.length!==1) continue
        const core = clipped.offset(-0.78,'Miter',2)
        try {
          if (core.area()<0.25 || core.numContour()!==1) continue
        } finally { core.delete() }
        cells.push({path:paths[0],center:[x,y],area})
        total+=area
      } finally { clipped.delete() }
    }
    if (cells.length>=2 && total>score) { score=total; best=cells }
  }
  return best
}

// Confirm the circular tool starts inside the clipped opening, including
// its entire radius, before allowing it to cross a web.
function clearance([x,y]: XY, poly: XY[]) {
  let inside = false, best = Infinity
  for (let i=0;i<poly.length;i++) {
    const [a,b]=poly[i], [u,v]=poly[(i+1)%poly.length]
    if ((b>y)!==(v>y) && x<(u-a)*(y-b)/(v-b)+a) inside=!inside
    best=Math.min(best,segment(a-x,b-y,u-x,v-y))
  }
  return inside ? Math.sqrt(best) : -Math.sqrt(best)
}

function boreCenter(lib: ManifoldToplevel, opening: Opening, radius: number) {
  if (clearance(opening.center,opening.path)>radius+0.15) return opening.center
  const cell = new lib.CrossSection(opening.path)
  const inset = cell.offset(-radius-0.15,'Miter',2)
  try {
    const [path] = inset.toPolygons()
    if (!path?.length) return
    const point: XY = [0,0]
    for (const [x,y] of path) { point[0]+=x/path.length; point[1]+=y/path.length }
    if (clearance(point,opening.path)>radius+0.1) return point
  } finally { inset.delete(); cell.delete() }
}

function nearestWall(p: XY, loops: XY[][]) {
  let best=Infinity, q: XY=p
  for (const path of loops) for (let i=0;i<path.length;i++) {
    const [x,y]=path[i], [u,v]=path[(i+1)%path.length]
    const dx=u-x, dy=v-y
    const t = Math.max(0, Math.min(1, ((p[0]-x)*dx+(p[1]-y)*dy)/(dx*dx+dy*dy||1)))
    const candidate: XY = [x+t*dx,y+t*dy]
    const d=length(p,candidate)
    if (d<best) { best=d; q=candidate }
  }
  return q
}

// Minimum separation in the XY plane, including intersections.
function separation(a: XY,b: XY,c: XY,d: XY) {
  const side=([x,y]: XY,[u,v]: XY,[s,t]: XY)=>(u-x)*(t-y)-(v-y)*(s-x)
  if (side(a,b,c)*side(a,b,d)<0 && side(c,d,a)*side(c,d,b)<0) return 0
  const sq=([x,y]: XY,u: XY,v: XY)=>segment(u[0]-x,u[1]-y,v[0]-x,v[1]-y)
  return Math.sqrt(Math.min(sq(a,c,d),sq(b,c,d),sq(c,a,b),sq(d,a,b)))
}

// Only connect two cavities if a straight, vertical web separates them.
// A side port exits exactly one skirt wall. Cylinders remain below the
// scanned region and away from the bed, preserving the complete rim.
function bores(lib: ManifoldToplevel, outer: Manifold, cells: Opening[], pitch: number, radius: number, web: number) {
  const z = web+radius
  const slice = outer.slice(z)
  const loops = slice.toPolygons()
  slice.delete()
  const centers = cells.map(c=>boreCenter(lib,c,radius))
  const cuts: Bore[] = []
  const accept = (i: number,b: XY,j=-1) => {
    const a=centers[i]!, link=j>=0
    if (length(a,b)<web) return
    const [u,v]=axis(a,b)
    if (link) {
      // Cull a grazing bridge individually rather than losing the entire
      // pattern if it fails the final 3-D gap check below.
      for (const path of loops) for (let l=0;l<path.length;l++) {
        if (separation(a,b,path[l],path[(l+1)%path.length])<web+radius) return
      }
    }
    // Avoid a near miss with a third cell or a different outlet. Inside
    // the same open cell two tool axes may share the same starting point.
    for (let k=0;k<cells.length;k++) {
      if (k===i || k===j) continue
      const path=cells[k].path
      for (let l=0;l<path.length;l++) {
        if (separation(a,b,path[l],path[(l+1)%path.length])<web+radius) return
      }
    }
    // Subtract open cells from the projected cylinder before checking the
    // web between adjacent bores. Axes alone would either reject all cuts
    // sharing a chamber or allow nearly tangent holes at a clipped corner.
    const dx=v*radius, dy=-u*radius
    const envelope=new lib.CrossSection([[a[0]+dx,a[1]+dy],[b[0]+dx,b[1]+dy],
      [b[0]-dx,b[1]-dy],[a[0]-dx,a[1]-dy]])
    const material=envelope.subtract(link ? [cells[i].path,cells[j].path] : cells[i].path)
    const paths=material.toPolygons()
    material.delete(); envelope.delete()
    if (paths.length!==1) return
    const [strip]=paths
    for (const cut of cuts) {
      if (!link && !cut.link && length(b,cut.b)<pitch*0.94) return
      if (separation(a,b,cut.a,cut.b)>=web+2*radius) continue
      if (clearance(strip[0],cut.strip)>=0 || clearance(cut.strip[0],strip)>=0) return
      for (let m=0;m<strip.length;m++) for (let n=0;n<cut.strip.length;n++) {
        if (separation(strip[m],strip[(m+1)%strip.length],cut.strip[n],cut.strip[(n+1)%cut.strip.length])<web) return
      }
    }
    for (const t of [-radius,0,radius]) {
      const from: Vec3=[a[0]-v*t,a[1]+u*t,z], to: Vec3=[b[0]-v*t,b[1]+u*t,z]
      const hits=outer.rayCast(from,to)
      if (link) {
        if (hits.length) return
      } else if (hits.length!==1 || hits[0].crossing!==-1 ||
        hits[0].normal[0]*u+hits[0].normal[1]*v<0.6 || Math.abs(hits[0].normal[2])>0.05) return
    }
    cuts.push({a,b,link,strip})
  }
  for (let i=0;i<cells.length;i++) {
    const a=centers[i]
    if (!a) continue
    const q=nearestWall(a,loops)
    const d=length(a,q)
    if (d>web+pitch*0.5 || d<web+radius) continue
    const [u,v]=axis(a,q)
    accept(i,[q[0]+u*1.2,q[1]+v*1.2])
  }
  for (let i=0;i<cells.length;i++) {
    if (!centers[i]) continue
    for (let j=i+1;j<cells.length;j++) {
      const b=centers[j]
      if (b && Math.abs(length(cells[i].center,cells[j].center)-pitch)<0.01) accept(i,b,j)
    }
  }
  return cuts
}

function profiled(lib: ManifoldToplevel, own: Own, outer: Manifold, outside: Manifold,
  wall: number, report: Report, height: number, ports: boolean) {
  const { Manifold:M } = lib
  const web=wall+0.1
  // Rust translates the lowest scan vertex to 'height'. The direct join
  // descends 0.65 mm and the rounded profile blends another 0.95 mm.
  const rounded = report.baseProfile==='arch' || report.baseProfile==='smooth'
  const shoulder=height-(rounded ? 1.65 : 0.72)
  const depth=shoulder-web
  if (depth<2) return
  const floor=outer.slice(0.01), skirt=outer.slice(shoulder)
  const footprint=floor.intersect(skirt)
  const inset=footprint.offset(-web,'Round',2,48)
  const inside=inset.simplify(0.025)
  let cells: Opening[]=[], across=7.2
  try {
    if (inside.isEmpty()) return
    for (across of [7.2,5.2,3.6]) {
      cells=layout(inside,across,web)
      if (cells.length>=2) break
    }
  } finally {
    inside.delete(); inset.delete(); footprint.delete(); skirt.delete(); floor.delete()
  }
  if (cells.length<2) return
  const cutter=own(own(M.extrude(cells.map(c=>c.path),depth+1)).translate([0,0,-1]))
  // Independent solid-to-solid check, including sloped partial-arch cuts.
  if (cutter.status()!=='NoError' || cutter.isEmpty()) return
  let gap=outside.minGap(cutter,web)
  if (!(gap>=wall)) return
  const body=own(outer.subtract(cutter))
  const removed=cells.reduce((sum,c)=>sum+c.area*depth,0)
  if (body.status()!=='NoError' || Math.abs(outer.volume()-body.volume()-removed)>Math.max(.001,removed*1e-5)) return
  const radius=Math.min(1.2,(depth-web-0.13)*0.5)
  const cuts=ports && radius>=0.8 ? bores(lib,outer,cells,across+web,radius,web) : []
  let model=body, links=0, outlets=0
  const z=web+radius
  for (const link of [true,false]) {
    const group=cuts.filter(({link:internal,a,b})=>internal===link &&
      model.rayCast([...a,z],[...b,z]).length===2)
    if (!group.length) continue
    const drills=group.map(({a,b})=>{
      const [u,v]=axis(a,b)
      const tool=own(M.cylinder(length(a,b),radius,radius,32))
      return own(tool.transform([-v,u,0,0, 0,0,1,0, u,v,0,0, a[0],a[1],z,1]))
    })
    const holes=own(M.union(drills))
    if (holes.status()!=='NoError') continue
    const drillGap=link ? outside.minGap(holes,web) : z-radius
    if (!(drillGap>=wall)) continue
    const next=own(model.subtract(holes))
    if (next.status()!=='NoError' || next.isEmpty() || next.volume()>=model.volume() ||
      group.some(({a,b})=>next.rayCast([...a,z],[...b,z]).length!==0) ||
      next.genus()!==model.genus()+group.length) continue
    model=next
    gap=Math.min(gap,drillGap)
    if (link) links=group.length
    else outlets=group.length
  }
  report.cells=cells.length
  report.wall=gap
  report.honeycomb={across,ports:outlets,links,diameter:links+outlets ? radius*2 : 0}
  return model
}

export function honeycomb(lib: ManifoldToplevel, own: Own,
  outer: Manifold, wall: number, report: Report, height: number,
  variant: 'connected' | 'open' | 'compact' = 'connected') {
  if (!(wall >= 1 && wall <= 4)) throw Error('蜂窝壁厚应在 1 – 4 mm 之间')
  const { Manifold: M } = lib
  const { min, max } = outer.boundingBox()
  const boxSize: Vec3 = [max[0] - min[0] + 2, max[1] - min[1] + 2, max[2] + 1]
  const box = own(own(M.cube(boxSize)).translate([min[0] - 1, min[1] - 1, 0.001]))
  const outside = own(box.subtract(outer))
  if (outside.status() !== 'NoError' || outside.isEmpty()) throw Error('蜂窝侧壁校核失败，请检查模型外形')
  if (variant!=='compact') {
    const result=profiled(lib,own,outer,outside,wall,report,height,variant==='connected')
    if (result) return result
  }
  // Very short or narrow arches retain the conservative variable-depth
  // lattice, with the same independent wall and through-floor checks.
  const safety = wall + 0.03
  let across = 2.4
  let cells = lattice(outer, across, safety)
  if (cells.length < 2) {
    across = 2
    cells = lattice(outer, across, safety)
  }
  if (cells.length < 2) throw Error('当前范围无法布置足够的贯穿蜂窝，请调整壁厚或打印范围')
  const r = across / Math.sqrt(3)
  const hexagon: XY[] = Array.from({ length: 6 }, (_, j) =>
    [r * Math.cos(j * Math.PI / 3), r * Math.sin(j * Math.PI / 3)])
  const tools = cells.map(({ x, y, top }) => own(own(M.extrude(hexagon, top + 1)).translate([x, y, -1])))
  const cutter = own(M.union(tools))
  // Independent check of actual prism-to-surface separation. Adjacent
  // parallel hexagon flats are separated by the web thickness "safety".
  const gap = outside.minGap(cutter, safety)
  if (outside.status() !== 'NoError' || outside.isEmpty() || cutter.status() !== 'NoError' || !(gap >= wall))
    throw Error('蜂窝距模型外表面的距离不足，请调整方向或壁厚')
  const result = own(outer.subtract(cutter))
  const removed = cells.reduce((sum, cell) => sum + cell.top, 0) * (Math.sqrt(3) / 2) * across ** 2
  if (Math.abs(outer.volume() - result.volume() - removed) > Math.max(0.001, removed * 1e-5))
    throw Error('蜂窝开孔未完整贯通底面，请调整方向或壁厚')
  report.wall = gap
  report.cells = cells.length
  report.honeycomb = { across, ports: 0, links: 0, diameter: 0 }
  return result
}
