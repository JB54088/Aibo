import test from 'node:test'
import assert from 'node:assert/strict'
import {motionEnvelope,indexEnvelope,reliefDemand,improvedMotion,shadowPreserved,adaptDynamic} from '../src/lib/dynamicAdapt.ts'
import {initialGuidance,indexOpposition,jawPose,steps} from '../src/lib/jawMotion.ts'
import {simulateReview} from '../src/lib/crownReview.ts'

const plane={
 xyz:new Float32Array([-20,-20,0,20,-20,0,20,20,0,-20,20,0]),
 triangles:new Uint32Array([0,1,2,0,2,3]),
}
const low=[-20,-20,-10,20,20,0]
const envelope=(upper,z,y=0)=>motionEnvelope({...plane,upper,
 points:new Float32Array([0,y,upper?z:-z,100,100,0])},low,initialGuidance)

for (const upper of [true,false]) {
 test((upper?'upper':'lower')+' excursion envelope matches the refined review and locks uncovered samples',()=>{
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
 test((upper?'upper':'lower')+' cached partial rechecks match independent projection and retain the reference',()=>{
   const points=Float32Array.of(0,0,.1,0,19.5,-.3,100,100,0)
   const surface={...plane,upper,points}
   const {before,evaluate}=indexEnvelope(surface,low,initialGuidance)
   for(const i of [0,1,2]){
     const candidate=points.slice()
     candidate.set([.05,0,.6],i*3)
     assert.deepEqual(evaluate(candidate),motionEnvelope({...surface,points:candidate},low,initialGuidance))
   }
   assert.deepEqual(before,motionEnvelope(surface,low,initialGuidance))
   assert.throws(()=>evaluate(points.subarray(0,3)),/不匹配/)
 })
}
test('a narrow interference at 0.05 mm of forward travel is not missed between player frames',()=>{
 const surface={xyz:Float32Array.of(...plane.xyz,-.02,.03,.45,.02,.03,.45,0,.07,.45),
   triangles:Uint32Array.of(...plane.triangles,4,5,6),upper:true,points:Float32Array.of(0,0,.2)}
 const guidance={...initialGuidance,angle:0}, measure=indexOpposition(surface)
 for(let i=0;i<=steps;i++)assert(measure(jawPose({motion:'forward',lowerBounds:low,guidance},i),i).minimum>0)
 const forward=motionEnvelope(surface,low,guidance).paths.find(p=>p.motion==='forward')
 const review=simulateReview(surface,low,guidance).find(p=>p.motion==='forward')
 assert(Math.abs(forward.worst+.25)<1e-6)
 assert.equal(forward.count,1)
 assert.equal(review.min,forward.worst)
 assert.equal(review.at,.05)
 assert.equal(review.affected,1)
 assert.deepEqual(review.values,forward.minima)
})
test('preserve each measured side, cervical seam and coverage of the insertion shadow',()=>{
 const values=(a,b,rim=.1,lost=0)=>Float64Array.of(a,b,lost,0,0,0,0,rim)
 const before=values(-.3,.1)
 assert(shadowPreserved(before,values(-.2,.02)))
 assert(!shadowPreserved(before,values(-.2,-.01)))
 assert(!shadowPreserved(before,values(-.2,NaN)))
 assert(!shadowPreserved(before,values(-.2,.02,-.01)))
 assert(!shadowPreserved(before,values(-.2,.02,.1,1)))
 assert(!shadowPreserved(before,new Float64Array()))
})
test('a reduced global worst may not hide a new local interference on another excursion',()=>{
 const before=envelope(true,-.8), after=envelope(true,-.5)
 before.paths[1].minima[0]=.05
 after.paths[1].minima[0]=-.1
 assert(!improvedMotion(before,after))
})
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
 for(const passes of [0,2,4,1.5])
   assert.throws(()=>adaptDynamic(null,null,[],{...args,guidance:initialGuidance,passes}),/参数/)
})
