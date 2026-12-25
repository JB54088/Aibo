import type { Manifold, ManifoldToplevel } from 'manifold-3d'
import type { Finish } from '../types'

// Both jobs receive the same crop in *scan* millimetres. Each builder has a
// different rotation and translation, including the opposite occlusal axis.
export function registeredFinish(options: Finish, m: number[]): Finish {
  const target = options.target
  if (!target) return options
  const { point, range, mid, axis } = target
  if (m.length !== 16 || [point, mid, axis].some(a => a.length !== 3) ||
    ![...m, ...point, ...mid, ...axis].every(Number.isFinite)) throw Error('牙模配准坐标无效')
  const toLocal = (v: number[], k: number) => v[0]*m[k]+v[1]*m[k+1]+v[2]*m[k+2]
  const relative = point.map((x,i) => x - m[12+i])
  const result = { ...options }
  if (target.margin && (options.extra || options.mode === 'die')) {
    const points = target.margin
    if (points.length < 9 || points.length % 3 || !points.every(Number.isFinite))
      throw Error('边缘线坐标无效，请重新确认边缘线')
    const ring: number[] = []
    for (let i=0; i<points.length; i+=3) {
      const v = [points[i]-m[12], points[i+1]-m[13], points[i+2]-m[14]]
      ring.push(toLocal(v,0), toLocal(v,4), toLocal(v,8))
    }
    result.margin = ring
  }
  if (!options.center && (options.extra || options.mode === 'die')) {
    result.center = [toLocal(relative, 0), toLocal(relative, 4)]
  }
  const planes: NonNullable<Finish['planes']> = []
  function keep(n: number[], origin: number[], extra = 0) {
    const d = n.reduce((sum, v, i) => sum + v*(origin[i]-m[12+i]), 0)
    planes.push([toLocal(n,0), toLocal(n,4), toLocal(n,8), d-extra])
  }
  if (range === '半颌') {
    const side = axis.reduce((sum,v,i) => sum + v*(point[i]-mid[i]),0)
    if (Math.abs(side) < 0.1) throw Error('目标接近正中线，无法区分半颌，请选择全颌或局部')
    keep(axis.map(x => x*Math.sign(side)), mid)
  } else if (range === '局部') {
    // A repeatable 30 mm square centred at the preparation, shared by both jaws.
    for (const n of [[1,0,0],[-1,0,0],[0,1,0],[0,-1,0]]) keep(n, point, 15)
  }
  result.planes = planes
  return result
}

export function cutRange(_lib: ManifoldToplevel, own: (p: Manifold) => Manifold,
  outer: Manifold, s: Finish) {
  let part = outer
  for (const [a,b,c,d] of s.planes ?? []) {
    part = own(part.trimByPlane([a,b,c],d))
    if (part.status() !== 'NoError' || part.isEmpty()) throw Error('裁剪范围内没有有效牙模，请核对牙位及双颌配准')
  }
  if (part !== outer && part.decompose().map(own).length !== 1)
    throw Error('裁剪产生多个独立区域，请核对打印范围或选择全颌')
  return part
}
