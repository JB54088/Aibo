import type { Manifold, ManifoldToplevel, Vec3 } from 'manifold-3d'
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

export function honeycomb(lib: ManifoldToplevel, own: (part: Manifold) => Manifold,
  outer: Manifold, wall: number, report: Report) {
  if (!(wall >= 1 && wall <= 4)) throw Error('蜂窝壁厚应在 1 – 4 mm 之间')
  const { Manifold: M } = lib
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
  const { min, max } = outer.boundingBox()
  const boxSize: Vec3 = [max[0] - min[0] + 2, max[1] - min[1] + 2, max[2] + 1]
  const box = own(own(M.cube(boxSize)).translate([min[0] - 1, min[1] - 1, 0.001]))
  const outside = own(box.subtract(outer))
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
  return result
}
