import assert from 'node:assert/strict';
import { BufferGeometry, Float32BufferAttribute, Ray, Vector3 } from 'three';
import { MarginSurface, sectionFrame, snapShoulder } from '../src/features/margin-editor/marginSection.ts';
import { marginHandles, moveMarginAt } from '../src/features/margin-editor/margin.ts';

// Two faces meet at a 90 degree shoulder. A second disconnected sheet
// crosses the same cutting plane close to the cursor.
const mesh = new BufferGeometry();
mesh.setAttribute('position', new Float32BufferAttribute([
  -3,-2,0, 0,-2,0, 0,2,0, -3,2,0, 0,-2,-3, 0,2,-3,
  -3,-2,0.2, 1,-2,0.2, 1,2,0.2, -3,2,0.2,
],3));
mesh.setIndex([0,1,2,0,2,3, 1,4,5,1,5,2, 6,7,8,6,8,9]);
mesh.addGroup(0,12,0);
mesh.addGroup(12,6,1);
const surface = new MarginSurface(mesh);
const ray = new Ray(new Vector3(-0.06,0.3,1), new Vector3(0,0,-1));
const top = surface.hit(ray);
const hit = surface.hit(ray, i => i === 0);
assert(Math.abs(top.z - 0.2) < 1e-6);
assert(Math.abs(hit.z) < 1e-6);
assert(!surface.hit(ray, i => i === 0, 0.8), 'hidden material should not block picking');
const axis = new Vector3(0,0,1);
const ring = new Float32Array([0,0,0, 0,2,0, -3,2,0, -3,-2,0, 0,-2,0]);
const { outward, normal } = sectionFrame(ring,hit,axis);
assert(Math.abs(outward.x - 1) < 1e-6 && Math.abs(normal.y - 1) < 1e-6);
const path = surface.section(hit, normal, 1.6);
assert(path.every(p => p.z <= 1e-6 && Math.abs(p.y - 0.3) < 1e-6));
assert(path.some(p => p.z < -1) && path.some(p => p.x < -1));
assert(snapShoulder(path,hit,0.15).distanceTo(new Vector3(0,0.3,0)) < 1e-6);
assert.equal(snapShoulder(path,hit,0.03),hit);
const handles = marginHandles(216);
const points = new Float32Array(216*3);
const between = moveMarginAt(points,handles,214,[1,0,0],'line');
assert.equal(between[214*3],1);
assert(between[0] > 0 && between[210*3] > 0 && between[60*3] === 0);
assert.equal(moveMarginAt(points,handles,214,[1,0,0],'point'),points);
console.log('PASS section continuity, occlusion, shoulder snap and between-handle line drag');
