import test from 'node:test'
import assert from 'node:assert/strict'
import Module from 'manifold-3d'
import { initialFinish } from '../src/modelBuilder/types.ts'
import { separate } from '../src/modelBuilder/dieSolid.ts'
import { auditDie } from '../src/modelBuilder/dieAudit.ts'

const lib = await Module()
lib.setup()
const margin = [11,8,12, 19,8,12, 19,14,12, 11,14,12]
const groove = { width:0.5, gingival:0.5, top:0.5 }
const surface = solid => {
  const { vertProperties:positions, triVerts:indices } = solid.getMesh()
  return { positions, indices }
}
function fixture(t) {
  const parts = []
  const own = p => { parts.push(p); return p }
  t.after(() => parts.reverse().forEach(p => p.delete()))
  const base = own(lib.Manifold.cube([30,22,12]))
  const build = (options = {}, copy = true, outer = base) => {
    const report = { scanFaces: outer.numTri() }
    const settings = { ...initialFinish(), margin, ...options }
    return { ...separate(lib,own,outer,settings,6,report,surface(outer),copy), report }
  }
  return { own, base, build }
}

test('两方向侧壁锥度一致，参考边缘和沟槽尺寸不随长短轴缩放', t => {
  const { base, build } = fixture(t)
  const { model, die, report } = build()
  assert.equal(model,base)
  assert.equal(report.marginDeviation,0)
  assert.equal(report.dieWarning,undefined)
  const slope = Math.tan(3*Math.PI/180)
  for (const z of [1,5,11]) {
    const x = die.rayCast([15,11,z],[30,11,z])[0].position[0]
    const y = die.rayCast([15,11,z],[15,22,z])[0].position[1]
    assert.ok(Math.abs(x-19.8+(12-z)*slope)<1e-5)
    assert.ok(Math.abs(y-14.8+(12-z)*slope)<1e-5)
  }
  const relieved = build({ groove })
  const removed = (28*0.5+Math.PI*0.5**2)*0.5
  assert.ok(Math.abs(relieved.report.grooveVolume-removed)<0.002)
  assert.ok(Math.abs(die.volume()-relieved.die.volume()-removed)<0.002)
  assert.equal(relieved.die.rayCast([15,11,15],[15,11,0])[0].position[2],12)
})

test('三角面贴合检测覆盖三角形内部、超差、裁剪和邻牙风险', t => {
  const { build, own, base } = fixture(t)
  const shifted = dz => margin.map((x,i) => i%3===2 ? x+dz : x)
  assert.ok(Math.abs(build({ margin:shifted(0.3) }).report.marginDeviation-0.3)<1e-5)
  assert.throws(() => build({ margin:shifted(0.36) }),/0\.35 mm/)
  assert.throws(() => build({ planes:[[1,0,0,12]] }),/打印范围/)
  assert.throws(() => build({ groove:{ ...groove, gingival:0 } }),/未切到/)
  const bump = own(own(lib.Manifold.cube([3,1,2.2])).translate([19.5,10,11.8]))
  const high = build({},true,own(base.add(bump)))
  assert.match(high.report.dieWarning,/邻牙/)
  assert.ok(Math.abs(high.report.dieRiskPoint[2]-14)<1e-5)
  const ridge = own(own(lib.Manifold.cube([0.2,1,2.2])).translate([19.1,10,11.8]))
  assert.throws(() => build({ groove },true,own(base.add(ridge))),/开沟后代型出现独立碎片/)
  const island = own(bump.translate([0,0,1]))
  assert.throws(() => build({},true,own(base.add(island))),/独立碎片/)
})

test('可拆卸代型的斜壁和 D 形定位孔都能通过连续拔出校验', t => {
  const { build } = fixture(t)
  for (const clearance of [0.05,0.12,0.4]) {
    const { die, model } = build({ clearance, groove, angle:23 },false)
    const { dieGap } = auditDie(surface(model),surface(die),5.25,clearance)
    assert.ok(Math.abs(dieGap-clearance)<5e-6)
  }
})
