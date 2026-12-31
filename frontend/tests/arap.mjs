import test from 'node:test'
import assert from 'node:assert/strict'
import { deformationAxis, gestureAmount, encodeArap } from '../src/features/crown-editor/arap.ts'

test('ARAP uses the actual occlusal placement and manual model axes', () => {
  assert.deepEqual(deformationAxis('auto',true,[0,3,-4]),[0,.6,-.8])
  assert.deepEqual(deformationAxis('auto',true),[0,0,-1])
  assert.deepEqual(deformationAxis('auto',false,[0,0,0]),[0,0,1])
  assert.deepEqual(deformationAxis('x',true,[0,0,-1]),[1,0,0])
  assert.deepEqual(deformationAxis('y',true),[0,1,0])
  assert.deepEqual(deformationAxis('z',true),[0,0,1])
})

test('coalesced gestures have the same angle, scale or axial displacement as sampled gestures', () => {
  for (const kind of ['occlusal','translate','rotate','scale']) {
    const total = gestureAmount(kind,[1,1])
    const parts = [[.2,.7],[.1,-.3],[.7,.6]].map(p=>gestureAmount(kind,p))
    assert(Math.abs(parts.reduce((a,b)=>a+b)-total)<1e-12)
    if(kind==='rotate') assert.equal(total,Math.PI/12)
    if(kind==='scale') assert.equal(Math.exp(total),1.2)
    if(kind==='occlusal') assert.equal(total,1)
  }
})

test('worker serializes ARAP after the brush and optional pick without accepting invalid controls', () => {
  const cmd={axis:[0,1,0],core:.32,kind:'rotate',amount:.2,final:true}
  assert.deepEqual(encodeArap(cmd),[1,0,1,0,.2,.32,1])
  for (const change of [{axis:[0,0,0]},{kind:'other'},{amount:NaN},{core:1}]) {
    assert.throws(()=>encodeArap({...cmd,...change}))
  }
})
