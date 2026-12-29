import test from 'node:test'
import assert from 'node:assert/strict'
import {motionEnvelope,reliefDemand,improvedMotion,adaptDynamic} from '../src/lib/dynamicAdapt.ts'
import {initialGuidance} from '../src/lib/jawMotion.ts'
import {simulateReview} from '../src/lib/crownReview.ts'

const plane={
 xyz:new Float32Array([-20,-20,0,20,-20,0,20,20,0,-20,20,0]),
 triangles:new Uint32Array([0,1,2,0,2,3]),
}
const low=[-20,-20,-10,20,20,0]
const envelope=(upper,z,y=0)=>motionEnvelope({...plane,upper,
 points:new Float32Array([0,y,upper?z:-z,100,100,0])},low,initialGuidance)

for (const upper of [true,false]) {
 test((upper?'upper':'lower')+' excursion envelope uses the existing 244 simulated frames and locks uncovered samples',()=>{
   const before=envelope(upper,-.8)
   const paths=simulateReview({...plane,upper,points:new Float32Array([0,0,upper?-.8:.8,100,100,0])},low,initialGuidance)
   assert.equal(before.paths.length,4)
   paths.forEach((v,i)=>assert(Math.abs(before.paths[i].worst-v.min)<1e-6))
   assert.equal(before.affected,1)
   assert.equal(before.unobserved,1)
   assert.deepEqual([...reliefDemand(before,.34,new Float32Array())],[.35,-1])
   assert(improvedMotion(before,envelope(upper,-.5)))
   assert(!improvedMotion(before,envelope(upper,-.9)))
   assert(!improvedMotion(before,envelope(upper,.3,25)))
   assert(!improvedMotion(before,before))
 })
}
test('a dropout along one excursion prevents cutting despite valid static coverage',()=>{
 const partial=envelope(true,-.2,19.5)
 assert(partial.zero[0]<0)
 assert.equal(partial.covered[0],0)
 assert.equal(reliefDemand(partial,.34,new Float32Array())[0],-1)
})
test('relief separates static 3D clearance from the motion envelope',()=>{
 const profile=envelope(true,.4)
 const [dz]=reliefDemand(profile,.34,new Float32Array([.28,.28,0]))
 assert(Math.abs(dz-.06)<1e-6)
 assert.equal(reliefDemand(profile,.34,new Float32Array())[0],0)
 assert.throws(()=>reliefDemand(profile,.34,new Float32Array(2)),/不匹配/)
})
test('invalid guidance and experimental lift are rejected before creating a preview',()=>{
 const args={tooth:26,opposing:1,occlusal:.34}
 for(const guidance of [{...initialGuidance,lift:.1},{...initialGuidance,angle:NaN}])
   assert.throws(()=>adaptDynamic(null,null,[],{...args,guidance}),/参数|归零/)
})
