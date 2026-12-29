import test from 'node:test'
import assert from 'node:assert/strict'
import Module from 'manifold-3d'
import { dieProfile, grooveCutter } from '../src/features/model-builder/geometry/dieProfile.ts'
import { auditGroove } from '../src/features/model-builder/geometry/grooveAudit.ts'
import { cutGroove } from '../src/features/model-builder/geometry/grooveFragments.ts'

const lib = await Module()
lib.setup()

test('轮廓按真实边缘偏移，支持不均匀采样、倒序、重复闭合点和凹形', () => {
  const rim = [[-3,-2,10],[-3,2,10],[0,2,11],[3,2,10],[3,-2,10]]
  const profile = dieProfile(lib, [...rim,rim[0],rim[0]].flat())
  assert.equal(profile.rim.length,5)
  assert.ok(Math.hypot(...profile.center) < 1e-8)
  assert.equal(profile.minZ,10)
  assert.equal(profile.maxZ,11)
  const expanded = profile.offset(0.5)
  assert.deepEqual(expanded,dieProfile(lib,rim.reverse().flat()).offset(0.5))
  assert.equal(Math.max(...expanded.map(p=>p[0])),3.5)
  // Area of a rounded parallel offset of a 6 × 4 mm rectangle.
  const contour = new lib.CrossSection(expanded)
  try {
    assert.ok(Math.abs(contour.area()-(24+20*0.5+Math.PI*0.5**2)) < 0.002)
  } finally { contour.delete() }
  const corner = dieProfile(lib,[0,0,4, 6,0,4, 6,2,4, 2,2,4, 2,6,4, 0,6,4])
  assert.ok(corner.offset(0.5).some(([x,y])=>Math.hypot(x-2.5,y-2.5)<1e-6))
})

test('真实开沟随非平面边缘起伏，限定沟宽和上下距离，保留内侧', () => {
  const profile = dieProfile(lib,[-3,-2,10, -3,2,10, 0,2,11, 3,2,10, 3,-2,10])
  const cutter = grooveCutter(lib,p=>p,profile,{width:0.5,gingival:0.4,top:0.2})
  try {
    const heights = (x,y) => cutter.rayCast([x,y,0],[x,y,20]).map(hit=>hit.position[2])
    for (const x of [-1.5,0,1.5]) {
      assert.deepEqual(heights(x,1.99),[])
      assert.deepEqual(heights(x,2.51),[])
      for (const y of [2.01,2.25,2.49]) {
        const [bottom,top] = heights(x,y)
        const z = 11-Math.abs(x)/3
        assert.ok(Math.abs(bottom-(z-0.4)) < 1e-5)
        assert.ok(Math.abs(top-(z+0.2)) < 1e-5)
      }
    }
    const block = lib.Manifold.cube([10,10,10],true)
    const solid = block.translate([0,0,10])
    const cut = solid.subtract(cutter)
    try {
      assert.equal(cut.status(),'NoError')
      assert.ok(Math.abs((solid.volume()-cut.volume())-cutter.volume()) < 1e-6)
      assert.ok(Math.abs(cutter.volume()-(20*0.5+Math.PI*0.5**2)*0.6) < 0.002)
    } finally { cut.delete(); solid.delete(); block.delete() }
  } finally { cutter.delete() }
})

test('投影重叠、自交、退化和不可用的开沟不能默默变成其他分区', () => {
  assert.throws(()=>dieProfile(lib,[0,0,1,1]),/坐标/)
  assert.throws(()=>dieProfile(lib,[0,0,1, 0,0,2, 1,1,1]),/重叠/)
  assert.throws(()=>dieProfile(lib,[0,0,1, 1,1,1, 1,0,1, 0,1,1]),/自交/)
  assert.throws(()=>dieProfile(lib,[0,0,1, 1,1,1, 2,2,1]),/退化/)
  const profile = dieProfile(lib,[0,0,1, 2,0,1, 1,1,1])
  assert.throws(()=>grooveCutter(lib,p=>p,profile,{width:0.5,gingival:0,top:0}),/开沟/)
  assert.throws(()=>grooveCutter(lib,p=>p,profile,{width:NaN,gingival:1,top:1}),/开沟/)
})

test('0.17 mm 窄波峰位于固定采样点之间，沟内各宽度保持原有高度', () => {
  const x = 0.11, h = 0.48, side = 0.085
  const p = dieProfile(lib,[-3,-2,10, -3,2,10, x-side,2,10, x,2,10+h, x+side,2,10, 3,2,10, 3,-2,10])
  const cutter = grooveCutter(lib,q=>q,p,{width:0.5,gingival:0.4,top:0.2})
  try {
    for (const dx of [-0.05,0,0.05]) for (const y of [2.01,2.25,2.49]) {
      const z = 10+h*(1-Math.abs(dx)/side)
      const hits = cutter.rayCast([x+dx,y,0],[x+dx,y,20])
      assert.equal(hits.length,2)
      assert.ok(Math.abs(hits[0].position[2]-z+0.4)<1e-5)
      assert.ok(Math.abs(hits[1].position[2]-z-0.2)<1e-5)
    }
  } finally { cutter.delete() }
})

test('射线复核区分已切通、未切到、刀具区残留及上方悬盖', t => {
  const parts = []
  const own = p => { parts.push(p); return p }
  t.after(() => parts.reverse().forEach(p=>p.delete()))
  const profile = dieProfile(lib,[-3,-2,10, -3,2,10, 3,2,10, 3,-2,10])
  const g = {width:0.5,gingival:0.4,top:0.2}
  const cutter = grooveCutter(lib,own,profile,g)
  const slab = z => own(own(lib.Manifold.cube([10,10,z])).translate([-5,-5,0]))
  const audit = (stock,result = own(stock.subtract(cutter))) =>
    auditGroove(stock,result,cutter,profile.rim,g)
  const slab10 = slab(10)
  const open = audit(slab10)
  assert.ok(open.samples>100)
  assert.equal(open.samples,open.cutSamples)
  assert.equal(open.roof,0)
  assert.equal(open.residual,0)
  const missed = audit(slab(9.5))
  assert.equal(missed.cutSamples,0)
  assert.equal(missed.residual,0)
  const incomplete = audit(slab10,slab10)
  assert.equal(incomplete.residual,incomplete.samples)
  assert.equal(incomplete.cutSamples,0)
  const hidden = audit(slab(11))
  assert.equal(hidden.samples,hidden.roof)
  assert.equal(hidden.residual,0)
  assert.equal(hidden.samples,hidden.cutSamples)
  assert.ok(Math.abs(hidden.maxRoof-0.8)<1e-5)
  assert.equal(hidden.roofPoint[2],11)
})

function warpedGroove(t, n, x) {
  const parts = []
  const own = p => { parts.push(p); return p }
  t.after(() => parts.reverse().forEach(p=>p.delete()))
  const rim = Array.from({length:n},(_,i) => {
    const a = i*2*Math.PI/n
    const r = 4+0.03*(0.3*Math.sin(10*a)+0.14*Math.sin(29*a))
    return [x+r*Math.cos(a),r*Math.sin(a),10+0.14*Math.sin(7*a)+0.08*Math.sin(24*a)+0.018*Math.cos(23*a)]
  })
  const p = dieProfile(lib,rim.flat())
  const g = {width:0.70,gingival:0.50,top:0.25}
  const stock = own(own(lib.Manifold.cube([18,18,10])).translate([x-9,-9,0]))
  const cutter = grooveCutter(lib,own,p,g)
  return {own,p,g,stock,cutter}
}

test('宽浅沟槽的共边射线按实际三角面复核，仍能检出 0.00003 mm 残留', t => {
  const {own,p,g,stock,cutter} = warpedGroove(t,72,25)
  const inspect = tool => auditGroove(stock,own(stock.subtract(tool)),cutter,p.rim,g)
  const cut = inspect(cutter)
  assert.ok(cut.samples>1000)
  assert.equal(cut.residual,0)
  assert.equal(cut.cutSamples,cut.samples)
  // Keep the exact same probes. Move the physical cutter up by 30 nm.
  const shallow = inspect(own(cutter.translate([0,0,0.00003])))
  assert.equal(shallow.samples,cut.samples)
  assert.equal(shallow.residual,cut.samples)
  assert.equal(shallow.cutSamples,0)
})

test('真实微量残留从原始毛坯精细重切，原位置不可漏查', t => {
  const {own,p,g,stock,cutter} = warpedGroove(t,480,25)
  const failed = []
  const before = auditGroove(stock,own(stock.subtract(cutter)),cutter,p.rim,g,undefined,{required:[],failed})
  assert.ok(failed.length>0)
  assert.equal(failed.length,before.residual)
  const {vertProperties:positions,triVerts:indices} = stock.getMesh()
  const report = {}
  const result = cutGroove(lib,own,{stock,profile:p,groove:g,refine:false,seat:0},report,{positions,indices})
  assert.equal(report.grooveRefined,true)
  assert.equal(report.grooveAudit.residual,0)
  const refined = grooveCutter(lib,own,p,g,true)
  const verify = required => auditGroove(stock,result,refined,p.rim,g,undefined,{required,failed:[]})
  assert.equal(verify(failed).residual,0)
  assert.throws(()=>verify([...failed,p.center]),/复测/)
})
