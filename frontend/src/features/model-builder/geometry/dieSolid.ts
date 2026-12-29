import type { Manifold, ManifoldToplevel } from 'manifold-3d'
import type { Finish, Geometry, Report, XY } from '../types'
import { dieProfile, grooveCutter, heightAt } from './dieProfile.ts'
import { checkCollar } from './dieCollar.ts'
import { adaptiveContour } from './adaptiveContour.ts'
import { marginDeviation } from './dieRegistration.ts'
import { auditGroove } from './grooveAudit.ts'
import { dieFrame, protectPreparation, verifyPreparation } from './dieRelief.ts'

type Own = (part: Manifold) => Manifold
const facets = 64

function expanded(lib: ManifoldToplevel, path: XY[], extra: number) {
  if (!extra) return path
  const original = new lib.CrossSection(path)
  const larger = original.offset(extra,'Miter',4)
  try {
    const contours = larger.toPolygons()
    if (contours.length !== 1 || contours[0].length < 3)
      throw Error('代型配合孔轮廓断裂，请减小间隙或调整边缘线')
    return contours[0]
  } finally { larger.delete(); original.delete() }
}

// Erode the lower part of a vertical envelope by distance (knee-z)*tan(angle).
// Each edge contributes a triangular wedge swept parallel to that edge.
// At re-entrant corners the closest point can be the vertex itself, hence
// the additional conical cuts. Unlike scaling about a centre this gives the
// same draft to the long and short sides of a non-circular preparation.
function drafted(lib: ManifoldToplevel, own: Own, path: XY[], bottom: number, knee: number, top: number, slope: number) {
  const M = lib.Manifold
  const prism = own(own(M.extrude(path,top-bottom)).translate([0,0,bottom]))
  if (!slope) return prism
  const z = bottom-0.1, depth = (knee-z)*slope
  const tip = own(own(M.cylinder(knee-z,depth,0,facets)).translate([0,0,z]))
  const cuts = [prism]
  for (let i=0; i<path.length; i++) {
    const [u,v] = path[(i+path.length-1)%path.length]
    const [x,y] = path[i], [a,b] = path[(i+1)%path.length]
    const length = Math.hypot(a-x,b-y), dx = (a-x)/length, dy = (b-y)/length
    const wedge = own(M.extrude([[-0.1,z],[depth,z],[0,knee],[-0.1,knee]],length))
    cuts.push(own(wedge.transform([-dy,dx,0,0, 0,0,1,0, dx,dy,0,0, x,y,0,1])))
    if ((x-u)*dy < (y-v)*dx) cuts.push(own(tip.translate([x,y,0])))
  }
  return own(M.difference(cuts))
}

function attached(part: Manifold) {
  if (part.status() !== 'NoError' || part.isEmpty() || !(part.volume() > 0))
    throw Error('代型布尔结果为空或不完整，请检查边缘线、打印范围与参数')
}

// The die and the socket share one footprint, seat, and vertical axis.
// No margin in the source case means an explicit manual chamfered section.
export function separate(lib: ManifoldToplevel, own: Own, outer: Manifold, s: Finish,
  height: number, report: Report, source: Geometry, copy = false, refine = false) {
  const M = lib.Manifold
  const { width, depth, angle, clearance: c, offset = 0.8, taper = 3 } = s
  const profile = s.margin ? dieProfile(lib,s.margin) : undefined
  const center = profile?.center ?? s.center
  if (!center) throw Error('请在预览中点选代型中心')
  const [x,y] = center
  if (!(Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(angle)))
    throw Error('请核对代型中心和角度')
  if (profile) {
    if (!(offset >= 0.2 && offset <= 2 && taper >= 0 && taper <= 8))
      throw Error('代型外扩须为 0.2–2 mm，锥度须为 0–8°')
    if (s.planes?.some(([a,b,c,d]) => profile.rim.some(([x,y,z]) => a*x+b*y+c*z <= d)))
      throw Error('打印范围切到边缘线，请扩大打印范围或复核牙位')
    report.marginDeviation = marginDeviation(source,report.scanFaces,profile.rim)
  } else if (!(width >= 5 && width <= 16 && depth >= 5 && depth <= 18))
    throw Error('请核对代型分区尺寸')
  if (!copy && !(height >= 5 && c >= 0.05 && c <= 0.4))
    throw Error('代型需至少 5 mm 的底座高度及有效的配合参数')
  const seat = height-0.75
  const bottom = copy ? -0.1 : seat, top = outer.boundingBox().max[2]+1
  const hits = outer.rayCast([x,y,-1], [x,y,top])
  if (!hits.some(hit => hit.position[2] >= height))
    throw Error('目标位置未覆盖牙面，请复核目标牙位与打印范围')
  const transform = (section: XY[], z: number, h: number) =>
    own(own(own(M.extrude(section,h)).rotate([0,0,angle])).translate([x,y,z]))
  const a = width/2, b = depth/2, d = 0.8
  const knee = profile?.minZ ?? bottom
  const slope = profile ? Math.tan(taper*Math.PI/180) : 0
  if (profile && (knee <= Math.max(0,bottom) || profile.maxZ >= top))
    throw Error('代型边缘线未对齐牙模，请检查配准或模型方向')
  // Keep the requested normal clearance. Bound the polygonal cone by
  // its sagitta, and use the exact same draft on both tools.
  const gap = c*Math.hypot(1,slope)+(knee-bottom)*slope*(1-Math.cos(Math.PI/facets))
  function contours(distance: number): XY[][] {
    // Quantise the shared generated collar once, before drafting and offsetting
    // its socket. Separate rounding of the two tools can invert tiny triangles
    // where long cut walls meet the scan. Never round the margin itself.
    const path: XY[] = profile ? profile.offset(distance).map(([x,y]) => [Math.fround(x),Math.fround(y)]) :
      [[-a+d,-b],[a-d,-b],[a,-b+d],[a,b-d],[a-d,b],[-a+d,b],[-a,b-d],[-a,-b+d]]
    return copy ? [path] : [path, expanded(lib,path,gap)]
  }
  const fixed = contours(offset)
  const orientCopy = !!(copy && s.removalAxis && s.groove)
  const paths = profile ? checkCollar(outer,profile.rim,fixed,offset,contours,report,s.adaptive && !orientCopy ? avoid => {
    const {path,min,max} = adaptiveContour(lib,profile.rim,fixed[0],offset,copy ? 0 : gap,avoid)
    return {paths:copy ? [path] : [path,expanded(lib,path,gap)],min,max}
  } : undefined,!orientCopy) : fixed
  const body = (path: XY[]) => profile ? drafted(lib,own,path,bottom,knee,top,slope) :
    transform(path,bottom,top-bottom)
  if (orientCopy && profile && s.removalAxis && s.groove && report.dieWarning) {
    const frame = dieFrame(s.removalAxis,report.toScan,profile.rim)
    const aligned = own(outer.transform(frame.to))
    const local = dieProfile(lib,profile.rim.flatMap(frame.point))
    const {safe,vertices,projection} = protectPreparation(lib,source,report.scanFaces,frame,local)
    const localPaths = (width:number):XY[][]=>[local.offset(width).map(([x,y])=>[Math.fround(x),Math.fround(y)])]
    const limits = localPaths(offset)
    const localSurvey={...report}
    const outline = s.adaptive ? checkCollar(aligned,local.rim,limits,offset,localPaths,localSurvey,avoid=>{
      const {path,min,max}=adaptiveContour(lib,local.rim,limits[0],offset,0,avoid)
      return {paths:[path],min,max}
    }) : limits
    const end = aligned.boundingBox().max[2]+1
    const start = aligned.boundingBox().min[2]-1
    const wall = drafted(lib,own,outline[0],start,local.minZ,end,slope)
    const blank = own(aligned.intersect(wall))
    attached(blank)
    const shoulder = grooveCutter(lib,own,local,{...s.groove,width:offset+0.12},refine,undefined,undefined,
      {lip:Math.min(0.15,s.groove.top/2),end},safe.rim)
    let stock = own(blank.subtract(shoulder))
    attached(stock)
    const pieces=stock.decompose().map(own)
    if(pieces.length!==1) {
      const onBed=pieces.filter(p=>Math.abs(own(p.transform(frame.back)).boundingBox().min[2])<1e-5)
      const [x,y]=local.center
      if(onBed.length!==1 || outer.decompose().map(own).length!==1 || pieces.some(p=>p!==onBed[0] &&
        (p.boundingBox().min[2]<=local.maxZ+Math.max(0.35,s.groove!.top) || p.rayCast([x,y,start],[x,y,end]).length)))
        throw Error('代型包含独立碎片，请复核边缘线与邻牙')
      stock=onBed[0]
      report.excludedOverhangs=pieces.length-1
    }
    report.dieTaper = taper
    const cutter = grooveCutter(lib,own,local,s.groove,refine,s.variableGroove ? outline[0] : undefined,report,undefined,safe.rim)
    let part = own(stock.subtract(cutter))
    // At binary32 precision an intersection on a scan vertex can fold an
    // extremely thin boolean sliver. Only after a rejected export, collapse
    // 1 nm slivers then recheck the complete preparation and the actual cut.
    if(refine)part=own(part.simplify(1e-6))
    attached(part)
    verifyPreparation(part,vertices)
    report.grooveVolume=stock.volume()-part.volume()
    if (!(report.grooveVolume>1e-6))throw Error('开沟未切到代型，请复核边缘线、模型方向和开沟距离')
    report.grooveAudit=auditGroove(stock,part,cutter,local.rim,s.groove,report.grooveWidths?.path)
    if(report.grooveAudit.residual)throw Error('开沟后刀具范围内仍有残留材料，请复核沟槽尺寸和边缘线')
    if(part.decompose().map(own).length!==1)throw Error('代型包含独立碎片，请复核边缘线与邻牙')
    // Rigid rotations may leave roundoff below the print bed (about 1e-14 mm).
    // Snap only those floor points before checking the final STL.
    const die = own(own(part.transform(frame.back)).warp(v=>{if(Math.abs(v[2])<1e-9)v[2]=0}))
    attached(die)
    if (die.volume()<20 || Math.abs(die.boundingBox().min[2])>1e-5)
      throw Error('额外代型未延伸到平底或体积过小，请调整分区')
    const mesh=die.getMesh()
    const deviation=marginDeviation({...source,positions:mesh.vertProperties,indices:mesh.triVerts},mesh.triVerts.length/3,profile.rim)
    if(deviation>report.marginDeviation!+1e-5)throw Error('开沟破坏代型边缘线，已停止切削')
    report.relief={axis:s.removalAxis,originalRise:report.dieRiskRise!,shoulderVolume:blank.volume()-stock.volume(),
      protectedVertices:vertices.length,projection}
    report.dieMethod='margin'
    report.dieOffset=offset
    delete report.dieWarning
    delete report.dieSuggestedOffset
    delete report.dieSuggestedRise
    delete report.dieRiskPoint
    checkCollar(part,safe.rim,outline,offset,localPaths,report,undefined,false)
    if(report.dieWarning && report.dieRiskPoint) {
      report.dieRiskPoint=frame.bed(report.dieRiskPoint)
      report.dieWarning='就位方向分割后高出保护轮廓 '+report.dieRiskRise!.toFixed(2)+' mm，请复核邻牙'
    }
    if(report.grooveAudit.roofPoint)report.grooveAudit.roofPoint=frame.bed(report.grooveAudit.roofPoint)
    // Both overlays are rendered with the unmodified bed-space margin.
    const bedXY=([x,y]:XY):XY=>{
      const [u,v]=frame.bed([x,y,heightAt(local.rim,[x,y])])
      return [u,v]
    }
    if(localSurvey.contour)report.contour={...localSurvey.contour,path:outline[0].map(bedXY)}
    if(report.grooveWidths)report.grooveWidths.path=report.grooveWidths.path.map(bedXY)
    return {model:outer,die}
  }
  let die = own(outer.intersect(body(paths[0])))
  attached(die)
  if (profile) {
    const pieces = die.decompose().map(own)
    if (pieces.length !== 1) {
      // A neighbouring crown may overhang the copy prism. It can only be
      // excluded from a replica, never from a socket or the original jaw.
      // Require a single intact source, one floor-connected preparation and
      // positive separation of every other component above the ENTIRE rim.
      const ambiguous = '代型分区包含独立碎片或邻牙，请减小外扩或调整方向'
      if (!copy || outer.decompose().map(own).length !== 1) throw Error(ambiguous)
      const seated = pieces.filter(p => Math.abs(p.boundingBox().min[2]) <= 1e-5)
      if (seated.length !== 1) throw Error(ambiguous)
      const candidate = seated[0]
      attached(candidate)
      const overhangs = pieces.filter(p => p !== candidate)
      for (const p of overhangs) {
        attached(p)
        if (p.boundingBox().min[2] <= profile.maxZ + Math.max(0.35, s.groove?.top ?? 0) ||
          p.rayCast([x,y,0], [x,y,top]).length) throw Error(ambiguous)
      }
      if (!candidate.rayCast([x,y,0], [x,y,top]).some(hit => hit.position[2] >= height))
        throw Error(ambiguous)
      const mesh = candidate.getMesh()
      if (mesh.numProp !== 3 || mesh.mergeFromVert.length) throw Error(ambiguous)
      const deviation = marginDeviation({ ...source, positions:mesh.vertProperties, indices:mesh.triVerts },
        mesh.triVerts.length / 3, profile.rim)
      if (report.marginDeviation == null || deviation > report.marginDeviation + 1e-5) throw Error(ambiguous)
      report.excludedOverhangs = overhangs.length
      report.marginDeviation = Math.max(report.marginDeviation, deviation)
      die = candidate
    }
  }
  if (profile && s.groove) {
    report.dieTaper = taper
    const cutter = grooveCutter(lib,own,profile,s.groove,refine,s.variableGroove ? paths[0] : undefined,report)
    const relieved = own(die.subtract(cutter))
    attached(relieved)
    if (relieved.decompose().map(own).length !== 1)
      throw Error('开沟后代型出现独立碎片，请复核沟宽、向颌面距离及轮廓外扩')
    const removed = die.volume()-relieved.volume()
    if (!(removed > 1e-6)) throw Error('开沟未切到代型，请复核边缘线、模型方向和开沟距离')
    report.grooveVolume = removed
    report.grooveAudit = auditGroove(die, relieved, cutter, profile.rim, s.groove, report.grooveWidths?.path)
    if (report.grooveAudit.residual)
      throw Error('开沟后刀具范围内仍有残留材料，请复核沟槽尺寸和边缘线')
    die = relieved
  }
  report.dieMethod = profile ? 'margin' : 'manual'
  if (profile) { report.dieOffset = offset; report.dieTaper = taper }
  if (copy) {
    if (die.volume() < 20 || Math.abs(die.boundingBox().min[2]) > 1e-5)
      throw Error('额外代型未延伸到平底或体积过小，请调整分区')
    return { model: outer, die }
  }
  // Expand parallel to every chord and the anti-rotation flat. Increasing
  // a circle radius and re-sampling the arc can undersize the actual gap.
  const length = Math.min(5,seat-1.3)
  const pin: XY[] = Array.from({length: 49}, (_,i) => {
    const t = Math.PI/4+3*Math.PI*i/96
    return [1.55*Math.cos(t),1.55*Math.sin(t)]
  })
  const peg = transform(pin,seat-length,length+0.4)
  const socket = transform(expanded(lib,pin,c),seat-length-c,length+c+0.4)
  if (own(socket.subtract(outer)).volume() > 1e-6) throw Error('定位孔将穿透侧壁，请移动代型中心或调整模型方向')
  if (own(own(socket.trimByPlane([0,0,1],seat)).subtract(die)).volume() > 1e-6)
    throw Error('代型座面不足以容纳定位孔，请减小锥度或增加外扩')
  die = own(die.add(peg))
  const housing = own(body(paths[1]).add(socket))
  const [cutout,model] = outer.split(housing).map(own)
  if (profile && cutout.decompose().map(own).length !== 1)
    throw Error('配合孔分区包含独立碎片或邻牙，请减小外扩或调整方向')
  attached(die)
  attached(model)
  if (die.volume() < peg.volume()+20 || own(model.intersect(die)).volume() > 1e-5)
    throw Error('代型尺寸不足或与底座干涉，请调整位置')
  report.dieClearance = c
  return { model, die }
}
