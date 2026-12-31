import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import init,{open_mesh,make_crown_editor} from '../generated/wasm/aier_core.js';
import {liveOverlay} from '../src/features/inspection/liveContacts.ts';
import {contactOverlay,reviewCrown,reviewTicket} from '../src/features/inspection/crownReview.ts';
import {occlusionMap} from '../src/features/inspection/occlusion.ts';

const request={side:'mesial',tooth:16,target:-0.04,nearOnly:false};
const input=(...values)=>({values:Float32Array.from(values),sampled:values.length});
const points=new Float32Array(12);

test('WASM incremental map agrees with full Z-ray detection through a brush stroke and undo',async()=>{
  await init({module_or_path:readFileSync(new URL('../generated/wasm/aier_core_bg.wasm',import.meta.url))});
  const obj=vertices=>open_mesh(new TextEncoder().encode(
    vertices.map(v=>'v '+v.join(' ')).join('\n')+'\nf 1 2 3\n'),'obj');
  const scan=obj([[-2,-2,0],[2,-2,0],[0,2,0]]);
  const mesh=obj([[0,0,.03],[.5,0,.05],[0,3,.04]]);
  const editor=make_crown_editor(mesh);
  const map=scan.live_opposition(true);
  const verify=n=>{
    const values=map.edited(editor);
    assert.equal(map.sampled,n);
    const exact=editor.occlusion_map(scan,0,0,-1,.34);
    try {assert.deepEqual(values,exact.values());} finally {exact.free();}
    assert(Number.isNaN(values[2]));
    return values[0];
  };
  try {
    const full=map.measure_edited(editor,.34);
    try {assert.deepEqual(map.edited(editor),full.values())} finally {full.free()}
    const initial=verify(0);
    assert(initial>0);
    editor.sculpt(0,0,.03,0,0,-.05,.35,1,false).free();
    assert(verify(1)<0);
    assert(verify(0)<0);
    editor.undo().free();
    assert.equal(verify(1),initial);
  } finally {map.free();editor.free();mesh.free();scan.free();}
});

test('A distance update changes only the affected colour and never mutates the old overlay',()=>{
  const first=liveOverlay(request,points,input(NaN,-.04,.2,-.08));
  const snapshot=first.colors.slice();
  const next=liveOverlay(request,points.slice(),input(NaN,-.09,.2,-.08),first);
  assert.deepEqual(first.colors,snapshot);
  assert.deepEqual(next.colors.slice(0,3),snapshot.slice(0,3));
  assert.notDeepEqual(next.colors.slice(3,6),snapshot.slice(3,6));
  assert.deepEqual(next.colors.slice(6),snapshot.slice(6));
  assert.deepEqual(next.colors,contactOverlay(next,request.target));
  assert.equal(next.valid,3);
  assert.equal(next.min,Math.fround(-.09));
  const other=liveOverlay({...request,side:'distal',target:.2},points,next,first);
  assert.deepEqual(other.colors,contactOverlay(next,.2));
  assert.notDeepEqual(other.colors,next.colors);
});

test('Occlusal preview matches full colours after changing automatic scale, cutoff and missing coverage',()=>{
  const check={...request,side:'occlusion',opposing:1,target:.34};
  let prev;
  for(const [req,samples] of [
    [check,input(NaN,.22,.38,.42)],
    [check,input(NaN,.32,.38,.42)],
    [check,input(NaN,.38,.7,1)],
    [check,input(NaN,.38,-.2,1)],
    [{...check,target:.5,nearOnly:true},input(NaN,.38,-.2,1)],
    [check,input(NaN,NaN,99,Infinity)],
  ]) {
    const map=liveOverlay(req,points,samples,prev);
    const full=occlusionMap(samples.values,req.target,req.nearOnly);
    for(const key of Object.keys(full))assert.deepEqual(map[key],full[key]);
    prev=map;
  }
  assert.equal(prev.min,null);
  assert.equal(prev.valid,0);
  assert.equal(liveOverlay(check,points,input(1,2),prev),undefined);
  assert.equal(liveOverlay(undefined,points,prev),undefined);
  assert.equal(liveOverlay(request,points,input(NaN,NaN,NaN,NaN)).min,null);
});

test('An otherwise closed crown with a crossing cannot be certified for export',()=>{
  const editor={
    outer_offset:0,
    result:()=>({positions:()=>points,indices:()=>new Uint32Array(12),closed:true,free(){}}),
    self_intersection:()=>Uint32Array.of(0,3),
    thickness_map:()=>({values:()=>new Float32Array(4).fill(.8),below_ratio:0,free(){}}),
    required_walls:()=>new Float32Array(4).fill(.5),
  };
  const req={tooth:16,proximal:-.04,occlusal:.34,minimum:.5,full:true};
  const report=reviewCrown(editor,null,[],1,req);
  assert.deepEqual(report.selfIntersection,[0,3]);
  assert(report.issues.some(issue=>issue.includes('网格自交')));
  assert.equal(reviewTicket(report).status,'禁止导出');
  editor.self_intersection=()=>new Uint32Array();
  assert.equal(reviewTicket(reviewCrown(editor,null,[],2,req)).status,'待复核草稿');
});
