import { grooveInputs, type GroovePlan, type Plan } from '../../lib/prescription.ts'
import { defaults, type Arch, type Options } from './types.ts'

export type ModelPlan = Pick<Plan, 'range' | 'base' | 'model' | 'die' | 'wall'> & GroovePlan
export type InputArch = { arch: Arch; index: number }
export const names = { upper: '上颌', lower: '下颌' }
export const printKey = (arch: Arch) => 'print-' + arch
export const dieKey = (arch: Arch) => 'die-' + arch

export function matchArches(bounds: number[][], target: Arch): InputArch[] {
  if (bounds.length === 1) return [{ arch: target, index: 0 }]
  if (bounds.length !== 2) return []
  const z = bounds.map(b => (b[2]+b[5])/2)
  if (!(Math.abs(z[0]-z[1]) > 3)) return []
  const upper = z[0] > z[1] ? 0 : 1
  return [{ arch: 'upper', index: upper }, { arch: 'lower', index: 1-upper }]
}

export function printOptions(plan: ModelPlan, targetArch: boolean, point: number[] | undefined, mid: number[],
  margin?: Float32Array | null): Options {
  const options = defaults()
  options.flush = plan.base === '无底座模型'
  const f = options.finish
  f.extra = targetArch && plan.die === '额外代型'
  f.mode = targetArch && plan.die === '可拆卸代型' ? 'die' :
    plan.model === '空心' ? 'hollow' : plan.model === '贯穿蜂窝' ? 'honeycomb' : 'solid'
  if (f.mode === 'die' && plan.model !== '实心') throw Error('可拆卸代型需要实心模型')
  if (f.mode === 'hollow' || f.mode === 'honeycomb') f.wall = +plan.wall
  // Reserve 1.65 mm for the rounded shoulder, two webs (wall + 0.10),
  // a 2.2 mm transverse channel and 0.15 mm of fitting allowance.
  // This is an initial bed height. A user's manual height always wins.
  if (f.mode === 'honeycomb') options.height = Math.max(9.2, (Math.ceil(20*f.wall) + 42)/10)
  if (!point) {
    if (plan.range !== '全颌' || f.extra || f.mode === 'die') throw Error('需要先定位目标牙')
    return options
  }
  // The crown editor uses scan Z to identify opposing arches, X for left/right.
  f.target = { point, range: plan.range as '全颌' | '半颌' | '局部', mid, axis: [1,0,0] }
  if ((f.extra || f.mode === 'die') && margin) {
    f.target.margin = Array.from(margin)
    f.groove = grooveInputs(plan)
  }
  return options
}

export function centerOfMargin(points: Float32Array | null) {
  if (!points || points.length < 9 || points.length % 3) return
  const p = [0,0,0]
  for (let i=0; i<points.length; i++) p[i%3] += points[i]
  return p.map(value => value / (points.length/3))
}
