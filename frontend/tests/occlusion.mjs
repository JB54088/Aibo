import assert from 'node:assert/strict';
import { occlusionMap } from '../src/features/inspection/occlusion.ts';

const color = (map, i) => map.colors.slice(3*i, 3*i+3);
const missing = occlusionMap(Float32Array.of(NaN,99,Infinity),0.34,false);
assert.equal(missing.valid,0);
assert.equal(missing.min,null);
const ivory = color(missing,0);
const remote = Float32Array.of(0.61,0.84,1.42,3.8,99,NaN);
const original = remote.slice();
const gaps = occlusionMap(remote,0.34,false);
const fixed = occlusionMap(remote,0.34,true);
assert.equal(gaps.valid,4);
assert.equal(gaps.near,0);
assert.equal(fixed.near,0);
assert(gaps.limit>1.42);
assert.notDeepEqual(color(gaps,0),ivory);
assert.notDeepEqual(color(gaps,0),color(gaps,1));
for (const index of [0,1,2]) assert(color(gaps,index)[1] > color(gaps,index)[2]);
assert.deepEqual(color(fixed,0),ivory);
assert.deepEqual(remote,original);
for (const index of [3,4,5]) assert.deepEqual(color(gaps,index),ivory);
const contacts = Float32Array.of(-1,-0.01,0,0.21,0.34,0.341,NaN,99);
for(const only of [false,true]) {
  const view = occlusionMap(contacts,0.34,only);
  assert.equal(view.valid,6);
  assert.equal(view.min,-1);
  assert.equal(view.near,5);
  assert(color(view,0)[2]>color(view,0)[0]);
  assert(color(view,2)[0]>color(view,2)[1]);
  assert.notDeepEqual(color(view,4),ivory);
  assert.equal(color(view,5)[0]===ivory[0],only);
  assert([...view.colors].every(v=>Number.isFinite(v) && v>=0 && v<=1));
}
console.log('PASS static gaps above 0.4 mm, near-only, threshold equality, penetration, missing rays and unchanged data');
