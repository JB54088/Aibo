import type { SeatingPath } from './geometry/seatingPath'

export const volumeText = (n: number) => n === 0 ? '0' : n < 0.001 ? '< 0.001' : n.toFixed(3)

export function pathText(path: SeatingPath) {
  if (path.first == null) return '行程内未检出接触'
  if (path.first === 0) return '到达终点时首次接触'
  const distance = path.first < 0.001 ? '不足 0.001' : path.first.toFixed(3)
  return '距终点 ' + distance + ' mm 首次接触'
}
