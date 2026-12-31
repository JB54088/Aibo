// Run from the repository root with node --test frontend/tests/surface-picker.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as T from 'three';
import init, { open_mesh } from '../generated/wasm/aier_core.js';
import { cachedSurface, getSurface, prepareSurface } from '../src/features/margin-editor/marginSection.ts';
import { SurfacePicker } from '../src/viewer/SurfacePicker.ts';

const picker = new SurfacePicker();
// Simulate a busy browser with only one chunk available per idle callback.
const slices = new Map();
let sequence = 0;
globalThis.requestIdleCallback = fn => { slices.set(++sequence, fn); return sequence; };
globalThis.cancelIdleCallback = id => slices.delete(id);
function step() {
  const [id, fn] = slices.entries().next().value;
  slices.delete(id);
  fn({timeRemaining: () => 0});
}
const deferred = new T.SphereGeometry(3, 96, 64);
let ready = 0;
const stop = prepareSurface(deferred, () => ready++);
step();
assert.equal(cachedSurface(deferred), undefined, 'partial index must remain private');
stop();
assert.equal(slices.size, 0);
deferred.attributes.position.needsUpdate = true;
prepareSurface(deferred, () => ready++);
step();
assert(!cachedSurface(deferred));
const completed = getSurface(deferred);
assert(completed.ready && cachedSurface(deferred) === completed);
step();
assert.equal(ready, 1);
assert.equal(slices.size, 0);
deferred.setIndex(deferred.index.clone());
prepareSurface(deferred, () => ready++);
for (let i=0; i<10 && slices.size; i++) step();
assert.equal(ready, 2);
assert(cachedSurface(deferred) && cachedSurface(deferred) !== completed);
delete globalThis.requestIdleCallback;
delete globalThis.cancelIdleCallback;

const ray = new T.Raycaster(new T.Vector3(0,0,10), new T.Vector3(0,0,-1));
function compare(mesh) {
  const hit = picker.pick(mesh, ray);
  const native = ray.intersectObject(mesh, false).find(h => Array.isArray(mesh.material)
    ? mesh.material[h.face.materialIndex].visible : mesh.material.visible);
  if (!native) {
    assert.equal(hit, null);
    return;
  }
  assert.equal(hit.object, mesh);
  assert.deepEqual(hit.face, native.face);
  assert.equal(hit.faceIndex, native.faceIndex);
  assert(Math.abs(hit.distance - native.distance) < 1e-8);
  for (const attr of ['point', 'normal', 'barycoord', 'uv', 'uv1']) {
    if (native[attr]) assert(hit[attr].distanceTo(native[attr]) < 1e-8, attr);
  }
  return hit;
}

// Near and far sheets in separate scanner groups. The far group is indexed first.
const sheets = new T.BufferGeometry();
sheets.setAttribute('position', new T.Float32BufferAttribute([
  -1,-1,0, 1,-1,0, 0,1,0, -1,-1,3, 1,-1,3, 0,1,3,
],3));
sheets.setIndex([0,1,2, 3,4,5]);
sheets.addGroup(0,3,0);
sheets.addGroup(3,3,1);
sheets.computeVertexNormals();
const scan = new T.Mesh(sheets, [new T.MeshStandardMaterial(), new T.MeshStandardMaterial()]);
assert.equal(compare(scan).distance, 7);
assert(!cachedSurface(sheets), 'a single pick on a fresh mesh should not build an index');
getSurface(sheets);
assert.equal(compare(scan).face.materialIndex,1);
assert(!picker.blocked(scan,ray,7));
assert(picker.blocked(scan,ray,7.01));
scan.material[1].visible = false;
assert(!picker.blocked(scan,ray,7.01));
assert(picker.blocked(scan,ray,10.01));
assert.equal(compare(scan).faceIndex,0);
scan.material[1].visible = true;
ray.near = 8;
ray.far = 10;
assert.equal(compare(scan).distance,10);
ray.far = 9;
compare(scan);
assert(!picker.blocked(scan,ray,12));
ray.near = 0;
ray.far = Infinity;
sheets.setDrawRange(0,3);
assert.equal(compare(scan).distance,10);
sheets.setDrawRange(0,Infinity);
scan.material[1].side = T.BackSide;
assert.equal(compare(scan).distance,10);
scan.material[1].side = T.FrontSide;
// A scan is an open sheet. From below, the first visible back face must
// also be the first picked face and block interactions with the far arch.
ray.ray.origin.z = -10;
ray.ray.direction.z = 1;
assert.equal(compare(scan), undefined);
for (const m of scan.material) m.side = T.DoubleSide;
assert.equal(compare(scan).faceIndex,0);
assert(!picker.blocked(scan,ray,10));
assert(picker.blocked(scan,ray,10.01));
const sheetsIndex = getSurface(sheets);
assert(!sheetsIndex.hit(ray.ray));
assert.equal(sheetsIndex.hit(ray.ray,undefined,10.01,true).z,0);
scan.material[0].visible = false;
assert.equal(compare(scan).faceIndex,1);
assert(!picker.blocked(scan,ray,10.01));
scan.material[0].visible = true;
for (const m of scan.material) m.side = T.FrontSide;
ray.ray.origin.z = 10;
ray.ray.direction.z = -1;
scan.layers.set(1);
compare(scan);
scan.layers.set(0);

// A sculpt or display mask may replace attributes or update in place.
sheets.attributes.position.setZ(3,2);
sheets.attributes.position.needsUpdate = true;
assert(!cachedSurface(sheets));
assert.equal(compare(scan).distance,7.25);
getSurface(sheets);
sheets.index.setX(4,3);
sheets.index.needsUpdate = true;
assert(!cachedSurface(sheets));
assert.equal(compare(scan).distance,10);
getSurface(sheets);
sheets.setIndex([0,1,2, 3,4,5]);
assert(!cachedSurface(sheets));
getSurface(sheets);
sheets.groups[1].materialIndex = 0;
assert(!cachedSurface(sheets));
getSurface(sheets);
assert.equal(compare(scan).face.materialIndex,0);
sheets.setAttribute('position', sheets.attributes.position.clone());
assert(!cachedSurface(sheets));

// Nested transforms, non-uniform scale, UV interpolation and rays from different angles.
const parent = new T.Group();
const surface = new T.Mesh(new T.SphereGeometry(3,64,32));
parent.add(surface);
parent.position.set(1,-2,3);
parent.rotation.set(.2,.3,.7);
surface.scale.set(2,.8,1.3);
const index = getSurface(surface.geometry);
let calls = 0;
const original = index.visitHits.bind(index);
index.visitHits = (...args) => { calls++; return original(...args); };
const aim = i => {
  const delta = new T.Vector3(Math.cos(i*.32),Math.sin(i*.32),i*.01+.2).normalize();
  ray.ray.origin.copy(parent.position).addScaledVector(delta,20);
  ray.ray.direction.copy(delta).negate();
};
for (let i=0; i<32; i++) {
  surface.rotation.y = .3*i;
  aim(i);
  const hit = compare(surface);
  assert(picker.blocked(surface,ray,hit.distance+.001));
  assert(!picker.blocked(surface,ray,hit.distance-.001));
}
assert.equal(calls,96, 'warm mesh must use the shared index');
surface.geometry = surface.geometry.toNonIndexed();
compare(surface);

// Compare populated production buffers with Three.js on the repository crown fixture.
await init({module_or_path:readFileSync(new URL('../generated/wasm/aier_core_bg.wasm',import.meta.url))});
const part = open_mesh(readFileSync(new URL('../../fixtures/crown-16.ply',import.meta.url)), 'ply');
const geo = new T.BufferGeometry();
geo.setAttribute('position',new T.BufferAttribute(part.positions(),3));
geo.setAttribute('normal',new T.BufferAttribute(part.normals(),3));
geo.setIndex(new T.BufferAttribute(part.indices(),1));
part.free();
const tooth = new T.Mesh(geo);
geo.computeBoundingBox();
geo.boundingBox.getCenter(parent.position);
getSurface(geo);
let hits = 0;
for (let i=0; i<32; i++) {
  aim(i);
  if (compare(tooth)) hits++;
}
assert(hits >= 24);
console.log('PASS indexed crown picks, transformed normals, masks, near/far, live mesh replacement, 16 crown hits',hits);
