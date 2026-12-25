import test from 'node:test'
import assert from 'node:assert/strict'
import Module from 'manifold-3d'
import { crownFit, fitSummary } from '../src/modelBuilder/crownFit.ts'

const lib = await Module()
lib.setup()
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
})
