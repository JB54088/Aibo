import test from 'node:test'
import assert from 'node:assert/strict'
import Module from 'manifold-3d'
import { initialFinish } from '../src/features/model-builder/types.ts'
import { separate } from '../src/features/model-builder/geometry/dieSolid.ts'
import { auditDie } from '../src/features/model-builder/geometry/dieAudit.ts'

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
  // No control point is displaced. The closing edge crosses the recess.
  const pit = own(own(lib.Manifold.cube([1.2,1.3,1.5])).translate([10.4,10.4,11]))
  assert.throws(() => build({},true,own(base.subtract(pit))),/0\.35 mm/)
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

test('沟槽外侧窄脊分离后仍保留完整座面、原始边缘和可装配的定位销', t => {
  const { build, own, base } = fixture(t)
  const ridge = own(own(lib.Manifold.cube([0.14,1,1.05])).translate([19.25,10,11.8]))
  const scan = own(base.add(ridge))
  for (const copy of [true,false]) {
    const ref = build({ groove },copy)
    const { die, model, report } = build({ groove },copy,scan)
    assert.equal(report.grooveChips,1)
    const adaptive = build({ groove, variableGroove:true },copy,scan)
    assert.equal(adaptive.report.grooveChips,undefined)
    assert.ok(adaptive.report.grooveWidths.min > 0.1 && adaptive.report.grooveWidths.min < 0.15)
    assert.ok(adaptive.report.grooveWidths.max > 0.49 && adaptive.report.grooveWidths.max <= groove.width+1e-6)
    assert.equal(adaptive.report.grooveAudit.residual,0)
    assert.ok(adaptive.die.rayCast([19.32,10.5,15],[19.32,10.5,0])[0].position[2] > 12.8)
    assert.equal(report.grooveAudit.residual,0)
    assert.equal(report.marginDeviation,0)
    assert.ok(Math.abs(die.volume()-ref.die.volume()) < 1e-5)
    assert.deepEqual(die.rayCast([15,11,15],[15,11,0]).map(hit=>hit.position),
      ref.die.rayCast([15,11,15],[15,11,0]).map(hit=>hit.position))
    if (copy) assert.equal(model,scan)
    else {
      const { dieGap } = auditDie(surface(model),surface(die),5.25,0.12)
      assert.ok(Math.abs(dieGap-0.12)<5e-6)
    }
  }
})

test('仅额外代型可排除来自同一牙弓、远离边缘线的悬空邻牙分区', t => {
  const { build, own, base } = fixture(t)
  const box = (size, origin) => own(own(lib.Manifold.cube(size)).translate(origin))
  const pillar = box([1,1,4],[22,10,11.5])
  const arch = (x,z) => own(lib.Manifold.union([base,pillar,box([23-x,1,1],[x,10,z])]))
  const overhang = arch(19.2,13)
  const original = overhang.volume()
  const result = build({groove},true,overhang)
  assert.equal(result.report.excludedOverhangs,1)
  assert.equal(result.model,overhang)
  assert.equal(result.model.volume(),original)
  assert.ok(Math.abs(result.die.volume() - build({groove}).die.volume()) < 1e-6)
  assert.equal(result.report.marginDeviation,0)
  assert.throws(()=>build({groove},false,overhang),/独立碎片/)
  assert.throws(()=>build({groove},true,arch(19.2,12.4)),/独立碎片/)
  assert.throws(()=>build({groove},true,arch(14,13)),/独立碎片/)
})

test('可拆卸代型的斜壁和 D 形定位孔都能通过连续拔出校验', t => {
  const { build } = fixture(t)
  for (const clearance of [0.05,0.12,0.4]) {
    const { die, model } = build({ clearance, groove, angle:23 },false)
    const { dieGap } = auditDie(surface(model),surface(die),5.25,clearance)
    assert.ok(Math.abs(dieGap-clearance)<5e-6)
  }
})

test('外圈以内的窄突起仍被检出，建议仅供选择，应用后重新核查', t => {
  const { build, own, base } = fixture(t)
  const bump = own(own(lib.Manifold.cube([0.04,0.04,1.8])).translate([19.58,10.03,11.8]))
  const scan = own(base.add(bump))
  const result = build({},true,scan)
  const r = result.report
  assert.ok(Math.abs(r.dieRiskRise-1.6)<1e-5)
  assert.equal(r.dieOffset,0.8)
  assert.equal(r.dieSuggestedOffset,0.55)
  assert.equal(r.dieSuggestedRise,0)
  assert.ok(result.die.rayCast([19.6,10.05,16],[19.6,10.05,0])[0].position[2]>13.5)
  const revised = build({ offset:r.dieSuggestedOffset },true,scan)
  assert.equal(revised.report.dieRiskRise,r.dieSuggestedRise)
  assert.equal(revised.report.dieWarning,undefined)
  assert.equal(revised.model,scan)
  assert.deepEqual(revised.die.rayCast([19.6,10.05,16],[19.6,10.05,0]),[])
  const socket = build({},false,scan)
  assert.ok(socket.report.dieSuggestedOffset < r.dieSuggestedOffset)
  assert.equal(socket.report.dieSuggestedOffset,0.45)
  const fitted = build({ offset:socket.report.dieSuggestedOffset },false,scan)
  assert.equal(fitted.report.dieWarning,undefined)
  assert.ok(Math.abs(auditDie(surface(fitted.model),surface(fitted.die),5.25,0.12).dieGap-0.12)<5e-6)
})

test('射线间的细棱、保留区牙尖和最小外扩时残余高差分别处理', t => {
  const { build, own, base } = fixture(t)
  const tooth = own(own(lib.Manifold.cube([3,3,5])).translate([13,9,11]))
  const prep = own(base.add(tooth))
  assert.equal(build({},true,prep).report.dieRiskRise,0)
  // 0.02 mm ridge runs right across the collar between the nominal
  // 0.10 mm ray probes. Both ends are outside the band being inspected.
  const ridge = own(own(lib.Manifold.cube([3,0.02,1.2])).translate([18,10.03,11.8]))
  const high = build({},true,own(prep.add(ridge)))
  assert.ok(Math.abs(high.report.dieRiskRise-1)<1e-5)
  assert.ok(Math.abs(high.report.dieRiskPoint[0]-19.8)<1e-5)
  assert.equal(high.report.dieSuggestedOffset,undefined)
  // A lower setting can improve the overhang but must not clear the warning.
  const lower = own(own(lib.Manifold.cube([1.2,0.03,0.6])).translate([19.11,9.23,11.8]))
  const higher = own(own(lib.Manifold.cube([0.7,0.05,2])).translate([19.43,12.12,11.8]))
  const scan = own(own(prep.add(lower)).add(higher))
  const { report } = build({},true,scan)
  assert.ok(Math.abs(report.dieSuggestedRise-0.4)<1e-5)
  const changed = build({offset:report.dieSuggestedOffset},true,scan)
  assert.match(changed.report.dieWarning,/邻牙/)
  assert.equal(changed.report.dieRiskRise,report.dieSuggestedRise)
})

test('局部外扩保护邻牙，远离高点仍为原宽，锥度及定位孔沿新轮廓重建', t => {
  const { build, own, base } = fixture(t)
  const bump = own(own(lib.Manifold.cube([3,1,2.2])).translate([19.5,10,11.8]))
  const scan = own(base.add(bump))
  const nominal = build({offset:0.8},true,scan)
  assert.ok(Math.abs(nominal.report.dieRiskRise-2)<1e-6)
  assert.equal(nominal.report.contour,undefined)
  for (const copy of [true,false]) {
    const { die, model, report } = build({adaptive:true},copy,scan)
    const {min,max,adjusted,originalRise,path} = report.contour
    assert.ok(adjusted && min>=0.2 && min<0.5 && max===0.8)
    assert.ok(Math.abs(originalRise-2)<1e-6)
    assert.equal(report.dieRiskRise,0)
    assert.equal(report.dieWarning,undefined)
    assert.ok(path.length>4 && path.flat().every(Number.isFinite))
    const cut = (y,z) => die.rayCast([15,y,z],[30,y,z])[0].position[0]
    assert.ok(cut(10.5,11.99) < (copy?19.5:19.38))
    assert.ok(Math.abs(cut(13.8,11.99)-19.8)<0.005)
    assert.ok(Math.abs(cut(10.5,11.99)-cut(10.5,11)-0.99*Math.tan(Math.PI/60))<0.002)
    assert.equal(die.rayCast([19.51,10.5,15],[19.51,10.5,0]).length,0)
    assert.equal(die.rayCast([18.99,10.5,15],[18.99,10.5,0])[0].position[2],12)
    assert.equal(model.rayCast([19.51,10.5,15],[19.51,10.5,0])[0].position[2],14)
    if (!copy) assert.ok(Math.abs(auditDie(surface(model),surface(die),5.25,0.12).dieGap-0.12)<5e-6)
  }
})

test('无邻牙风险时保留固定轮廓，触及外扩下限仍显示残余风险', t => {
  const { build, own, base } = fixture(t)
  const fixed = build()
  const clear = build({adaptive:true})
  assert.deepEqual(surface(clear.die),surface(fixed.die))
  assert.equal(clear.report.contour.adjusted,false)
  const low = own(own(lib.Manifold.cube([1.2,0.05,0.8])).translate([19.11,9.23,11.8]))
  const high = own(own(lib.Manifold.cube([0.7,0.05,2])).translate([19.43,12.12,11.8]))
  const scan = own(own(base.add(low)).add(high))
  const { report } = build({adaptive:true},true,scan)
  assert.equal(report.contour.min,0.2)
  assert.ok(report.dieRiskRise>0.35 && report.dieRiskRise<report.contour.originalRise)
  assert.match(report.dieWarning,/邻牙/)
})

test('局部避让保持非凸边缘，真实变宽沟槽跟随收窄后的外沿', t => {
  const { build, own, base } = fixture(t)
  const tooth = own(own(lib.Manifold.cube([1.5,0.8,2])).translate([19.47,9.3,11.8]))
  const scan = own(base.add(tooth))
  const concave = [11,8,12, 19,8,12, 19,11,12, 15,11,12, 15,14,12, 11,14,12]
  const opts = {margin:concave,adaptive:true,variableGroove:true,groove}
  const {die,report} = build(opts,true,scan)
  assert.ok(report.contour.adjusted && report.contour.min<groove.width)
  assert.ok(report.grooveWidths.min<report.contour.min-0.1)
  assert.ok(Math.abs(report.grooveWidths.max-groove.width)<0.002)
  assert.equal(report.grooveAudit.residual,0)
  assert.equal(report.grooveAudit.roof,0)
  const hits = (x,y) => die.rayCast([x,y,13],[x,y,0]).map(hit=>hit.position[2])
  assert.deepEqual(hits(17,12.2),[])
  assert.equal(hits(18.9,9.7)[0],12)
  assert.equal(hits(19.1,9.7)[0],11.5)
  assert.equal(hits(19.36,9.7)[0],12)
})
