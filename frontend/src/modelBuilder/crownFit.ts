import type { Manifold, ManifoldToplevel, Mat4, Vec3 } from 'manifold-3d'
import type { Geometry } from './types'

export type Surface = Pick<Geometry, 'positions' | 'indices' | 'floorSources'>
export type FitInput = { crown: Surface; jaw: Surface; die?: Surface; toScan: number[] }
export type Overlap = { volume: number; point?: Vec3; mesh?: Surface }
export type FitReport = { jaw: Overlap; die?: Overlap }
export type FitState = { report?: FitReport; error?: string }

// Undo only the explicitly recorded display crease. Proximity welding can
// change the shape of the groove or join coincident but separate sheets.
function printSurface({positions,indices,floorSources}: Surface): Surface {
  if (!floorSources?.length) return { positions, indices }
  const start = positions.length/3-floorSources.length
  const remap = indices.slice()
  for (let i=0; i<remap.length; i++) {
    if (remap[i] >= start) {
      const v = floorSources[remap[i]-start]
      if (!(v < start)) throw Error('牙模底面索引无效')
      remap[i] = v
    }
  }
  return { positions: positions.subarray(0,start*3), indices:remap }
}

// The builder stores the rigid transformation from the print bed to the
// scanner. Invert it in double precision before intersecting the two solids.
function toBed(m: number[]): Mat4 {
  if (m.length !== 16 || !m.every(Number.isFinite)) throw Error('装配坐标无效')
  const dot = (i: number, j: number) => m[i]*m[j]+m[i+1]*m[j+1]+m[i+2]*m[j+2]
  for (const i of [0,4,8]) for (const j of [0,4,8]) {
    if (Math.abs(dot(i,j)-Number(i===j)) > 1e-6) throw Error('牙模配准含非刚体变换')
  }
  return [m[0],m[4],m[8],0, m[1],m[5],m[9],0, m[2],m[6],m[10],0,
    -dot(12,0),-dot(12,4),-dot(12,8),1]
}

// Static, as-designed material overlap. Do not equate this with a seating
// path test, a minimum wall thickness or a crown-to-antagonist gap.
export function crownFit(lib: ManifoldToplevel, input: FitInput): FitReport {
  const allocations: Manifold[] = []
  const own = (s: Manifold) => { allocations.push(s); return s }
  function solid(surface: Surface, label: string) {
    const { positions, indices } = printSurface(surface)
    let s: Manifold
    try {
      s = own(new lib.Manifold(new lib.Mesh({
        numProp:3, vertProperties:positions, triVerts:indices,
      })))
    } catch (e) {
      if (e instanceof WebAssembly.RuntimeError) throw e
      throw Error(label+'网格无法构造闭合实体，请复核法线、边界及非流形边')
    }
    if (s.status() !== 'NoError' || s.isEmpty() || !(s.volume()>0))
      throw Error(label+'未形成可用于装配检查的正向闭合实体')
    return s
  }
  try {
    const crown = own(solid(input.crown,'牙冠').transform(toBed(input.toScan)))
    function intersect(surface: Surface, label: string): Overlap {
      const contact = own(crown.intersect(solid(surface,label)))
      if (contact.status() !== 'NoError') throw Error('无法核对牙冠与'+label+'的装配')
      if (contact.isEmpty()) return {volume:0}
      const volume = contact.volume()
      if (!Number.isFinite(volume) || volume < 0) throw Error(label+'重叠体积异常')
      if (volume === 0) return {volume:0}
      const { vertProperties: positions, triVerts: indices } = contact.getMesh()
      // The centroid of the largest triangle lies on the actual intersection.
      // A centroid of several disjoint patches could lie in empty space.
      let area = 0, point: Vec3 | undefined
      for (let i=0; i<indices.length; i+=3) {
        const a=indices[i]*3, b=indices[i+1]*3, c=indices[i+2]*3, p=positions
        const x=p[b]-p[a], y=p[b+1]-p[a+1], z=p[b+2]-p[a+2]
        const u=p[c]-p[a], v=p[c+1]-p[a+1], w=p[c+2]-p[a+2]
        const size=(y*w-z*v)**2+(z*u-x*w)**2+(x*v-y*u)**2
        if (size>area) {
          area = size
          point = [p[a]+(x+u)/3, p[a+1]+(y+v)/3, p[a+2]+(z+w)/3]
        }
      }
      if (!point) throw Error(label+'重叠区域无法定位')
      return { volume, point, mesh: { positions, indices } }
    }
    return { jaw:intersect(input.jaw,'牙模'), die:input.die && intersect(input.die,'代型') }
  } finally {
    for (const entry of allocations.reverse()) entry.delete()
  }
}

export function fitSummary(state?: FitState) {
  if (!state) return
  if (state.error) return { 状态:state.error }
  if (!state.report) return { 状态:'待核查' }
  const stats = ({volume, point}: Overlap) => ({ 重叠体积mm3:volume, 打印坐标mm:point })
  return { 牙模:stats(state.report.jaw), 代型:state.report.die && stats(state.report.die) }
}
