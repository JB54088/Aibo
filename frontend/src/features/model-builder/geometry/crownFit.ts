import type { Manifold, ManifoldToplevel, Mat4, Vec3 } from 'manifold-3d'
import type { Geometry } from '../types'
import { seatingFrame, seatingPath, type SeatingPath } from './seatingPath.ts'

export type Surface = Pick<Geometry, 'positions' | 'indices' | 'floorSources'>
export type FitInput = { crown: Surface; jaw: Surface; die?: Surface; toScan: number[]; axis?: number[] | null; margin?: number[] }
export type FitTarget = Pick<FitInput,'jaw' | 'die' | 'toScan' | 'margin'>
export type FitPose = Pick<FitInput,'crown' | 'axis'>
export type Overlap = { volume: number; point?: Vec3; mesh?: Surface; path?: SeatingPath }
export type SeatingPreview = { axis: Vec3; crown: Surface }
export type FitReport = { jaw: Overlap; die?: Overlap; motion?: SeatingPreview; pathError?: string }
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
  const det = m[0]*(m[5]*m[10]-m[6]*m[9]) - m[4]*(m[1]*m[10]-m[2]*m[9]) + m[8]*(m[1]*m[6]-m[2]*m[5])
  if (det < 0 || m[3] || m[7] || m[11] || m[15] !== 1) throw Error('牙模配准含镜像或透视变换')
  return [m[0],m[4],m[8],0, m[1],m[5],m[9],0, m[2],m[6],m[10],0,
    -dot(12,0),-dot(12,4),-dot(12,8),1]
}

// Use the very same rigid transform as the static overlap. Directions use
// only its linear part. The crown travels from +axis back to the design pose.
function seatingPreview(input: FitPose, bed: Mat4): SeatingPreview {
  const v = input.axis
  if (!v || v.length !== 3 || !v.every(Number.isFinite) || !(Math.hypot(...v) > 1e-10))
    throw Error('就位轴无效，请重新确认方向')
  const length = Math.hypot(...v)
  const axis = [0,1,2].map(i => (bed[i]*v[0]+bed[i+4]*v[1]+bed[i+8]*v[2])/length) as Vec3
  const {positions:p, indices} = printSurface(input.crown)
  const positions = new Float32Array(p.length)
  for (let k=0; k<p.length; k+=3) for (let i=0; i<3; i++)
    positions[k+i] = bed[i]*p[k]+bed[i+4]*p[k+1]+bed[i+8]*p[k+2]+bed[i+12]
  return {axis, crown:{positions,indices}}
}

// Measure perpendicular to the actual path. The stationary contact and the
// matching crown point project to the same location, even on an oblique axis.
function marginDistance(point: Vec3, axis: Vec3, margin?: number[]) {
  if (!margin || margin.length < 9 || margin.length%3 || !margin.every(Number.isFinite)) return
  const {u,v} = seatingFrame(axis)
  const project = (i: number) => {
    const a=margin[i]-point[0], b=margin[i+1]-point[1], c=margin[i+2]-point[2]
    return [a*u[0]+b*u[1]+c*u[2], a*v[0]+b*v[1]+c*v[2]]
  }
  let [a,b] = project(margin.length-3)
  let inside = false, min = Infinity
  for (let i=0; i<margin.length; i+=3) {
    const [c,d] = project(i)
    const dx=c-a, dy=d-b, length2=dx*dx+dy*dy
    if (length2) {
      const t = Math.min(1,Math.max(0,-(a*dx+b*dy)/length2))
      min = Math.min(min,Math.hypot(a+t*dx,b+t*dy))
      if ((b>0)!==(d>0) && a-b*dx/dy>0) inside = !inside
    }
    a=c; b=d
  }
  if (Number.isFinite(min)) return inside ? -min : min
}

function alongAxis(motion: SeatingPreview, target: Surface, overlap: Overlap, fixed: FitTarget) {
  const path = seatingPath(motion.crown,target,motion.axis)
  if (overlap.volume > 0 && path.first == null)
    throw Error('终点存在体积重叠，未能定位首次接触，请复核就位方向和网格精度')
  if (path.point && path.first != null) {
    const m=fixed.toScan, [x,y,z]=path.point, [u,v,w]=motion.axis, shift=path.first
    const dir = [0,1,2].map(i=>m[i]*u+m[i+4]*v+m[i+8]*w) as Vec3
    const scale = Math.hypot(...dir)
    const axis = dir.map(d=>d/scale) as Vec3
    path.scanPoint = [0,1,2].map(i=>m[i]*x+m[i+4]*y+m[i+8]*z+m[i+12]) as Vec3
    path.crownPoint = path.scanPoint.map((p,i)=>p-shift*axis[i]) as Vec3
    path.marginDistance = marginDistance(path.scanPoint,axis,fixed.margin)
  }
  return path
}
function solid(lib: ManifoldToplevel, surface: Surface, label: string, owned: Manifold[]) {
  const { positions, indices } = surface
  let s: Manifold
  try {
    s = new lib.Manifold(new lib.Mesh({ numProp:3, vertProperties:positions, triVerts:indices }))
  } catch (e) {
    if (e instanceof WebAssembly.RuntimeError) throw e
    throw Error(label+'网格无法构造闭合实体，请复核法线、边界及非流形边')
  }
  owned.push(s)
  if (s.status() !== 'NoError' || s.isEmpty() || !(s.volume()>0))
    throw Error(label+'未形成可用于装配检查的正向闭合实体')
  return s
}

function release(owned: Manifold[]) {
  while (owned.length) owned.pop()!.delete()
}

// One immutable print job per worker. Rebuild the moving crown for every
// pose, but keep the validated jaw and die until their job is replaced.
export function prepareFit(lib: ManifoldToplevel, target: FitTarget) {
  const bed = toBed(target.toScan)
  const fixed: Manifold[] = []
  function prepare(surface: Surface, label: string) {
    const mesh = printSurface(surface)
    return { mesh, label, body:solid(lib,mesh,label,fixed) }
  }
  try {
    const jaw = prepare(target.jaw,'牙模')
    const die = target.die && prepare(target.die,'代型')
    return {
      dispose: () => release(fixed),
      check(pose: FitPose): FitReport {
        if (!fixed.length) throw Error('牙模缓存已释放，请重新核查')
        const temporary: Manifold[] = []
        try {
          const crown = solid(lib,printSurface(pose.crown),'牙冠',temporary).transform(bed)
          temporary.push(crown)
          function intersect({ body, label }: typeof jaw): Overlap {
            const contact = crown.intersect(body)
            temporary.push(contact)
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
          const report: FitReport = { jaw:intersect(jaw), die:die && intersect(die) }
          if (pose.axis) {
            try {
              const motion = seatingPreview(pose,bed)
              const jawPath = alongAxis(motion,jaw.mesh,report.jaw,target)
              const diePath = die && report.die && alongAxis(motion,die.mesh,report.die,target)
              report.motion = motion
              report.jaw.path = jawPath
              if (report.die) report.die.path = diePath
            } catch (e) {
              report.pathError = e instanceof Error ? e.message : '就位路径计算中断'
            }
          }
          return report
        } finally {
          release(temporary)
        }
      },
    }
  } catch (e) {
    release(fixed)
    throw e
  }
}

export function crownFit(lib: ManifoldToplevel, input: FitInput): FitReport {
  const prepared = prepareFit(lib,input)
  try {
    return prepared.check(input)
  } finally {
    prepared.dispose()
  }
}

// A clean contact review on the scan cannot clear a collision with its
// printed counterpart. Keep this separate from an independent crown case.
export function fitWarnings(state?: FitState): string[] {
  if (!state) return []
  if (state.error) return ['牙模装配核查失败']
  const report = state.report
  if (!report) return ['牙模装配尚未完成核查']
  const warnings: string[] = []
  if (report.pathError || !report.motion) warnings.push('就位路径未完成核查')
  for (const [label,part] of [['牙模',report.jaw],['代型',report.die]] as const) {
    if (!part) continue
    if (part.volume > 0) warnings.push('牙冠与'+label+'有重叠')
    else if ((part.path?.first ?? 0) > 0) warnings.push('牙冠与'+label+'在就位前接触')
  }
  return warnings
}

export function fitSummary(state?: FitState) {
  if (!state) return
  if (state.error) return { 状态:state.error }
  if (!state.report) return { 状态:'待核查' }
  const stats = ({volume, point, path}: Overlap) => ({ 重叠体积mm3:volume, 打印坐标mm:point,
    动态就位:path && { 总行程mm:path.travel, 检出接触:path.first != null,
      首次接触距终点mm:path.first, 首次接触打印坐标mm:path.point, 首次接触口扫坐标mm:path.scanPoint,
      牙冠对应点就位后口扫坐标mm:path.crownPoint, 首触距投影边缘线mm外正内负:path.marginDistance } })
  const {motion,pathError,jaw,die} = state.report
  return { 牙模:stats(jaw), 代型:die && stats(die), 打印坐标拔出方向:motion?.axis,
    就位路径状态:pathError ?? (motion ? '已检查直线就位' : '无确认就位轴') }
}
