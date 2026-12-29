import type { Manifold, Vec3 } from 'manifold-3d'
import type { Report, XY } from '../types'
import { heightAt } from './dieProfile.ts'

type Crest = { rise: number; point: Vec3 }
type Edge = { i: number; j: number; visited: number }
const warning = 0.35

function inside(loop: XY[] | Vec3[], x: number, y: number) {
  let yes = false
  for (let i=0, j=loop.length-1; i<loop.length; j=i++) {
    const a = loop[i], b = loop[j]
    if ((a[1]>y) !== (b[1]>y) && x < a[0]+(b[0]-a[0])*(y-a[1])/(b[1]-a[1])) yes = !yes
  }
  return yes
}

// The vertical cut walls start at the lowest margin height. A surface higher
// than its local margin can therefore only touch the vertical part. Index the
// *cropped* solid once for all trial contours, in 0.5 mm XY cells. Test both
// peaks inside the removed band and projected mesh edges crossing the walls.
function collarSurvey(arch: Manifold, rim: Vec3[], limit: XY[]) {
  const mesh = arch.getMesh(), p = mesh.vertProperties, f = mesh.triVerts
  const top = arch.boundingBox().max[2]+1, low = Math.min(...rim.map(v=>v[2]))
  const x0 = Math.min(...limit.map(v=>v[0])), x1 = Math.max(...limit.map(v=>v[0]))
  const y0 = Math.min(...limit.map(v=>v[1])), y1 = Math.max(...limit.map(v=>v[1]))
  const col = (x: number) => Math.floor(2*(Math.min(x1,Math.max(x0,x))-x0))
  const row = (y: number) => Math.floor(2*(Math.min(y1,Math.max(y0,y))-y0))
  const stride = col(x1)+1
  const bins = new Map<number,Edge[]>()
  const peaks: Crest[] = []
  for (let i=0; i<p.length; i+=3) {
    const x = p[i], y = p[i+1], z = p[i+2]
    // Never use the upper preparation itself as a reason to shrink a die.
    if (z <= low || x<x0 || x>x1 || y<y0 || y>y1 || inside(rim,x,y)) continue
    const rise = z-heightAt(rim,[x,y])
    if (rise > 0) peaks.push({ rise, point:[x,y,z] })
  }
  peaks.sort((a,b)=>b.rise-a.rise)
  // The solid is closed, so each non-zero half-edge has its reverse.
  for (let t=0; t<f.length; t+=3) for (let k=0; k<3; k++) {
    const i = 3*f[t+k], j = 3*f[t+(k+1)%3]
    if (i>=j || Math.max(p[i+2],p[j+2])<=low) continue
    const a = Math.min(p[i],p[j]), b = Math.max(p[i],p[j])
    const c = Math.min(p[i+1],p[j+1]), d = Math.max(p[i+1],p[j+1])
    if (a>x1 || b<x0 || c>y1 || d<y0) continue
    const edge = { i, j, visited:0 }
    for (let y=row(c); y<=row(d); y++) for (let x=col(a); x<=col(b); x++) {
      const key = y*stride+x, list = bins.get(key)
      if (list) list.push(edge)
      else bins.set(key,[edge])
    }
  }
  let serial = 0
  return (paths: XY[][], avoid?: XY[]) => {
    const wall = paths[paths.length-1]
    let peak = peaks.find(({point:[x,y]}) => inside(wall,x,y))
    if (avoid) for (const {point:[x,y],rise} of peaks) {
      if (rise<=warning) break
      if (inside(wall,x,y)) avoid.push([x,y])
    }
    function sample(x: number, y: number, z: number) {
      if (z-low <= (avoid ? 0 : (peak?.rise ?? 0))) return
      const rise = z-heightAt(rim,[x,y])
      if (avoid && rise>warning) avoid.push([x,y])
      if (rise > (peak?.rise ?? 0)) peak = {rise,point:[x,y,z]}
    }
    for (const path of paths) path.forEach(([x,y],k) => {
      const [u,v] = path[(k+1)%path.length]
      const dx = u-x, dy = v-y, length = Math.hypot(dx,dy)
      // Preserve the vertical ray probes for interior triangle samples and
      // variation in local margin height between successive edge crossings.
      const n = Math.ceil(length/0.1)
      for (let j=0; j<n; j++) {
        const a = x+dx*j/n, b = y+dy*j/n
        for (const hit of arch.rayCast([a,b,-1],[a,b,top])) sample(...hit.position)
      }
      ++serial
      for (let r=row(Math.min(y,v)); r<=row(Math.max(y,v)); r++)
        for (let c=col(Math.min(x,u)); c<=col(Math.max(x,u)); c++) {
          const edges = bins.get(r*stride+c)
          if (!edges) continue
          for (const e of edges) {
            if (e.visited===serial) continue
            e.visited = serial
            const {i,j} = e
            const ax = p[i]-x, ay = p[i+1]-y
            const bx = p[j]-p[i], by = p[j+1]-p[i+1]
            const det = dx*by-dy*bx
            if (det===0) continue
            const t = (ax*by-ay*bx)/det, s = (ax*dy-ay*dx)/det
            if (t>=0 && t<=1 && s>=0 && s<=1)
              sample(x+dx*t,y+dy*t,p[i+2]+s*(p[j+2]-p[i+2]))
          }
        }
    })
    return peak
  }
}

type Adapt = (avoid: XY[]) => {paths: XY[][]; min:number; max:number}

// Fixed mode keeps the original and only suggests a trial. Adaptive mode
// remeasures the actual contour and its matching socket before cutting.
export function checkCollar(arch: Manifold, rim: Vec3[], current: XY[][], offset: number,
  contours: (offset: number) => XY[][], report: Report, adapt?: Adapt, suggest = true) {
  const measure = collarSurvey(arch,rim,current[current.length-1])
  const avoid: XY[] = []
  let peak = measure(current,adapt ? avoid : undefined)
  const originalRise = peak?.rise ?? 0
  let paths = current
  if (adapt) report.contour = {min:offset,max:offset,originalRise,adjusted:false,path:current[0]}
  if (adapt && originalRise>warning && offset>0.2) {
    // Probe intermediate contours to catch a broad sloping face that has
    // no scan vertices in the collar, even on a sparse triangulation.
    for (let step=4; step/20<offset; step+=2) measure(contours(step/20),avoid)
    // A broad sloping triangle may still cross the swept wall between
    // probes. Feed the newly measured intersections back once, keeping the
    // better contour. Avoid iterating against the 0.20 mm lower limit.
    for (let k=0; k<2; k++) {
      const trial = adapt(avoid)
      const next = measure(trial.paths,k===0 ? avoid : undefined)
      if ((next?.rise ?? 0) >= (peak?.rise ?? 0)) break
      peak = next
      paths = trial.paths
      report.contour = {min:trial.min,max:trial.max,originalRise,adjusted:true,path:paths[0]}
      if (!peak || peak.rise<=warning || trial.min<=0.2) break
    }
  }
  report.dieRiskRise = peak?.rise ?? 0
  if (!peak || peak.rise <= warning) return paths
  report.dieRiskPoint = peak.point
  report.dieWarning = '分区内或切口处高出局部边缘线 ' + peak.rise.toFixed(2) + ' mm（打印坐标 XYZ ' +
    peak.point.map(v => v.toFixed(2)).join(', ') + ' mm），请复核是否切到邻牙，必要时试用较小外扩或调整方向'
  if (adapt || !suggest) return paths
  let best = peak.rise
  for (let step=Math.ceil(offset*20)-1; step>=4; step--) {
    const trial = step/20
    let paths: XY[][]
    try { paths = contours(trial) }
    catch (e) {
      if (e instanceof WebAssembly.RuntimeError) throw e
      // A concave offset can split or create a hole. Never suggest it.
      continue
    }
    const rise = measure(paths)?.rise ?? 0
    if (rise <= warning || rise < best-0.01) {
      best = rise
      report.dieSuggestedOffset = trial
      report.dieSuggestedRise = rise
      if (rise <= warning) break
    }
  }
  return paths
}
