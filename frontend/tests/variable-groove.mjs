import test from 'node:test'
import assert from 'node:assert/strict'
import Module from 'manifold-3d'
import { dieProfile, grooveCutter } from '../src/features/model-builder/geometry/dieProfile.ts'
import { auditGroove } from '../src/features/model-builder/geometry/grooveAudit.ts'

const lib = await Module()
lib.setup()
const g = { width:0.5, gingival:0.4, top:0.2 }
const rim = [-3,-2,10, -3,2,10, 3,2,10, 3,-2,10]
const path = [[-3.8,-2.8],[3.3,-2.8],[3.3,2.8],[-3.8,2.8]]
const inspect = (t,points,wall) => {
  const parts = []
  const own = p => { parts.push(p); return p }
  t.after(() => parts.reverse().forEach(p=>p.delete()))
  const profile = dieProfile(lib,points)
  const report = {dieTaper:3}
  const cutter = grooveCutter(lib,own,profile,g,false,wall,report)
  const hits = (x,y) => cutter.rayCast([x,y,0],[x,y,20]).map(p=>p.position[2])
  const base = own(own(lib.Manifold.cube([10,10,10])).translate([-5,-5,0]))
  const die = own(base.subtract(cutter))
  const widths = report.grooveWidths
  const audit = auditGroove(base,die,cutter,profile.rim,g,widths?.path)
  assert.equal(audit.residual,0)
  assert.equal(audit.roof,0)
  assert.ok(audit.cutSamples>0)
  return { hits, widths, volume:die.volume(), audit }
}

test('真实布尔开沟仅在代型外扩不足处限宽，保留对侧宽度及锥度下的支承', t => {
  const variable = inspect(t,rim,path)
  const fixed = inspect(t,rim)
  const {min,max,limited,samples} = variable.widths
  assert.ok(min>0.17 && min<0.18)
  assert.ok(max>0.499 && max<=g.width)
  assert.ok(limited>0 && limited<samples)
  assert.equal(variable.hits(3.15,0).length,2)
  assert.equal(variable.hits(3.19,0).length,0)
  assert.equal(variable.hits(-3.49,0).length,2)
  assert.equal(variable.hits(-2.99,0).length,0)
  assert.equal(fixed.widths,undefined)
  assert.equal(fixed.hits(3.19,0).length,2)
  assert.ok(variable.volume>fixed.volume)
  assert.equal(variable.audit.cutSamples,variable.audit.samples)
})

test('局部限宽保留非平面边缘的窄折点，充足空间按处方上限构造外环', t => {
  const x = 0.11, h = 0.48, d = 0.085
  const peak = [-3,-2,10, -3,2,10, x-d,2,10, x,2,10+h, x+d,2,10, 3,2,10, 3,-2,10]
  const variable = inspect(t,peak,[[-3.8,-2.8],[3.8,-2.8],[3.8,2.4],[-3.8,2.4]])
  for (const y of [2.01,2.125,2.259]) {
    const [floor,ceiling] = variable.hits(x,y)
    assert.ok(Math.abs(floor-(10+h-g.gingival))<0.001)
    assert.ok(Math.abs(ceiling-(10+h+g.top))<0.001)
  }
  const roomy = inspect(t,rim,[[-3.8,-2.8],[3.8,-2.8],[3.8,2.8],[-3.8,2.8]])
  assert.equal(roomy.widths.limited,0)
  // Even an unconstrained nominal contour can round outward in the STL.
  // The actual cut must reach the requested flank without crossing the cap.
  assert.ok(roomy.widths.max <= g.width)
  assert.ok(roomy.widths.min > g.width-0.001)
  assert.equal(roomy.hits(3.49999,0).length,2)
  assert.equal(roomy.hits(3.50001,0).length,0)
  assert.ok(roomy.volume >= inspect(t,rim).volume)
})

test('窄凹槽两侧分别限宽，保留中间支承并拒绝侵入牙体的分区', t => {
  const bank = [-3,-2,10, 3,-2,10, 3,2,10, 0.3,2,10, 0.3,0,10, -0.3,0,10, -0.3,2,10, -3,2,10]
  const variable = inspect(t,bank,[[-3.8,-2.8],[3.8,-2.8],[3.8,2.8],[-3.8,2.8]])
  assert.equal(variable.hits(0,1).length,0)
  assert.equal(variable.hits(0.1,1).length,2)
  assert.equal(variable.hits(-0.1,1).length,2)
  assert.ok(Math.abs(variable.widths.min-0.24)<0.001)
  assert.throws(()=>inspect(t,rim,[[-3.8,-2.8],[3.1,-2.8],[3.1,2.8],[-3.8,2.8]]),/支承/)
})
