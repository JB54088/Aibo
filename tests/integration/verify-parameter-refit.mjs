// Exercise the same production Worker, WASM and indexed crown that the browser uses.
import assert from 'node:assert/strict';
import {call} from './worker-harness.mjs';
import {defaults} from '../../frontend/src/features/cases/prescription.ts';
import {outerMovement} from '../../frontend/src/features/inspection/refitComparison.ts';

const tooth=26,axis=[0,0,-1];const [upper,lower]=await call('demo_arch',{tooth})
await call('open_mesh',{bytes:upper,format:'ply'}); await call('append_mesh',{bytes:lower,format:'ply'});
const {teeth}=JSON.parse(await call('analyze_dentition',{tooth}))
await call('extract_component',{component:teeth.find(t=>t.fdi===tooth).component})
const seed=await call('extreme_vertex',{axis})
const {points}=await call('detect_margin',{seed,axis})
const args={tooth,marginPoints:Array.from(points),gridStep:.08}
const exportStl = revision => call('export_crown',{format:'stl',revision});
const getMask = () => call('crown_mask',{op:'get'});
const review = plan => call('crown_review',{tooth,opposing:1,full:true,minimum:+plan.minimum,
  proximal:+plan.proximal,occlusal:+plan.occlusal,guidance:{angle:10,lift:0,reverse:false}});
const design = async (plan,preserveEdits=false) => {
  const d=await call('design_crown',{...args,plan,preserveEdits});
  args.marginPoints=Array.from(d.marginPoints);
  console.log(plan.occlusal,d.contactReport,d.manufacturingReport);
  assert(d.crownClosed);
  assert.deepEqual(d.crown.positions.subarray(0,d.innerVertexCount*3),d.inner.positions);
  return d;
};
const check = async plan=>{
  const r=await review(plan);
  console.log('Face samples', r.mesial?.minimum,r.distal?.minimum,r.antagonist,'wall failures',r.wall.failed);
  assert(r.closed && r.wall.zoned && !r.wall.failed && !r.selfIntersection);
  assert(r.shadow?.sides===2 && r.shadow.minimum>=-.0005);
  assert.equal(r.shadowValues.length,r.vertices);
  assert(r.shadow.point.length===3&&r.shadow.point.every(Number.isFinite));
  assert(r.opposingValues.length===r.vertices);
  assert(Math.abs(r.antagonist-Number(plan.occlusal))<.0005);
  assert(Math.abs(r.mesial.minimum-Number(plan.proximal))<.0005);
  assert(Math.abs(r.distal.minimum-Number(plan.proximal))<.0005);
  return r;
};
const first=await design(defaults);
await check(defaults);
const tip=first.features.find(f=>f.name==='mesiobuccal').vertex;
const guard=first.features.find(f=>f.name==='distobuccal').vertex;
const hit=Array.from(first.crown.positions.slice(3*tip,3*tip+3));
const mask=new Float32Array(first.crownVertexCount);
mask[guard]=.75;
await call('crown_mask',{op:'set',weights:mask});
const brush=await call('sculpt_crown',{hit,mode:1,delta:[0,0,-.012],radius:1.35,strength:.3});
assert(brush.canUndo);
const edited=await call('edit_feature',{index:first.features.findIndex(f=>f.name==='mesiolingual'),radius:1.3,amount:.025});
assert(edited.canUndo && edited.closed);
const original=await exportStl();
const plan={...defaults,occlusal:'0.48'};
const moved=args.marginPoints.slice();
moved[0]+=.1;
await assert.rejects(call('design_crown',{...args,marginPoints:moved,plan,preserveEdits:true}),/边缘线/);
await assert.rejects(call('design_crown',{...args,gridStep:1,plan,preserveEdits:true}),/网格步长/);
assert.deepEqual(await exportStl(),original);
assert.deepEqual(await getMask(),mask);
const updated=await design(plan,true);
assert(updated.transferredSculpt);
assert.deepEqual(await getMask(),mask);
assert.deepEqual(updated.inner.positions,first.inner.positions);
const comparison=outerMovement({...first.crown,positions:edited.positions},
  first.innerVertexCount,updated.crown,updated.innerVertexCount);
assert(comparison?.count>0);
console.log('Movement',comparison.count,comparison.max);
const report=await review(plan);
assert(report.closed && !report.selfIntersection && !report.wall.failed);
const saved=await exportStl(report.revision);
assert.notDeepEqual(saved,original);
const undo=await call('undo_sculpt');
assert(!undo.canUndo);
await assert.rejects(exportStl(report.revision),/重新复核/);
let shifted=0;
for(let i=3*updated.innerVertexCount;i<undo.crownPositions.length;i++){
  const delta=edited.positions[i]-first.crown.positions[i];
  if(Math.abs(delta)>1e-5)shifted++;
  assert(Math.abs(updated.crown.positions[i]-undo.crownPositions[i]-delta)<5e-6,'lost or doubled edit');
}
assert(shifted>0);
await check(plan);
assert.deepEqual(await getMask(),mask);
const loaded=await call('crown_editor_open',{format:'stl',bytes:saved});
assert(loaded.closed && loaded.triangleCount===updated.crownTriangleCount);
const key=(x,y,z)=>[x,y,z].join(',');
const vertices=new Set();
for(let i=0;i<loaded.positions.length;i+=3)vertices.add(key(...loaded.positions.subarray(i,i+3)));
for(let i=0;i<updated.crown.positions.length;i+=3)
  assert(vertices.has(key(...updated.crown.positions.subarray(i,i+3))));
console.log('PASS paired 26 gap fit, mixed edits, rollback, mask, undo, STL round trip');
