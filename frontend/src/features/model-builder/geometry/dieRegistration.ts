import type { Vec3 } from 'manifold-3d'
import { Triangle, Vector3 } from 'three'
import type { Geometry } from '../types'

// Match the 0.35 mm scan alignment check in core/src/api/tools/survey.rs. Use only
// the retained scan triangles, excluding the new skirt, floor and cut caps.
// Index margin samples by X and reject triangle boxes outside the search
// interval before evaluating exact point-to-triangle distances.
export function marginDeviation({ positions: p, indices: f }: Geometry, scanFaces: number, rim: Vec3[]) {
  const radius = 0.35
  // A sparse loop can have all its handles on the scan while bridging a
  // deep recess. Probe each actual 3D chord, including the closing edge.
  const samples: {v: Vector3; d2: number}[] = []
  rim.forEach((point,i) => {
    const a = new Vector3(...point), b = new Vector3(...rim[(i+1)%rim.length])
    const steps = Math.max(1,Math.ceil(a.distanceTo(b)/0.2))
    if (!Number.isSafeInteger(steps) || steps+samples.length>65536)
      throw Error('边缘线过长或过密，无法可靠核对牙面，请检查模型单位和边缘线')
    for (let j=0; j<steps; j++)
      samples.push({v:j===0 ? a : new Vector3().lerpVectors(a,b,j/steps), d2:Infinity})
  })
  samples.sort((a,b) => a.v.x-b.v.x)
  const triangle = new Triangle(), closest = new Vector3(), normal = new Vector3()
  for (let i=0; i<3*scanFaces; i+=3) {
    const a = 3*f[i], b = 3*f[i+1], c = 3*f[i+2]
    const x0 = Math.min(p[a],p[b],p[c])-radius, x1 = Math.max(p[a],p[b],p[c])+radius
    if (x1 < samples[0].v.x || x0 > samples[samples.length-1].v.x) continue
    const y0 = Math.min(p[a+1],p[b+1],p[c+1])-radius, y1 = Math.max(p[a+1],p[b+1],p[c+1])+radius
    const z0 = Math.min(p[a+2],p[b+2],p[c+2])-radius, z1 = Math.max(p[a+2],p[b+2],p[c+2])+radius
    let lo = 0, hi = samples.length
    while (lo < hi) {
      const m = (lo+hi)>>1
      if (samples[m].v.x < x0) lo = m+1
      else hi = m
    }
    let loaded = false
    for (let j=lo; j<samples.length && samples[j].v.x<=x1; j++) {
      const sample = samples[j], {v} = sample
      if (v.y<y0 || v.y>y1 || v.z<z0 || v.z>z1) continue
      if (!loaded) {
        triangle.a.fromArray(p,a)
        triangle.b.fromArray(p,b)
        triangle.c.fromArray(p,c)
        triangle.getNormal(normal)
        loaded = true
      }
      // For projected interior points, use the normal directly to avoid
      // adding tangential roundoff from reconstructing a coplanar hit.
      const d2 = triangle.containsPoint(v)
        ? normal.dot(closest.subVectors(v,triangle.a))**2
        : v.distanceToSquared(triangle.closestPointToPoint(v,closest))
      sample.d2 = Math.min(sample.d2,d2)
    }
  }
  const deviation = Math.sqrt(samples.reduce((max,s) => Math.max(max,s.d2),0))
  if (!(deviation <= radius))
    throw Error('边缘线到口扫牙面的距离超过 0.35 mm，请复核目标牙位与边缘线贴合')
  return deviation
}
