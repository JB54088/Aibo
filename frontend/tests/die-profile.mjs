import test from 'node:test'
import assert from 'node:assert/strict'
import Module from 'manifold-3d'
import { dieProfile, grooveCutter } from '../src/modelBuilder/dieProfile.ts'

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
