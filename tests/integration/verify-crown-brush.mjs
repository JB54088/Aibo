import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { call } from './worker-harness.mjs';

const open = async (format, bytes) => {
  await call('open_mesh', {format, bytes});
  return call('crown_editor_open', null);
};
const review = () => call('crown_review',{tooth:16,full:true,minimum:0.5,proximal:-0.04,occlusal:0.34,
  guidance:{angle:10,lift:0,reverse:false}});
const save = () => call('export_crown',{format:'stl'});
const brush = (hit, delta, smooth=false, radius=1) =>
  call('crown_sculpt',{hit,delta,radius,strength:1,smooth});

// Two sheets just 0.1 mm apart. A spatial sphere would grab both; a
// surface stroke must not. The second move would pierce without flipping.
const sheets = height => new TextEncoder().encode([
  'v 0 0 '+height, 'v 0.5 0 0', 'v 0 0.5 0', 'v -1 -1 0.1',
  'v 2 -1 0.1', 'v -1 2 0.1', 'f 1 2 3', 'f 4 5 6',
].join('\n')+'\n');
const initial = await open('obj',sheets(0));
const safe = await brush([0,0,0],[0,0,.03]);
assert(safe.canUndo);
assert.deepEqual(safe.positions.slice(9),initial.positions.slice(9));
assert(Math.abs(safe.positions[2]-.03)<1e-6);
assert(Math.abs(safe.positions[5]-.03*Math.exp(-.5))<1e-6);
assert.deepEqual((await call('crown_undo')).positions,initial.positions);
const before = await save();
await assert.rejects(brush([0,0,0],[0,0,.2],false,.4),/网格自交/);
assert.deepEqual(await save(),before);
await assert.rejects(call('crown_undo'),/撤销/);
await open('obj',sheets(.2));
assert.deepEqual((await review()).selfIntersection,[0,1]);
await assert.rejects(save(),/网格自交/);
console.log('PASS Gaussian displacement, independent surfaces, atomic rejection and self-intersection export guard');

for(const format of ['stl','obj','ply']) {
  const mesh = await open(format,readFileSync(new URL('../../fixtures/crown-16.'+format,import.meta.url)));
  const p = mesh.positions;
  let peak=0;
  for(let i=3;i<p.length;i+=3) if(p[i+2]>p[peak+2])peak=i;
  const hit = Array.from(p.slice(peak,peak+3));
  await call('crown_sculpt_begin');
  const moved = await brush(hit,[0,0,.012]);
  assert(moved.canUndo && moved.positions[peak+2]>p[peak+2]);
  const next = await brush(hit,[0,0,.012]);
  await call('crown_sculpt_end');
  assert.equal(next.undoSteps,1);
  assert.deepEqual((await call('crown_undo')).positions,p);
  const smooth = await brush(hit,[0,0,0],true);
  assert(smooth.canUndo && smooth.positions.some((n,i)=>n!==p[i]));
  assert.deepEqual((await call('crown_reset')).positions,p);
  assert((await save()).length>0);
  console.log('PASS imported 16',format,mesh.triangleCount,'triangles, drag, undo, Taubin and reset');
}
