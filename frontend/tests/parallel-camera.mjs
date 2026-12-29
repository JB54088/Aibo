import assert from 'node:assert/strict';
import { Box3, Raycaster, Vector2, Vector3 } from 'three';
import { DentalCamera } from '../src/viewer/DentalCamera.ts';
import { DentalCameraControls } from '../src/viewer/DentalCameraControls.ts';
import { strokeMetric } from '../src/viewer/StrokeSampler.ts';

const canvas = Object.assign(new EventTarget(), {
  style:{}, clientHeight:600, setPointerCapture(){},
  getBoundingClientRect:()=>({left:40,top:10,width:900,height:600}),
});
const send = (type, options={}) => canvas.dispatchEvent(Object.assign(new Event(type), {
  pointerId:1, button:0, clientX:580, clientY:370, ...options,
}));
const camera = new DentalCamera();
camera.aspect = 1.5;
camera.position.set(0,0,100);
const controls = new DentalCameraControls(camera,canvas);
const bounds = new Box3(new Vector3(-35,-30,-18),new Vector3(41,30,22));
camera.cover(bounds, controls.target);
controls.minDistance = 1.5;
controls.maxDistance = 300;
const corners = [];
for (const x of [bounds.min.x,bounds.max.x])
  for (const y of [bounds.min.y,bounds.max.y])
    for (const z of [bounds.min.z,bounds.max.z]) corners.push(new Vector3(x,y,z));

let poses = 0;
function checkDepth(){
  poses++;
  for (const p of corners) {
    const depth = -p.clone().applyMatrix4(camera.matrixWorldInverse).z;
    assert(depth >= camera.near && depth < camera.far, 'all scan corners must stay inside the depth range');
  }
  assert(!bounds.containsPoint(camera.position));
  const a = new Raycaster(), b = new Raycaster();
  a.setFromCamera(new Vector2(-.7,.7),camera);
  b.setFromCamera(new Vector2(.2,-.2),camera);
  assert(a.ray.direction.distanceTo(b.ray.direction)<1e-10);
  assert(a.ray.origin.distanceTo(b.ray.origin)>.01);
  assert(strokeMetric(camera,corners[0]).distanceTo(strokeMetric(camera,corners[7]))<1e-10);
}
controls.onChange = checkDepth;
checkDepth();

// Cursor away from the pivot. Both arches must stay aligned under zoom, even
// if one would lie behind a perspective eye at the same magnification.
const cursor = new Vector2(.2,-.2);
const anchors = [-15,20].map(z=>new Vector3(cursor.x*camera.right,cursor.y*camera.top,z));
for (const deltaY of [-120,-350,-1e5,1e5,-1e5]) {
  send('wheel',{deltaY,deltaMode:0});
  for(const anchor of anchors) {
    const p=anchor.clone().project(camera);
    assert(Math.hypot(p.x-cursor.x,p.y-cursor.y)<1e-9);
  }
}
assert.equal(controls.distance,controls.minDistance);
const height = camera.top-camera.bottom;
const picked = new Vector3(32,26,-14);
controls.focusAt(picked);
assert(controls.target.distanceTo(picked)<1e-8);
assert.equal(camera.top-camera.bottom,height);
send('pointerdown',{button:2});
send('pointermove',{clientX:660,clientY:300});
send('pointerup');
const projected = picked.clone().project(camera);
assert(Math.hypot(projected.x*450-80,projected.y*300-70)<1e-8);
for (const local of [false,true]) {
  controls.marginOrbit = local;
  send('pointerdown');
  for (let i=1;i<=120;i++) send('pointermove',{clientX:580+9*i,clientY:370+11*i});
  send('pointerup');
  assert.equal(camera.top-camera.bottom,height);
}
assert(poses>=248);
camera.aspect=.72;
controls.frameMargin(new Float32Array([-4,-3,1,4,-3,-2,4,3,2,-4,3,0]),picked,[0,0,-1]);
assert(Math.abs(camera.aspect-.72)<1e-8);
assert(Math.abs(camera.top-camera.bottom-8/(.7*.72))<1e-8);
controls.dispose();
console.log('PASS parallel zoom, pan, focus, full orbit, margin framing and brush scale across',poses,'poses');
