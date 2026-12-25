/// <reference types="vite/client" />
import Module, { type Manifold, type ManifoldToplevel, type Vec3 } from 'manifold-3d'
import url from 'manifold-3d/manifold.wasm?url'
import { checked_print_part, type ModelBuilder } from '../wasm/aier_core.js'
import type { Finish, Geometry, Report, XY } from './types'
import { honeycomb } from './honeycomb'
import { cutRange } from './range'

// The advanced kernel is loaded on demand, in the print worker only.
let library: Promise<ManifoldToplevel> | undefined
const load = () => library ??= Module({ locateFile: () => new URL(url, import.meta.url).href })
  .then(m => { m.setup(); return m })
type Own = (part: Manifold) => Manifold
function requireSolid(part: Manifold) {
  if (part.status() !== 'NoError' || part.isEmpty() || !(part.volume() > 0)) throw Error('布尔结果为空或不完整，请调整参数')
}

// Trilinear interpolation of the millimetre field. Negative samples are
// outside the volume reachable from the bottom.
function field(grid: Float32Array) {
  const [x0, y0, z0, h, nx, ny, nz] = grid
  const slab = nx * ny
  function at([x, y, z]: Vec3) {
    const u = (x - x0) / h, v = (y - y0) / h, w = (z - z0) / h
    const a = Math.floor(u), b = Math.floor(v), c = Math.floor(w)
    if (a < 0 || a + 1 >= nx || b < 0 || b + 1 >= ny || c < 0 || c + 1 >= nz) return -h
    const i = 7 + a + b * nx + c * slab
    const line = (j: number) => grid[j] + (grid[j + 1] - grid[j]) * (u - a)
    const plane = (j: number) => line(j) * (1 - v + b) + line(j + nx) * (v - b)
    return plane(i) * (1 - w + c) + plane(i + slab) * (w - c)
  }
  return { at, min: [x0,y0,z0] as Vec3, max: [x0+h*(nx-1),y0+h*(ny-1),z0+h*(nz-1)] as Vec3 }
}

function hollow(lib: ManifoldToplevel, own: Own, outer: Manifold, grid: Float32Array, s: Finish, report: Report) {
  const { Manifold: M } = lib
  const { wall, drains, diameter } = s
  if (!(wall >= 1 && wall <= 4 && diameter >= 1.5 && diameter <= 6 && drains.length && drains.length <= 6))
    throw Error('请检查壁厚、孔径及排液孔数')
  // The Rust SDF describes the whole arch. Intersect its interior with
  // each retained half-space before offsetting the cavity. Keep the
  // final solid-to-solid distance check against the actual cut mesh.
  if (s.planes?.length) {
    const [x0, y0, z0, h, nx, ny, nz] = grid
    for (const [a,b,c,d] of s.planes) {
      let i = 7
      for (let z = 0; z < nz; z++) for (let y = 0; y < ny; y++) {
        const row = a*x0 + b*(y0+y*h) + c*(z0+z*h) - d
        for (let x = 0; x < nx; x++, i++) grid[i] = Math.min(grid[i], row + a*x*h)
      }
    }
  }
  const { at, min, max } = field(grid)
  // Isosurface extraction can leave microscopic edges that collapse in
  // binary32. Simplify the internal cutter only, before measuring the gap.
  let cavity: Manifold | undefined
  let reason = ''
  for (const pitch of [0.65, 0.55, 0.45]) {
    const voids = own(own(M.levelSet(at, { min, max }, pitch, wall + 0.28)).simplify(0.01))
    const parts = voids.decompose().map(own).sort((a,b) => b.volume() - a.volume())
    const candidate = parts[0]
    if (!candidate || candidate.volume() < 5) continue
    requireSolid(candidate)
    const mesh = candidate.getMesh()
    // At a saddle point two interior sheets can pinch together after
    // rounding. Resample at higher resolution, with the same wall limit.
    try {
      checked_print_part(mesh.vertProperties, mesh.triVerts).free()
      cavity = candidate
      break
    } catch (e) {
      if (e instanceof WebAssembly.RuntimeError) throw e
      reason = String(e)
      // Regularise only the inside of a pinched level set. The minimum
      // prevents this stencil from expanding the void toward the scan.
      const nx = grid[4], slab = nx*grid[5]
      for (let k = 0; k < 3; k++) {
        const src = grid.slice()
        for (let i = 7+slab; i < src.length-slab; i++) {
          if (src[i] <= 0) continue
          grid[i] = Math.min(src[i], (src[i-1]+src[i+1]+src[i-nx]+src[i+nx]+src[i-slab]+src[i+slab])/6)
        }
      }
    }
  }
  if (!cavity) throw Error('无法得到连续且无自交的内腔，请增大高度或调整壁厚。' + reason)
  // Never subtract a second isolated pocket. Only the largest component
  // is used, and it must have a proven path to each outlet.
  // minGap is a distance between volumes. Compare with the exterior,
  // because the uncut model contains every point of the cavity.
  const box = own(own(M.cube(max.map((v,i) => v - min[i]) as Vec3)).translate(min))
  const exterior = own(box.subtract(outer))
  requireSolid(exterior)
  const gap = exterior.minGap(cavity, wall + 0.5)
  if (!(gap >= wall)) throw Error('内腔间距 ' + gap.toFixed(3) + ' mm，实际壁厚不足，请调整方向或壁厚')
  report.wall = gap
  const r = diameter / 2
  const stop = wall + 1.25
  const candidates: XY[] = []
  for (let x = Math.ceil(min[0]); x < max[0]; x++) for (let y = Math.ceil(min[1]); y < max[1]; y++) {
    if (at([x,y,stop]) > wall + 0.7) candidates.push([x,y])
  }
  const sq = ([x,y]: XY, [u,v]: XY) => (x-u)**2 + (y-v)**2
  const selected: XY[] = []
  function fits([x,y]: XY) {
    if (selected.some(p => sq([x,y], p) < (diameter+wall)**2)) return false
    for (let i = 0; i <= 16; i++) {
      const t = i*Math.PI/8, rr = i === 16 ? 0 : r + 0.1
      const u = x + rr*Math.cos(t), v = y + rr*Math.sin(t)
      if (at([u,v,stop]) < wall + 0.45) return false
      const hits = cavity!.rayCast([u,v,-1], [u,v,stop])
      if (hits.length !== 1 || hits[0].crossing !== 1) return false
      const skin = outer.rayCast([u,v,-1], [u,v,stop])
      if (skin.length !== 1 || Math.abs(skin[0].position[2]) > 1e-4) return false
    }
    return true
  }
  const outlets: XY[] = []
  for (const i of drains.map((_,i) => i).sort((a,b) => Number(!drains[a])-Number(!drains[b]))) {
    const score = (p: XY) => selected.length ? Math.min(...selected.map(q => sq(p,q))) : -p[0] + at([p[0],p[1],wall+3])
    const manual = drains[i]
    const p = manual ? (fits(manual) ? manual : undefined) : candidates.sort((a,b) => score(b)-score(a)).find(fits)
    if (!p) throw Error('排液孔 ' + (i+1) + ' 无法贯通安全区域，请重新定位、减小孔径或增加底座高度')
    selected.push(p)
    outlets[i] = p
  }
  const holes = outlets.map(([x,y]) => own(own(M.cylinder(stop+1,r,r,64)).translate([x,y,-1])))
  const sides = own(exterior.trimByPlane([0,0,1], 0.001))
  requireSolid(sides)
  if (holes.some(h => sides.minGap(h,wall + 0.01) < wall))
    throw Error('排液孔距侧壁不足，请向内移动或减小孔径')
  const cutter = own(M.union([cavity,...holes]))
  requireSolid(cutter)
  if (cutter.decompose().map(own).length !== 1) throw Error('排液孔未连通内腔')
  report.outlets = outlets
  const result = own(outer.subtract(cutter))
  if (result.volume() >= outer.volume()-cavity.volume()+0.001) throw Error('排液孔未切穿底板')
  return result
}

function separate(lib: ManifoldToplevel, own: Own, outer: Manifold, s: Finish, height: number, copy = false) {
  const { Manifold: M } = lib
  if (!s.center) throw Error('请在预览中点选代型中心')
  const [x,y] = s.center
  const { width, depth, angle, clearance: c } = s
  if (!(Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(angle) &&
    width >= 5 && width <= 16 && depth >= 5 && depth <= 18)) throw Error('请核对代型中心、角度与分区尺寸')
  if (!copy && !(height >= 5 && c >= 0.05 && c <= 0.4))
    throw Error('代型需至少 5 mm 的底座高度及有效的配合参数')
  const seat = height - 0.75
  const length = Math.min(5, seat - 1.3)
  const transform = (profile: XY[], z: number, h: number) =>
    own(own(own(M.extrude(profile,h)).rotate([0,0,angle])).translate([x,y,z]))
  // Vertical, chamfered envelope and a keyed D-shaped pin. An expanded
  // socket gives clearance on each side and at the tip of the pin.
  function body(extra: number) {
    const a = width/2+extra, b = depth/2+extra, d = 0.8 + (2-Math.SQRT2)*extra
    return transform([[-a+d,-b],[a-d,-b],[a,-b+d],[a,b-d],[a-d,b],[-a+d,b],[-a,b-d],[-a,-b+d]],
      copy ? -1 : seat,outer.boundingBox().max[2]+2)
  }
  if (copy) {
    // Independent full-height replica. Intersect the unperforated solid
    // without cutting the original arch or inheriting any drain channels.
    const hits = outer.rayCast([x,y,-1], [x,y,outer.boundingBox().max[2]+1])
    if (!hits.some(hit => hit.position[2] >= height))
      throw Error('目标位置未覆盖牙面，请复核目标牙位与打印范围')
    const die = own(outer.intersect(body(0)))
    requireSolid(die)
    if (die.volume() < 20 || Math.abs(die.boundingBox().min[2]) > 1e-5)
      throw Error('额外代型未延伸到平底或体积过小，请调整分区')
    return { model: outer, die }
  }
  function pin(extra: number) {
    const r = 1.55+extra/Math.cos(Math.PI/64)
    const end = Math.acos((1.55/Math.SQRT2 + extra)/r)
    const pts: XY[] = Array.from({length: 49}, (_,i) => {
      const t = end+(Math.PI-end)*i/24
      return [r*Math.cos(t),r*Math.sin(t)]
    })
    return transform(pts,seat-length-extra,length+extra+0.4)
  }
  const peg = pin(0), socket = pin(c)
  if (own(socket.subtract(outer)).volume() > 1e-6) throw Error('定位孔将穿透侧壁，请移动代型中心')
  const cut = body(0)
  const die = own(own(outer.intersect(cut)).add(peg))
  const model = own(outer.subtract(own(body(c).add(socket))))
  requireSolid(die)
  requireSolid(model)
  if (die.volume() < peg.volume()+20 || own(model.intersect(die)).volume() > 1e-5)
    throw Error('代型尺寸不足或与底座干涉，请调整位置')
  return { model, die }
}

function check(part: Manifold, source: Geometry, scan: boolean) {
  requireSolid(part)
  const mesh = part.getMesh()
  const positions = mesh.vertProperties
  const indices = mesh.triVerts
  if (mesh.numProp !== 3 || mesh.mergeFromVert.length) throw Error('存在未焊接的布尔接缝')
  const checked = checked_print_part(positions, indices)
  try {
    const geometry = { positions: checked.positions(), indices: checked.indices(),
      boundary: scan ? source.boundary : new Float32Array(), handles: scan ? source.handles : new Float32Array() }
    return { geometry, bytes: checked.stl(), volume: checked.volume() }
  } finally { checked.free() }
}

export async function finish(builder: ModelBuilder, source: Geometry, s: Finish, height: number, report: Report) {
  const lib = await load()
  const parts: Manifold[] = []
  const own: Own = p => { parts.push(p); return p }
  try {
    const arch = own(new lib.Manifold(new lib.Mesh({ numProp: 3, vertProperties: source.positions, triVerts: source.indices })))
    requireSolid(arch)
    const outer = s.planes?.length ? cutRange(lib,own,arch,s) : arch
    requireSolid(outer)
    let model: Manifold, die: Manifold | undefined
    switch (s.mode) {
      case 'solid': model = outer; break
      case 'hollow': model = hollow(lib,own,outer,builder.cavity_field(),s,report); break
      case 'honeycomb': model = honeycomb(lib,own,outer,s.wall,report); break
      case 'die': ({ model, die } = separate(lib,own,outer,s,height)); break
      default: throw Error('无效的打印模型结构')
    }
    const base = check(model,source,true)
    let insert = die && check(die,source,false)
    if (s.extra && !die) {
      try {
        insert = check(separate(lib,own,outer,s,height,true).die,source,false)
      } catch (e) {
        if (e instanceof WebAssembly.RuntimeError) throw e
        report.dieError = String(e)
      }
    }
    const bounds = model.boundingBox()
    report.size = bounds.max.map((v,i) => v - bounds.min[i])
    report.volume = base.volume
    report.faces = base.geometry.indices.length / 3
    report.scanFaces = report.faces
    report.dieFaces = insert && insert.geometry.indices.length / 3
    report.dieVolume = insert?.volume
    return { base, insert }
  } finally {
    for (const part of parts.reverse()) part.delete()
  }
}
