import assert from 'node:assert/strict';

// Exercise production Worker/WASM before using the per-feature editor.
// All strokes in this check are undone, preserving the original design.
export async function checkGeneratedBrush(call, design, tooth, initial) {
  const offset = design.innerVertexCount;
  const count = design.crownVertexCount-offset;
  const sign = tooth<30 ? -1 : 1;
  const opposing = sign<0 ? 1 : 0;
  const original = design.crown.positions;
  const selected = design.features.find(f=>f.name==='mesiobuccal');
  assert(selected);
  const k = selected.vertex*3;
  const hit = Array.from(original.slice(k,k+3));
  const args = {hit,delta:[0,0,.012*sign],radius:1.35,strength:.3};
  const checkStroke = (p,before) => {
    assert(p.some((v,i)=>v!==before[i]),'brush must move vertices');
    assert.deepEqual(p.subarray(0,offset*3),original.subarray(0,offset*3),'protect lining');
    for(const f of design.features) if(f!==selected) {
      const i=f.vertex*3;
      assert.deepEqual(p.subarray(i,i+3),original.subarray(i,i+3),'protect '+f.name);
    }
  };
  const full = {tooth,opposing,full:true,minimum:.5,proximal:-.04,occlusal:.34,
    guidance:{angle:10,lift:0,reverse:false}};
  // A protected hit must not create an undo step or invalidate the current mesh.
  await assert.rejects(call('sculpt_crown',{...args,hit:original.slice(0,3),mode:1,radius:.35}),
    /受保护/);
  assert.deepEqual(await call('export_crown',{format:'stl'}),initial);
  for (const side of ['mesial','occlusion']) {
    const live = {tooth,side,opposing,target:side==='occlusion' ? .34 : -.04,nearOnly:false};
    if(side==='occlusion') await call('crown_occlusion_map',{tooth,opposing,threshold:.34});
    await call('sculpt_begin_stroke');
    let prior=original, current;
    const sampled=[];
    for (const mode of [1,2,3,4,0]) {
      current = await call('sculpt_crown',{...args,mode,live});
      checkStroke(current.crownPositions,prior);
      assert(current.canUndo);
      assert(current.live?.values.length===design.crownVertexCount);
      assert(current.live.values.subarray(0,offset).every(Number.isNaN));
      const n = current.live.sampled;
      if (mode===1 && side==='mesial') assert.equal(n,count);
      else assert(n>0 && n<count,'expected incremental measurement');
      sampled.push(n);
      prior=current.crownPositions;
    }
    await call('sculpt_end_stroke');
    const exact = side==='occlusion'
      ? (await call('crown_occlusion_map',{tooth,opposing,threshold:.34})).values
      : (await call('crown_review',{...full,full:false})).mesial.values;
    assert.deepEqual(current.live.values.slice(offset),exact.slice(offset),'preview differs from full measurement');
    assert.deepEqual((await call('undo_sculpt')).crownPositions,original);
    assert.deepEqual(await call('export_crown',{format:'stl'}),initial);
    console.log('PASS generated',tooth,side,'incremental samples',sampled,'and exact post-stroke values');
  }
  const edited=await call('edit_feature',{index:design.features.indexOf(selected),radius:2,amount:.05});
  const shell=await call('shell_brush',{...args,hit:Array.from(edited.positions.slice(k,k+3)),mode:1,
    live:{tooth,side:'distal',target:-.04,nearOnly:false}});
  checkStroke(shell.positions,edited.positions);
  const after = await call('crown_review',full);
  assert(after.closed && after.wall.failed===0 && !after.selfIntersection);
  assert.deepEqual(shell.live.values,after.distal.values);
  assert.deepEqual((await call('crown_undo')).positions,edited.positions);
  assert.deepEqual((await call('crown_undo')).positions,original);
  console.log('PASS edited shell, distal preview, wall and intersection checks, two undos');
}
