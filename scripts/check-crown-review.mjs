import assert from 'node:assert/strict';

export async function checkCrownReview(call, design, tooth, initial) {
  const request = {tooth, opposing:tooth<30?1:0, full:true, minimum:0.5, proximal:-0.04, occlusal:0.34,
    guidance:{angle:10,lift:0,reverse:false}};
  const review = (options={})=>call('crown_review',{...request,...options});
  const save = revision => call('export_crown',{format:'stl',revision});
  const before=await review();
  console.log('Initial review',before.issues,before.wall,before.mesial?.minimum,before.distal?.minimum,
    before.antagonist,before.paths?.map(p=>p.min));
  assert(before.complete && before.closed && before.wall.zoned);
  assert(before.staticGap.valid>0 && before.paths.length===4);
  assert(Math.abs(before.mesial.minimum+0.04)<0.0005 && Math.abs(before.distal.minimum+0.04)<0.0005);
  assert.equal(before.mesial.values.length,design.crownVertexCount);
  assert.equal(before.wall.failed,0);
  assert.deepEqual(await save(before.revision),initial);
  const feature=design.features.findIndex(f=>f.name==='mesiobuccal');
  assert(feature>=0);
  const edit=await call('edit_feature',{index:feature,radius:2,amount:0.1});
  assert(edit.closed && edit.canUndo);
  const moved=i=>edit.positions.slice(i*3,i*3+3).some((v,j)=>v!==design.crown.positions[i*3+j]);
  assert(moved(design.features[feature].vertex));
  assert(design.features.every((f,k)=>k===feature||!moved(f.vertex)));
  assert.deepEqual(edit.positions.slice(0,design.innerVertexCount*3),
    design.crown.positions.slice(0,design.innerVertexCount*3));
  await assert.rejects(save(before.revision),/重新复核/);
  const quick=await review({full:false});
  assert(!quick.complete && !quick.paths && quick.revision>before.revision);
  const edited=await save(quick.revision);
  assert.notDeepEqual(edited,initial);
  await assert.rejects(call('edit_feature',{index:999,radius:2,amount:0.1}));
  assert.deepEqual(await save(quick.revision),edited);
  const adjusted=await call('adapt_current',{proximal:0.02,occlusal:0.34});
  assert(adjusted.canUndo && adjusted.closed);
  const after=await review({full:false,proximal:0.02});
  console.log('Contact adjustment',after.mesial.minimum,after.distal.minimum);
  for(const name of ['mesial','distal'])
    assert(Math.abs(after[name].minimum-0.02)<Math.abs(quick[name].minimum-0.02));
  assert.deepEqual(adjusted.positions.slice(0,design.innerVertexCount*3),
    design.crown.positions.slice(0,design.innerVertexCount*3));
  await call('crown_undo');
  assert.deepEqual(await save(),edited);
  await call('crown_undo');
  assert.deepEqual(await save(),initial);
  console.log('PASS review, anatomy, contact adjustment, stale export and exact undo');
}

export async function checkWallImport(call,initial,tooth) {
  const read=async bytes=>{
    await call('crown_editor_open',{format:'stl',bytes});
    return call('crown_review',{tooth,full:true,minimum:0.5,proximal:-0.04,occlusal:0.34,
      guidance:{angle:10,lift:0,reverse:false}});
  };
  const restored=await read(initial);
  assert(restored.wall.zoned && restored.wall.failed===0);
  assert(Math.abs(restored.wall.min-0.2)<0.00001);
  assert(!restored.mesial&&!restored.distal&&!restored.paths && restored.issues.length);
  const unmarked=initial.slice();
  unmarked.fill(0,0,80);
  const fallback=await read(unmarked);
  assert(!fallback.wall.zoned && fallback.wall.min>0.1);
  if (tooth===16) {
    // At vertex 8138 the unlabelled normal ray grazes two adjacent inner
    // faces. It must not be certified as a measured wall, even though a
    // farther outer surface exists along the same ray.
    const map=await call('crown_thickness_map',{threshold:0.5});
    assert(map.values[8138]<0 && fallback.wall.valid<fallback.wall.total);
    assert(fallback.issues.includes('存在无法测厚区域'));
  }
  const changed=initial.slice();
  changed[8]^=1;
  assert(!(await read(changed)).wall.zoned);
  console.log('PASS STL wall roundtrip and legacy / invalid header fallback',restored.wall,fallback.wall);
}
