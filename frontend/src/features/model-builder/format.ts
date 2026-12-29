import type { SeatingPath } from './geometry/seatingPath'
import type { Report } from './types'

export const baseProfiles = {
  arch: '马蹄形直壁',
  smooth: '圆滑直壁',
  direct: '原轮廓直降',
  flange: '马蹄形台阶',
  plate: '平板台阶',
}

export function printStructure(report: Report) {
  const labels = []
  if (report.baseProfile) labels.push(baseProfiles[report.baseProfile])
  if (report.cells) labels.push(report.cells + ' 个蜂窝孔')
  if (report.honeycomb) {
    const { ports, links } = report.honeycomb
    labels.push(ports ? ports + ' 个侧孔' : '未开侧孔')
    if (links) labels.push(links + ' 处孔间连通')
  }
  return labels.join(' · ')
}

export const volumeText = (n: number) => n === 0 ? '0' : n < 0.001 ? '< 0.001' : n.toFixed(3)

export function pathText(path: SeatingPath) {
  if (path.first == null) return '行程内未检出接触'
  if (path.first === 0) return '到达终点时首次接触'
  const distance = path.first < 0.001 ? '不足 0.001' : path.first.toFixed(3)
  return '距终点 ' + distance + ' mm 首次接触'
}
