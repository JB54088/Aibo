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
  const seam = new Set();
  const triangles = design.crown.indices;
  for(let i=0;i<triangles.length;i+=3) {
    const face = triangles.subarray(i,i+3);
    if(face.some(v=>v<offset)) for(const v of face) if(v>=offset) seam.add(v);
  }
  assert(seam.size>0,'expected a stitched cervical rim');
  async function checkArap(edited) {
    const axis=design.placement.occlusal;
    assert(Math.abs(Math.hypot(...axis)-1)<1e-6 && axis[2]*sign>0);
    const method=edited ? 'shell_brush' : 'sculpt_crown';
    const before=edited?.positions ?? original;
    const beforeStl=edited ? await call('export_crown',{format:'stl'}) : initial;
    const center=Array.from(before.slice(k,k+3));
    const corner=design.crown.indices.indexOf(selected.vertex);
    assert(corner>=0);
    const pick=[Math.floor(corner/3),0,0,0];
    pick[1+corner%3]=1;
    // A nonzero axial command with zero brush delta cannot pass via a
    // fallback to the legacy displacement brush. Release must keep the pose.
    await call('sculpt_begin_stroke');
    let positions;
    try {
      for (const final of [false,true]) {
        const result=await call(method,{mode:0,hit:center,pick,delta:[0,0,0],
          strength:1,radius:args.radius,
          arap:{kind:'occlusal',axis,core:.36,amount:final ? 0 : .012,final}});
        assert(result.canUndo && (edited ? result.closed : result.crownClosed));
        if(edited) assert.equal(result.undoSteps,edited.undoSteps+1);
        positions=edited ? result.positions : result.crownPositions;
        checkStroke(positions,before);
        for(let j=0;j<3;j++)
          assert(Math.abs(positions[k+j]-center[j]-.012*axis[j])<5e-6,'axial cusp target');
        for(const v of seam) assert.deepEqual(positions.subarray(3*v,3*v+3),
          before.subarray(3*v,3*v+3),'fixed cervical seam');
      }
    } finally { await call('sculpt_end_stroke'); }
    let neighbors=0;
    for(let i=offset*3;i<before.length;i+=3) {
      if(positions[i]===before[i] && positions[i+1]===before[i+1] && positions[i+2]===before[i+2]) continue;
      const d=Math.hypot(before[i]-center[0],before[i+1]-center[1],before[i+2]-center[2]);
      assert(d<=args.radius+1e-5,'ARAP moved a vertex outside the brush');
      if(d>args.radius*.36) neighbors++;
    }
    assert(neighbors>0,'transition region must move');
    const review=await call('crown_review',full);
    assert(review.closed && review.wall.failed===0 && !review.selfIntersection);
    assert.notDeepEqual(await call('export_crown',{format:'stl'}),beforeStl);
    const undo=await call(edited ? 'crown_undo' : 'undo_sculpt');
    assert.deepEqual(edited ? undo.positions : undo.crownPositions,before);
    assert.deepEqual(await call('export_crown',{format:'stl'}),beforeStl);
    console.log('PASS ARAP',tooth,method,'axial cusp, fixed lining, transition',neighbors,'and one undo');
  }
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
  await checkArap();
  const edited=await call('edit_feature',{index:design.features.indexOf(selected),radius:2,amount:.05});
  await checkArap(edited);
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
