// Run with Node 22.18+ from frontend: node tests/camera.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Box3, PerspectiveCamera, Vector3 } from 'three';
import { OBJLoader } from 'three/examples/jsm/loaders/OBJLoader.js';
import { DentalCameraControls } from '../src/viewer/DentalCameraControls.ts';

const crown = new OBJLoader().parse(
  readFileSync(new URL('../../fixtures/crown-16.obj', import.meta.url), 'utf8'),
);
const center = new Box3().setFromObject(crown).getCenter(new Vector3());
const canvas = Object.assign(new EventTarget(), {
  style: {},
  clientHeight: 600,
  setPointerCapture() {},
  getBoundingClientRect: () => ({ left: 0, top: 0, width: 900, height: 600 }),
});
const camera = new PerspectiveCamera(38, 1.5, 0.1, 1000);
camera.position.set(0, -30, 0);
const controls = new DentalCameraControls(camera, canvas);
controls.target.copy(center);
controls.place(30);
const send = (type, x, y, options = {}) => canvas.dispatchEvent(Object.assign(new Event(type), {
  clientX: x, clientY: y, button: 0, pointerId: 1, ...options,
}));
function drag(dx, dy, options = {}) {
  send('pointerdown', 0, 0, options);
  send('pointermove', dx, dy, options);
  send('pointerup', dx, dy, options);
}
const near = (a, b) => assert(a.distanceTo(b) < 1e-8, a.toArray() + ' vs ' + b.toArray());
const quarter = Math.PI / 2 / 0.008;
const start = camera.quaternion.clone();
for (const sign of [1, -1]) {
  for (let i = 1; i <= 8; i++) {
    drag(0, sign * quarter, { altKey: true });
    const angle = i * sign * Math.PI / 2;
    near(camera.position.clone().sub(center), new Vector3(0, -30 * Math.cos(angle), 30 * Math.sin(angle)));
    near(camera.up, new Vector3(0, Math.sin(angle), Math.cos(angle)));
    const projected = center.clone().project(camera);
    assert(Math.hypot(projected.x, projected.y) < 1e-9);
  }
  assert(Math.abs(start.dot(camera.quaternion)) > 0.999999);
}
// At either pole, a horizontal spin must determine the axis of the next tilt.
for (const sign of [1, -1]) {
  camera.position.copy(center).add(new Vector3(0, 0, sign * 30));
  controls.aim();
  drag(quarter, 0);
  drag(0, quarter);
  near(camera.position.clone().sub(center), new Vector3(30, 0, 0));
}
camera.quaternion.copy(start);
controls.place(30);
drag(0, quarter * 2);
const inverted = camera.quaternion.clone();
controls.place(25);
const before = center.clone().project(camera);
drag(90, 60, { button: 2 });
const after = center.clone().project(camera);
assert(Math.abs(after.x - before.x - 0.2) < 1e-9 && Math.abs(after.y - before.y + 0.2) < 1e-9);
send('wheel', 540, 360, { deltaMode: 0, deltaY: -120 });
const zoomed = center.clone().project(camera);
assert(Math.hypot(zoomed.x - after.x, zoomed.y - after.y) < 1e-9);
assert(camera.position.distanceTo(controls.target) < 25);
assert(camera.quaternion.equals(inverted));
controls.enabled = false;
drag(120, 50);
controls.enabled = true;
send('pointerdown', 0, 0);
send('pointercancel', 0, 0);
send('pointermove', 0, 20);
assert(camera.quaternion.equals(inverted));
const loop = new Float32Array([-4,-3,0, 4,-3,0.2, 4,3,-0.1, -4,3,0]);
const offset = new Vector3(11, -7, 3);
for (const aspect of [0.55, 1.5, 2.2]) {
  camera.aspect = aspect;
  camera.updateProjectionMatrix();
  for (const axis of [[0,0,1], [0,0,-1], [0.1, 0.3,-1], [0,1,0]]) {
    controls.frameMargin(loop, offset, axis);
    near(camera.getWorldDirection(new Vector3()), new Vector3(...axis).normalize().negate());
    for (let k = 0; k < loop.length; k += 3) {
      const p = new Vector3().fromArray(loop,k).add(offset).project(camera);
      assert(Math.abs(p.x) < 0.781 && Math.abs(p.y) < 0.781);
    }
  }
}
camera.aspect = 1.5;
camera.updateProjectionMatrix();
controls.marginOrbit = true;
for (const side of [-1, 1]) {
  controls.frameMargin(loop, offset, [0,0,side]);
  const initial = camera.position.clone();
  drag(quarter, 0);
  assert(Math.abs(camera.getWorldDirection(new Vector3()).x) > 0.999);
  drag(-2*quarter,0);
  assert(Math.abs(camera.getWorldDirection(new Vector3()).x) > 0.999);
  drag(quarter,0);
  near(camera.position, initial);
}
controls.marginOrbit = false;
console.log('PASS margin view: tilted axes, offset scans, portrait and landscape');
// Crown view uses the placement frame, including mirrored template axes and a tilted insertion axis.
const mesh = crown.children.find(obj => obj.isMesh);
crown.position.set(-11, 6, 2);
const originalPositions = mesh.geometry.getAttribute('position').array.slice();
for (const tooth of [16, 26, 36, 46]) {
  const side = tooth < 30 ? -1 : 1;
  const back = new Vector3(0.1, 0.06, side).normalize();
  const mesial = new Vector3(0.4, 1, 0).projectOnPlane(back).normalize();
  const templateX = mesial.clone().multiplyScalar([26, 46].includes(tooth) ? -1 : 1);
  const pose = { occlusal: back.toArray(), mesial: templateX.toArray() };
  controls.frameCrown(mesh, tooth, side, pose);
  near(camera.getWorldDirection(new Vector3()), back.clone().negate());
  const inView = mesial.clone().applyQuaternion(camera.quaternion.clone().invert());
  assert(Math.abs(Math.atan2(-inView.x, inView.y) * 180 / Math.PI - 18) < 1e-8);
  const projected = center.clone().add(crown.position).project(camera);
  assert(Math.hypot(projected.x, projected.y) < 0.08);
  const editPose = camera.quaternion.clone();
  drag(0, quarter);
  assert(Math.abs(camera.quaternion.dot(editPose)) < 0.8);
  controls.frameCrown(mesh, tooth, side, pose);
  assert(Math.abs(camera.quaternion.dot(editPose)) > 0.999999);
}
controls.frameCrown(mesh, 16, 1);
near(camera.getWorldDirection(new Vector3()), new Vector3(0, 0, -1));
assert.deepEqual(mesh.geometry.getAttribute('position').array, originalPositions);
console.log('PASS crown view: 4 quadrants, mesial upper left, re-entry, standalone crown, unchanged mesh');
const finalPose = camera.quaternion.clone();
controls.dispose();
drag(0, 50);
assert(camera.quaternion.equals(finalPose));
console.log('PASS crown-16: ±720°, pole yaw, inverted focus/pan/zoom, edit lock and cancellation');
