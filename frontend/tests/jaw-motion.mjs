import assert from 'node:assert/strict';
import {initialGuidance,steps,excursions,jawPose,relativePose,indexOpposition,mergeMinimum,reviewSteps} from '../src/features/inspection/jawMotion.ts';
import {occlusionMap} from '../src/features/inspection/occlusion.ts';
import {simulateReview,motionOverlay,reviewTicket} from '../src/features/inspection/crownReview.ts';

const lowerBounds=[-36,-40,-13,36,19,0];
const close=(a,b,tol=1e-6)=>assert(Math.abs(a-b)<tol,`${a} vs ${b}`);
const apply=(m,p)=>[0,4,8].map(i=>m[i]*p[0]+m[i+1]*p[1]+m[i+2]*p[2]+m[i+3]);
for(const reverse of [false,true]) {
  const pos=reverse ? -1:1;
  for(const motion of Object.keys(excursions)) {
    const query={motion,lowerBounds,guidance:{...initialGuidance,reverse}};
    const incisor=[0,reverse?19:-40,0];
    const sample=[-24,-5,3];
    for(let i=0;i<=steps;i++){
      const m=jawPose(query,i);
      const reference=apply(m,incisor), moved=apply(m,sample);
      const inverse=apply(relativePose(m,true),moved);
      inverse.forEach((v,j)=>close(v,sample[j]));
      assert.deepEqual(relativePose(m,false),m);
      const supplied=i/steps*excursions[motion].mm;
      if(motion==='open') close(-reference[2],supplied);
      else if(motion==='forward') close(incisor[1]-reference[1],pos*supplied);
      else close(reference[0],(motion==='left'?pos:-pos)*supplied);
      if(!i) moved.forEach((v,j)=>close(v,sample[j]));
      const separation=(a,b)=>Math.hypot(...a.map((v,j)=>v-b[j]));
      close(separation(moved,reference),separation(sample,incisor));
    }
  }
}
console.log('PASS 4 excursions, both orientations, rigid motion, inverse transforms and exact incisal travel');

// Two superposed sloping sheets with an unrelated X origin catch indexing,
// occlusal envelope, barycentric interpolation, and missing-coverage errors.
const xyz=Float32Array.of(10,1,1,12,1,2,10,3,3, 10,1,-1,12,1,0,10,3,1);
const triangles=Uint32Array.of(0,1,2,5,4,3);
const zero=jawPose({motion:'open',guidance:initialGuidance,lowerBounds},0);
const lift=jawPose({motion:'open',guidance:{...initialGuidance,lift:0.5},lowerBounds},0);
for(const upper of [true,false]){
  const points=Float32Array.of(10.5,1.5,upper?2:-0.5,10,1,upper?1:-1,10.5,1.5,upper?1.5:0,18,4,0);
  const original=points.slice();
  const measure=indexOpposition({points,triangles,xyz,upper});
  const base=measure(zero,0);
  const raised=measure(lift,1);
  [0.25,0,-0.25].forEach((value,i)=>{
    close(base.values[i],value);
    close(raised.values[i],value-0.5);
  });
  assert(Number.isNaN(base.values[3]));
  close(base.minimum,-0.25);
  assert.deepEqual(original,points);
  const envelope=base.values.slice();
  mergeMinimum(envelope,raised.values);
  assert.deepEqual(envelope,raised.values);
  const map=occlusionMap(base.values,0.2,false,2.2);
  assert.equal(map.near,2);
  assert.equal(map.valid,3);
  assert.equal(map.limit,2.2);
}
console.log('PASS signed gap, overlap, no hit, full path minimum, fixed colour range and immutable inputs');

// Missing directional measurements remain missing even with a valid BVH
// distance. Check both patient frames, including a non-zero mandibular pose.
for(const upper of [true,false]){
  const points=Float32Array.of(60,40,2);
  const guidance={...initialGuidance,lift:0.2};
  const schedule=Object.keys(excursions).flatMap(motion=>reviewSteps(motion).map(i=>({motion,i})));
  assert.equal(schedule.length,432);
  let calls=0;
  const paths=simulateReview({points,triangles,xyz,upper},lowerBounds,guidance,q=>{
    const {motion,i}=schedule[calls];
    const pose=jawPose({motion,lowerBounds,guidance},i);
    assert.deepEqual([...q],apply(relativePose(pose,upper),points));
    calls++;
    return Float64Array.of(calls%2===0?0.12:NaN);
  });
  assert.equal(calls,schedule.length);
  for(const path of paths){
    assert.equal(path.coverage,0);
    assert.equal(path.min,null);
    assert.equal(path.offAxis.nearest,0.12);
    assert.equal(path.offAxis.samples,reviewSteps(path.motion).length);
    assert.equal(path.samples,path.offAxis.samples);
    assert(path.offAxis.measured<path.offAxis.samples);
    assert.equal(path.offAxis.missing,1);
  }
}
console.log('PASS off-axis probes use opposing coordinates and preserve missing projection warnings');

// Both probes leave this small mesh. Only the observed interference may be
// coloured, including when the intaglio occupies an initial index range.
{
  const points=Float32Array.of(10.5,1.5,5,10.5,1.5,1.5);
  const paths=simulateReview({points,triangles,xyz,upper:true},lowerBounds,initialGuidance,undefined,3);
  const forward=paths.find(p=>p.motion==='forward');
  assert.equal(forward.affected,1);
  assert.equal(forward.worstVertex,4);
  assert.deepEqual(forward.point,[10.5,1.5,1.5]);
  assert(forward.incompleteAtWorst);
  assert.equal(forward.values.length,5);
  assert(forward.values.slice(0,4).every(Number.isNaN));
  assert(forward.values[4]<0);
  const {colors}=motionOverlay(forward.values);
  assert(colors[13]<.1&&colors[10]>.9);
  assert(!JSON.stringify(reviewTicket({paths})).includes('"values"'));
}
console.log('PASS partial motion coverage, cumulative interference colours and compact report');
