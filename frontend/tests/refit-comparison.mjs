import assert from 'node:assert/strict';
import test from 'node:test';
import {fitOverlay,outerMovement,targetRows} from '../src/features/inspection/refitComparison.ts';
import {reviewCrown,reviewTicket,shadowOverlay} from '../src/features/inspection/crownReview.ts';

const triangle = [0,0,0,1,0,0,0,1,0];
const before = {indices:Uint32Array.of(0,1,2,1,2,3),positions:Float32Array.of(3,4,5,...triangle)};
const after = {indices:Uint32Array.of(0,2,3,1,2,4,2,3,4),positions:Float32Array.of(5,2,0,3,4,5,...triangle)};
const draft={proximal:'-0.04',occlusal:'0.34'};
const tracer={local_flanks:()=> '[]'};

test('Seam collision stays visible on a closed shell and its worst sample survives ticket export',()=>{
  const editor={
    outer_offset:1,
    result:()=>({positions:()=>before.positions,indices:()=>before.indices,closed:true,free(){}}),
    contact_samples:()=>new Float32Array(),
    current_shadow:()=>Float64Array.of(-.21,NaN,1,1,0,0,0,-.2,-.2,-.1,.1),
    self_intersection:()=>new Uint32Array(),
    thickness_map:()=>({values:()=>Float32Array.of(0,.8,.8,.8),below_ratio:0,free(){}}),
    required_walls:()=>new Float32Array(3).fill(.5),
    matches_template:()=>true,
  };
  const r=reviewCrown(editor,tracer,[],1,{tooth:26,proximal:-.04,occlusal:.34,minimum:.5,full:true});
  assert.equal(r.shadow.sides,1);
  assert.equal(r.shadow.rim,-.2);
  assert(r.issues.includes('邻牙倒凹覆盖不完整'));
  assert(r.issues.some(s=>s.includes('固定颈缘')));
  const {colors}=shadowOverlay(r.shadowValues,before.positions,r.shadow.point);
  assert(Number.isNaN(r.shadowValues[0]));
  assert(colors[5]>colors[3]&&colors[6]>colors[8]&&colors[10]>colors[9]);
  const ticket=reviewTicket(r);
  assert.deepEqual(ticket.shadow.point,[0,0,0]);
  assert(!('shadowValues' in ticket));
  assert.equal(ticket.status,'待复核草稿');
});

test('Refit map matches only ordered outer faces, skips lining and handles changed offsets',()=>{
  const changed={...after,positions:after.positions.slice()};
  changed.positions[6]=.125;
  const movement=outerMovement(before,1,changed,2);
  assert.deepEqual(Array.from(movement.values),[NaN,NaN,.125,0,0]);
  assert.equal(movement.count,1);
  assert.equal(movement.max,.125);
  const map=fitOverlay('movement',undefined,draft,movement);
  assert(map.colors[6]>map.colors[9]);
  assert.equal(outerMovement(before,1,{...after,indices:Uint32Array.of(2,4,3)},2),null);
  assert.equal(outerMovement(before,1,after,1),null);
  changed.positions[7]=Infinity;
  assert.equal(outerMovement(before,1,changed,2),null);
  const flat=outerMovement(before,1,after,2);
  assert(fitOverlay('movement',undefined,draft,flat).colors.every(Number.isFinite));
});

test('Draft targets update signed distance colours without changing the review or exporting heat maps',()=>{
  const editor={
    outer_offset:1,
    result:()=>({positions:()=>before.positions,indices:()=>before.indices,closed:true,free(){}}),
    contact_samples:(_,slot)=>slot===2?Float32Array.of(.34,.34,.44,1):new Float32Array(),
  };
  const req={tooth:26,proximal:-.04,occlusal:.34,minimum:.5,full:false,opposing:1};
  const review=reviewCrown(editor,tracer,[{},{}],3,req);
  const rows=targetRows(review,draft);
  assert.equal(rows[0].delta,null);
  assert(Math.abs(rows[2].delta)<1e-6);
  const other={...draft,occlusal:'0.50'};
  assert(targetRows(review,other)[2].delta<-.15);
  assert.notDeepEqual(fitOverlay('antagonist',review,draft).colors,fitOverlay('antagonist',review,other).colors);
  assert.equal(review.target.occlusal,.34);
  assert(!('opposingValues' in reviewTicket(review)));
  assert.equal(fitOverlay('distal',review,draft),null);
  assert.equal(reviewCrown(editor,tracer,[{}],4,req).antagonist,null);
});

test('open arch surfaces keep unsupported sides unmeasured and mark supported values as estimates',()=>{
  const flanks=[{side:'mesial',faces:20,confidence:'supported'},{side:'distal',faces:13,confidence:'limited'}];
  const editor={outer_offset:1,result:()=>({
    positions:()=>before.positions,indices:()=>before.indices,closed:true,free(){}}),
    contact_samples:(_,slot)=>slot===0?Float32Array.of(-.04,-.04,.1,NaN):new Float32Array()};
  const r=reviewCrown(editor,{local_flanks:()=>JSON.stringify(flanks)},[],3,
    {tooth:47,proximal:-.04,occlusal:.34,minimum:.5,full:false});
  assert.deepEqual(r.flanks,flanks);
  assert.equal(r.distal,null);
  assert(r.issues.some(t=>t.includes('局部分割估计')));
  assert.deepEqual(reviewTicket(r).flanks,flanks);
  assert.equal(r.mesial.area,0);
  assert(Number.isNaN(r.mesial.values[3]));
});
