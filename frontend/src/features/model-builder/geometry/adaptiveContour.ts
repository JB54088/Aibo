import type { CrossSection, ManifoldToplevel, Vec3 } from 'manifold-3d'
import type { XY } from '../types'

// Sweep a variable-radius disk around the closed margin. The distance from
// each centre to a high scan sample bounds its radius; allow for the socket
// AND a 0.05 mm probing reserve. Never consume the protected 0.20 mm band.
// No radial sorting about a tooth centroid: concave margins remain usable.
export function adaptiveContour(lib: ManifoldToplevel, rim: Vec3[], nominal: XY[],
  width: number, socket: number, avoid: XY[]) {
  const centres: { x:number; y:number; r:number; s:number }[] = []
  let length = 0
  rim.forEach(([x,y],i) => {
    const [u,v] = rim[(i+1)%rim.length]
    const len = Math.hypot(u-x,v-y), steps = Math.ceil(len/0.1)
    for (let j=0; j<steps; j++) {
      const px = x+(u-x)*j/steps, py = y+(v-y)*j/steps
      let d2 = (width+socket+0.05)**2
      for (const q of avoid) d2 = Math.min(d2,(q[0]-px)**2+(q[1]-py)**2)
      const r = Math.max(0.2, Math.min(width,Math.sqrt(d2)-socket-0.05))
      centres.push({x:px,y:py,r,s:length+len*j/steps})
    }
    length += len
  })
  // Smooth the transition at *both* ends of a reduced region, respecting
  // the cyclic seam and local obstacle bounds. Weight by represented length
  // so non-uniform input spacing does not bias the shoulder of the cut.
  const n = centres.length
  const radii = centres.map(({s,r},i) => {
    let mass = 0, sum = 0
    for (const dir of [-1,1]) for (let k=dir>0 ? 0 : 1; k<n; k++) {
      const j = (i+dir*k+n)%n, p = centres[j]
      const dist = dir*(p.s-s)+(i+dir*k<0 || i+dir*k>=n ? length : 0)
      if (dist>0.9 || dist>length/2) break
      const ds = centres[(j+1)%n].s-centres[(j+n-1)%n].s+(j===0||j===n-1 ? length : 0)
      const w = ds*Math.exp(-0.5*(dist/0.35)**2)
      mass += w
      sum += w*p.r
    }
    return Math.max(0.2,Math.min(r,sum/mass))
  })
  const min = Math.min(...radii), max = Math.max(...radii)
  const sections: CrossSection[] = []
  const keep = (c: CrossSection) => { sections.push(c); return c }
  try {
    const C = lib.CrossSection
    const base = keep(new C(rim.map(([x,y]): XY=>[x,y])))
    const disks = centres.map(({x,y},i) => keep(keep(C.circle(radii[i],64)).translate([x,y])))
    // Each convex hull is the sweep of *one* linearly varying segment,
    // never a global hull. Union handles re-entrant parts of the margin.
    const strips = disks.map((disk,i) => keep(C.hull([disk,disks[(i+1)%n]])))
    const swept = keep(C.union([base,...strips]))
    const limited = keep(swept.intersect(nominal))
    const result = keep(limited.simplify(0.002))
    const loops = result.toPolygons()
    if (loops.length!==1 || loops[0].length<3 || !keep(base.subtract(result)).isEmpty())
      throw Error('自适应轮廓断裂或侵入边缘线，请复核外扩量与模型方向')
    const path: XY[] = loops[0].map(([x,y])=>[Math.fround(x),Math.fround(y)])
    return {path,min,max}
  } finally { for (const c of sections.reverse()) c.delete() }
}
