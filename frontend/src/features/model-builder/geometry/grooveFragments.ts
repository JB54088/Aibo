import type { CrossSection, Manifold, ManifoldToplevel, Vec3 } from 'manifold-3d'
import type { Finish, Geometry, Report, XY } from '../types'
import { dieProfile, grooveCutter } from './dieProfile.ts'
import { marginDeviation } from './dieRegistration.ts'
import { auditGroove } from './grooveAudit.ts'

type Own = (part: Manifold) => Manifold
type Cut = {
  stock: Manifold
  profile: ReturnType<typeof dieProfile>
  groove: NonNullable<Finish['groove']>
  contour?: XY[]
  protectedRim?: Vec3[]
  seat: number
  toBed?: Own
  refine: boolean
}

class Residual extends Error {
  sites: XY[]
  constructor(sites: XY[]) {
    super('开沟后刀具范围内仍有残留材料，请复核沟槽尺寸和边缘线')
    this.sites = sites
  }
}

// Keep only the accepted body alive. A failed trial must free its WASM
// solids before remeshing the tool; the original blank stays untouched.
export function cutGroove(lib: ManifoldToplevel, own: Own, cut: Cut, report: Report, source: Geometry) {
  function run(refine: boolean, required: XY[]) {
    const parts: Manifold[] = []
    const keep: Own = p => { parts.push(p); return p }
    const trial = {...report}
    let accepted: Manifold | undefined
    try {
      accepted = attempt(lib,keep,{...cut,refine},trial,source,required)
      if (refine) trial.grooveRefined = true
      Object.assign(report,trial)
      return own(accepted)
    } finally {
      for (const p of parts.reverse()) if (p!==accepted) p.delete()
    }
  }
  try { return run(cut.refine,[]) }
  catch (e) {
    if (cut.refine || !(e instanceof Residual)) throw e
    return run(true,e.sites)
  }
}

// The stock has already been checked for disconnected regions. A groove can
// nevertheless isolate a crest above the cutter, or form an internal shell.
// Never pick the largest piece: the actual bed (or pin seat), preparation and
// complete margin must all stay together. This also applies in the tilted frame.
function attempt(lib: ManifoldToplevel, own: Own, cut: Cut, report: Report, source: Geometry, required: XY[]) {
  const {stock,profile,groove,contour,protectedRim,seat,toBed,refine} = cut
  const ambiguous = '开沟后代型出现独立碎片，无法确认与预备体的分界，请复核沟宽、向颌面距离及轮廓外扩'
  function subtract(trial: Report, avoid?: XY[][]) {
    const cutter = grooveCutter(lib,own,profile,groove,refine,contour,trial,undefined,protectedRim,avoid)
    let part = own(stock.subtract(cutter))
    // Same 1 nm sliver repair as on the original tilted-copy retry.
    if (refine && toBed) part = own(part.simplify(1e-6))
    if (part.status() !== 'NoError' || part.isEmpty() || !(part.volume()>0))
      throw Error('代型布尔结果为空或不完整，请检查边缘线、打印范围与参数')
    return {cutter,part,pieces:part.decompose().map(own)}
  }
  function inspect({part,cutter}: ReturnType<typeof subtract>, trial: Report, recovered: boolean) {
    trial.grooveVolume = stock.volume()-part.volume()
    if (!(trial.grooveVolume>1e-6)) throw Error('开沟未切到代型，请复核边缘线、模型方向和开沟距离')
    const failed: XY[] = []
    const audit = auditGroove(stock,part,cutter,profile.rim,groove,trial.grooveWidths?.path,{required,failed})
    if (audit.residual) throw new Residual(failed)
    if (recovered) {
      if (!audit.cutSamples) throw Error(ambiguous)
      const {min,max} = stock.boundingBox(), [x,y] = profile.center
      const column = (p:Manifold) => p.rayCast([x,y,min[2]-1],[x,y,max[2]+1])
      const before = column(stock), after = column(part)
      if (!before.length || before.length!==after.length || before.some((h,i) =>
        h.crossing!==after[i].crossing || Math.abs(h.position[2]-after[i].position[2])>1e-5))
        throw Error(ambiguous)
      const mesh = part.getMesh()
      if (mesh.numProp!==3 || mesh.mergeFromVert.length) throw Error(ambiguous)
      const deviation = marginDeviation({...source,positions:mesh.vertProperties,indices:mesh.triVerts},
        mesh.triVerts.length/3,profile.rim)
      if (report.marginDeviation==null || deviation>report.marginDeviation+1e-5) throw Error(ambiguous)
    }
    trial.grooveAudit = audit
    Object.assign(report,trial)
    return part
  }
  const initial = {...report}
  const first = subtract(initial)
  if (first.pieces.length===1) return inspect(first,initial,false)
  const bedZ = (p:Manifold) => (toBed ? toBed(p) : p).boundingBox().min[2]
  // Negative components are trapped cavities, not removable chips.
  if (bedZ(first.cutter)<=seat+1e-5 || first.pieces.some(p=>p.status()!=='NoError' || !(p.volume()>0)))
    throw Error(ambiguous)
  const seated = first.pieces.filter(p=>Math.abs(bedZ(p)-seat)<=1e-5)
  if (seated.length!==1) throw Error(ambiguous)
  const chips = first.pieces.filter(p=>p!==seated[0])
  const sections: CrossSection[] = []
  const keep = (s:CrossSection) => { sections.push(s); return s }
  try {
    const core = keep(new lib.CrossSection((protectedRim ?? profile.rim).map(([x,y]):XY=>[x,y])))
    const footprints = chips.map(p=>keep(p.project()))
    if (footprints.some(p=>!(p.area()>0) || !keep(p.intersect(core)).isEmpty())) throw Error(ambiguous)

    // Only opt-in variable-width grooves can change their contour. Recut
    // the original blank once, keeping the whole crest, then remeasure.
    if (contour) {
      const trial = {...report}
      try {
        const second = subtract(trial,footprints.flatMap(p=>p.toPolygons()))
        if (second.pieces.length===1) {
          const support = keep(keep(second.cutter.project()).offset(0.10,'Round',2,96))
          if (footprints.every(p=>keep(p.intersect(support)).isEmpty()))
            return inspect(second,trial,true)
        }
      } catch (e) {
        if (e instanceof WebAssembly.RuntimeError || e instanceof Residual) throw e
        // A narrower tool may not fit. Only the original cut can be used below.
      }
    }
    // Rebuild the exact non-planar upper cap as the floor of a test volume.
    // A global minimum elevation cannot distinguish a loose roof on the
    // low side from stock severed below the cutter on the high side.
    const guard = keep(core.offset(0.10+(report.marginDeviation ?? 0)+1e-5,'Round',2,96))
    const above = grooveCutter(lib,own,profile,groove,refine,contour,{...report},
      {lip:groove.top,end:Math.max(stock.boundingBox().max[2],profile.maxZ+groove.top)+1},protectedRim)
    for (const [i,p] of chips.entries()) {
      // The entire fragment must sit directly above the tool and outside
      // the 0.10 mm support band plus the measured registration uncertainty.
      if (p.minGap(first.cutter,0.01)>1e-5 || !keep(footprints[i].intersect(guard)).isEmpty()) throw Error(ambiguous)
      const outside = own(p.subtract(above))
      if (outside.status()!=='NoError' || !outside.isEmpty()) throw Error(ambiguous)
    }
    initial.grooveChips = chips.length
    return inspect({...first,part:seated[0]},initial,true)
  } finally { for (const section of sections.reverse()) section.delete() }
}
