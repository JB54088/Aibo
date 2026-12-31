import test from 'node:test'
import assert from 'node:assert/strict'
import {motionEnvelope,indexEnvelope,reliefDemand,improvedMotion,shadowPreserved,crossingsPreserved,antagonistPreserved,adaptDynamic} from '../src/features/inspection/dynamicAdapt.ts'
import {initialGuidance,indexOpposition,jawPose,steps} from '../src/features/inspection/jawMotion.ts'
import {simulateReview} from '../src/features/inspection/crownReview.ts'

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
for(const upper of [true,false]){
 test((upper?'upper':'lower')+' catches a ridge between refined poses and reports its actual travel',()=>{
   const s=upper?1:-1, guidance={...initialGuidance,angle:0}
   const surface={xyz:Float32Array.of(...plane.xyz,-.02,s*.015,0,.02,s*.015,0,0,s*.025,s*.45),
     triangles:Uint32Array.of(...plane.triangles,4,5,6),upper,points:Float32Array.of(0,0,s*.2)}
   const query={motion:'forward',lowerBounds:low,guidance}
   const measure=indexOpposition(surface)
   for(const i of [0,.5,1])assert(measure(jawPose(query,i),i).minimum>0)
   const {before,evaluate}=indexEnvelope(surface,low,guidance)
   const path=before.paths.find(p=>p.motion==='forward')
   const review=simulateReview(surface,low,guidance).find(p=>p.motion==='forward')
   assert(Math.abs(path.worst+.25)<1e-6)
   assert.equal(path.count,1)
   assert.equal(review.samples,121)
   assert.equal(review.min,path.worst)
   assert(Math.abs(review.at-.025)<1e-7)
   assert.equal(review.coverage,1)
   assert.equal(review.affected,1)
   assert.deepEqual(review.values,path.minima)
   const candidate=Float32Array.of(0,0,s*.5)
   const trial=evaluate(candidate)
   assert.equal(trial.paths.find(p=>p.motion==='forward').count,0)
   assert.deepEqual(trial,motionEnvelope({...surface,points:candidate},low,guidance))
 })
}
test('a gap inside a trajectory interval locks its vertex and probes the uncovered chord',()=>{
 const xyz=Float32Array.of(-20,-20,0,20,-20,0,20,.02,0,-20,.02,0,
   -20,.03,0,20,.03,0,20,20,0,-20,20,0)
 const surface={xyz,triangles:Uint32Array.of(0,1,2,0,2,3,4,5,6,4,6,7),
   points:Float32Array.of(0,0,-.1),upper:true}
 const guidance={...initialGuidance,angle:0}
 const before=motionEnvelope(surface,low,guidance)
 const review=simulateReview(surface,low,guidance,q=>Float64Array.of(Math.abs(q[1]-.025)))
   .find(p=>p.motion==='forward')
 assert.equal(before.paths.find(p=>p.motion==='forward').missing,1)
 assert.equal(reliefDemand(before,.34,new Float32Array())[0],-1)
 assert.equal(review.offAxis.samples,1)
 assert(Math.abs(review.offAxis.nearestAt-.025)<1e-7)
 assert(Math.abs(review.offAxis.scanPoint[1]-.025)<1e-7)
 assert(review.incompleteAtWorst)
 assert(review.values[0]<0)
})
test('interference between two absent rays remains visible but never authorizes relief',()=>{
 const surface={xyz:Float32Array.of(-.02,.015,0,.02,.015,0,0,.025,.45),
   triangles:Uint32Array.of(0,1,2),upper:true,points:Float32Array.of(0,0,.2)}
 const guidance={...initialGuidance,angle:0}
 const before=motionEnvelope(surface,low,guidance)
 const review=simulateReview(surface,low,guidance).find(p=>p.motion==='forward')
 assert(Math.abs(review.min+.25)<1e-6)
 assert.equal(review.min,before.paths.find(p=>p.motion==='forward').worst)
 assert.equal(review.coverage,0)
 assert.equal(review.offAxis.samples,review.samples)
 assert(review.incompleteAtWorst&&review.affected===1)
 assert.equal(reliefDemand(before,0,new Float32Array())[0],-1)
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
test('a clear antagonist may not regain intersections even when a projected gap improves',()=>{
 assert(antagonistPreserved(0,0))
 assert(antagonistPreserved(8,5))
 assert(!antagonistPreserved(0,1))
 assert(!antagonistPreserved(5,6))
 assert(!antagonistPreserved(1,undefined))
 assert(!antagonistPreserved(0,NaN))
})
test('local motion cannot hide new unclassified crossings, switch sides or lose evidence',()=>{
 const local=(a,b,u=0)=>[{side:'mesial',crossings:a,unclassifiedCrossings:u},
   {side:'distal',crossings:b,unclassifiedCrossings:0}]
 const before=local(5,1,1)
 assert(crossingsPreserved(before,local(4,1)))
 assert(!crossingsPreserved(before,local(4,1,2)))
 assert(!crossingsPreserved(before,local(2,2)))
 assert(!crossingsPreserved(before,local(1,null)))
 assert(!crossingsPreserved(before,[]))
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
 assert.equal(reliefDemand(profile,.34,new Float32Array([.28,NaN,0]))[0],-1)
 assert.throws(()=>reliefDemand(profile,.34,new Float32Array(2)),/不匹配/)
})
test('invalid guidance and experimental lift are rejected before creating a preview',()=>{
 const args={tooth:26,opposing:1,occlusal:.34}
 for(const guidance of [{...initialGuidance,lift:.1},{...initialGuidance,angle:NaN}])
   assert.throws(()=>adaptDynamic(null,null,[],{...args,guidance}),/参数|归零/)
 for(const passes of [0,2,4,1.5])
   assert.throws(()=>adaptDynamic(null,null,[],{...args,guidance:initialGuidance,passes}),/参数/)
})
