import test from 'node:test'
import assert from 'node:assert/strict'
import Module from 'manifold-3d'
import { auditDie } from '../src/features/model-builder/geometry/dieAudit.ts'

const lib = await Module()
lib.setup()
const M = lib.Manifold
const seat = 4.25, tip = 1.25, c = 0.12

// Independent solids with separately adjustable socket, pin and tip gaps.
function fixture({ wall = c, peg = c, floor = c, taper = 0, notch = false, ridge = false } = {}) {
  const parts = []
  const own = p => { parts.push(p); return p }
  const box = (w,d,z,h,x = 0) => own(own(M.cube([w,d,h])).translate([x-w/2,-d/2,z]))
  const profile = (x,h) => {
    const shape = [[-x,-3],[x,-3],[x,3],[-x,3]]
    const solid = own(M.extrude(shape,h,0,0,[1 + taper*h/x,1]))
    return own(solid.translate([0,0,seat]))
  }
  const surface = part => {
    const rotated = own(own(part.rotate([0,0,17])).translate([-20,11,0]))
    const mesh = rotated.getMesh()
    return { positions: mesh.vertProperties, indices: mesh.triVerts }
  }
  try {
    const socket = own(profile(4+wall,6).scale([1,1+wall/3,1]))
    const hole = box(2+2*peg,1.8+2*peg,tip-floor,seat-tip+floor+0.2)
    let model = own(box(20,18,0,10).subtract(own(socket.add(hole))))
    let die = own(profile(notch ? 3.5 : 4,3).add(box(2,1.8,tip,seat-tip+0.2)))
    if (ridge) {
      const wedge = own(M.extrude([[-0.2,0],[0.2,0],[0,0.07]],2.2))
      const raised = own(own(wedge.rotate([90,0,0])).translate([0,1.1,tip-floor-0.01]))
      model = own(model.add(raised))
    }
    if (notch) {
      die = own(die.add(box(0.6,2,6.1,0.01,3.7)))
      model = own(model.add(box(0.7,0.3,8.75,0.01,4.15)))
      const overlap = z => own(model.intersect(own(die.translate([0,0,z])))).volume()
      assert.equal(overlap(0),0)
      assert.equal(overlap(2.6),0)
      assert(overlap(2.65) > 0)
      assert.equal(overlap(2.7),0)
    }
    return auditDie(surface(model),surface(die),seat,c)
  } finally {
    for (const part of parts.reverse()) part.delete()
  }
}

test('沿 +Z 复核斜壁及定位柱，承托面贴合不算干涉', () => {
  for (const taper of [0,0.1]) {
    const { dieTravel, dieGap } = fixture({ taper })
    assert.equal(dieTravel,10-tip)
    assert(Math.abs(dieGap-c) < 0.000003)
  }
})

test('静态无重叠、直拔途中仅 0.02 mm 行程有碰撞的台阶仍被拦截', () => {
  assert.throws(() => fixture({ notch:true }), /拔出时发生干涉/)
})

test('区分代型侧面、定位柱和孔底的不足间隙，缺少孔底也拒绝', () => {
  assert.throws(() => fixture({wall:0.119}), /代型侧面最小间隙/)
  assert.throws(() => fixture({peg:0.11838}), /定位柱侧面最小间隙/)
  assert.throws(() => fixture({floor:0.119}), /定位柱底部最小间隙/)
  assert.throws(() => fixture({ridge:true}), /定位柱底部最小间隙/)
  assert.throws(() => fixture({floor:2}), /定位孔/)
})
