import test from 'node:test'
import assert from 'node:assert/strict'
import Module from 'manifold-3d'
import { crownFit, fitSummary, fitWarnings, prepareFit } from '../src/features/model-builder/geometry/crownFit.ts'

const lib = await Module()
lib.setup()
test('print contacts, tiny residuals and incomplete checks keep drafts under review',()=>{
  assert.deepEqual(fitWarnings(undefined),[])
  assert(fitWarnings({}).length)
  assert(fitWarnings({error:'failed'}).length)
  const report={motion:{},jaw:{volume:0,path:{first:0}}}
  assert.deepEqual(fitWarnings({report}),[])
  report.jaw.path.first=0.25
  report.die={volume:2e-10}
  assert.deepEqual(fitWarnings({report}),['牙冠与牙模在就位前接触','牙冠与代型有重叠'])
})
const toScan = [1,0,0,0, 0,0,1,0, 0,-1,0,0, 6,4,8,1]
function box(t, size, origin, pose) {
  const parts = []
  const own = p => { parts.push(p); return p }
  t.after(() => parts.reverse().forEach(p => p.delete()))
  let body = own(own(lib.Manifold.cube(size)).translate(origin))
  if (pose) body = own(body.transform(pose))
  const {vertProperties:positions,triVerts:indices} = body.getMesh()
  return {positions,indices}
}

test('牙冠反变换至牙模坐标，分别求真实体交集，编辑后替换读数',t => {
  const jaw = box(t,[10,10,5],[0,0,0])
  const die = box(t,[2,2,6],[2,2,0])
  const crown = box(t,[2,2,3],[2,2,4.5],toScan)
  const before = crown.positions.slice()
  const report = crownFit(lib,{crown,jaw,die,toScan})
  assert.equal(report.jaw.volume,2)
  assert.equal(report.die.volume,6)
  assert(report.die.mesh.indices.length > 0)
  assert(report.die.point[2] >= 4.5 && report.die.point[2] <= 6)
  assert.deepEqual(before,crown.positions)
  const ticket = JSON.stringify(fitSummary({report}))
  assert(!ticket.includes('positions') && !ticket.includes('indices'))
  const lifted = box(t,[2,2,3],[2,2,6.1],toScan)
  assert.deepEqual(crownFit(lib,{crown:lifted,jaw,die,toScan}),{jaw:{volume:0},die:{volume:0}})
})

test('仅还原已知预览接缝，不对开口牙冠或配准失效报告零干涉', t => {
  const crown = box(t,[2,2,3],[1,1,-1],toScan)
  const jaw = box(t,[8,8,5],[0,0,0])
  const v = jaw.indices[0]
  const positions = Float32Array.from([...jaw.positions,...jaw.positions.subarray(3*v,3*v+3)])
  const indices = jaw.indices.slice()
  indices[0] = jaw.positions.length/3
  const split = {positions,indices,floorSources:Uint32Array.of(v)}
  assert.equal(crownFit(lib,{jaw:split,crown,toScan}).jaw.volume,8)
  assert.throws(()=>crownFit(lib,{jaw,crown:{...crown,indices:crown.indices.slice(3)},toScan}),/闭合/)
  assert.throws(()=>crownFit(lib,{jaw,crown,toScan:[2,...toScan.slice(1)]}),/非刚体/)
  assert.throws(()=>crownFit(lib,{jaw,crown,toScan:[-1,...toScan.slice(1)]}),/镜像/)
})

test('旋转配准后沿真实轴就位，终点无体积交集仍能定位途中碰撞', t => {
  // Bed +Z maps to scan -Y. At the final pose the crown is entirely
  // below a thin ledge. First contact occurs at its top face.
  const crown = box(t,[1,1,1],[2,2,1],toScan)
  const jaw = box(t,[8,8,0.015625],[0,0,3])
  const die = box(t,[1,1,0.5],[2,2,0])
  const fit = crownFit(lib,{jaw,die,crown,toScan,axis:[0,-2,0]})
  assert.equal(fit.pathError,undefined)
  assert.equal(fit.jaw.volume,0)
  assert.equal(fit.jaw.path.first,2.015625)
  assert.equal(fit.jaw.path.point[2],3.015625)
  const [x,y,z] = fit.jaw.path.point
  assert.deepEqual(fit.jaw.path.scanPoint,[6+x,4-z,8+y])
  assert.deepEqual(fit.jaw.path.crownPoint,[6+x,3,8+y])
  assert.equal(fit.jaw.path.marginDistance,undefined)
  const rimAt = offset => {
    // The margin is nonplanar. Project along scan -Y, never scan Z.
    const [a,,b] = fit.jaw.path.scanPoint
    const margin = [[-1,-1],[1,-1],[1,1],[-1,1]].flatMap(([u,v],i)=>[a+u+offset,i,b+v])
    return crownFit(lib,{jaw,crown,toScan,axis:[0,-2,0],margin}).jaw.path
  }
  assert.equal(rimAt(0).marginDistance,-1)
  assert.equal(rimAt(3).marginDistance,2)
  assert.equal(rimAt(3).first,fit.jaw.path.first)
  assert.equal(fit.die.path.first,undefined)
  assert.equal(fit.die.path.scanPoint,undefined)
  assert.equal(fit.motion.axis[2],1)
  const ticket = JSON.stringify(fitSummary({report:fit}))
  assert(ticket.includes('2.015625'))
  assert(!ticket.includes('positions') && !ticket.includes('indices'))
  const missing = crownFit(lib,{jaw,crown,toScan})
  assert.equal(missing.jaw.path,undefined)
  assert.equal(missing.motion,undefined)
  const invalid = crownFit(lib,{jaw,crown,toScan,axis:[0,0,0]})
  assert.equal(invalid.jaw.volume,0)
  assert.match(invalid.pathError,/就位轴/)
  assert.equal(invalid.motion,undefined)
})

test('复用同一牙模时反复换冠及切换就位方向，结果与独立重算一致', t => {
  const jaw = box(t,[10,10,5],[0,0,0])
  const die = box(t,[2,2,6],[2,2,0])
  const target = { jaw, die, toScan }
  const prepared = prepareFit(lib,target)
  t.after(() => prepared.dispose())
  const low = box(t,[1,1,1],[2,2,4.5],toScan)
  const high = box(t,[1,1,1],[2,2,8],toScan)
  for (const [crown,axis] of [[low,[0,-1,0]],[high,[1,0,0]],[low,null]]) {
    assert.deepEqual(prepared.check({crown,axis}),crownFit(lib,{...target,crown,axis}))
  }
  assert.throws(() => prepared.check({crown:{...low,indices:low.indices.slice(3)}}),/闭合/)
  assert.deepEqual(prepared.check({crown:low}),crownFit(lib,{...target,crown:low}))
  prepared.dispose()
  assert.throws(() => prepared.check({crown:low}),/释放/)
})
