import assert from 'node:assert/strict';
import { setTimeout as wait } from 'node:timers/promises';
import { PerspectiveCamera, Vector3 } from 'three';
import { DentalCameraControls } from '../src/viewer/DentalCameraControls.ts';

// Step the production controller at arbitrary display rates, independently of CI speed.
let now = 0, id = 0, reduceMotion = false;
const frames = new Map();
globalThis.performance = { now: () => now };
globalThis.window = { matchMedia: () => ({ matches: reduceMotion }) };
globalThis.requestAnimationFrame = fn => { frames.set(++id, fn); return id; };
globalThis.cancelAnimationFrame = handle => frames.delete(handle);
function tick(ms) {
  now += ms;
  const pending = [...frames.values()];
  frames.clear();
  for (const fn of pending) fn(now);
}
const canvas = Object.assign(new EventTarget(), {
  style: {}, clientHeight: 600, setPointerCapture() {},
  getBoundingClientRect: () => ({ left: 40, top: 10, width: 900, height: 600 }),
});
const send = (type, options = {}) => canvas.dispatchEvent(Object.assign(new Event(type), {
  pointerId: 1, button: 0, clientX: 580, clientY: 370, ...options,
}));
const wheel = deltaY => send('wheel', { deltaMode: 0, deltaY });
const camera = new PerspectiveCamera(38, 1.5, 0.1, 1000);
camera.position.set(0, 0, -30);
const controls = new DentalCameraControls(camera, canvas);
assert(!controls.smoothZoom);
controls.smoothZoom = true;
const distance = () => camera.position.distanceTo(controls.target);
const states = [];
controls.onNavigationChange = moving => states.push(moving);
let changes = 0;
controls.onChange = () => { changes++; };

// Cursor is deliberately off-centre and the point is away from the target plane.
const point = new Vector3(.2, -.2, .99).unproject(camera);
function anchored() {
  const { x, y } = point.clone().project(camera);
  assert(Math.hypot(x - .2, y + .2) < 1e-10);
}
wheel(-120);
assert(controls.isNavigating);
assert.equal(distance(), 30);
tick(12);
assert(distance() > 30 * Math.exp(-.132) && distance() < 30);
anchored();
wheel(-120);
wheel(-120);
assert.equal(frames.size, 1);
tick(8);
anchored();
tick(60);
anchored();
assert(Math.abs(distance() - 30 * Math.exp(-.396)) < 1e-9);
assert.equal(changes, 3);
assert.deepEqual(states, [true]);
await wait(95);
assert(!controls.isNavigating);
assert.deepEqual(states, [true, false]);

// Trackpad deltas are immediate. A pointer can take over without an idle gap.
const previous = distance();
wheel(1.5);
assert(distance() > previous);
assert.equal(frames.size, 0);
wheel(120);
tick(16);
const interrupted = distance();
send('pointerdown', { altKey: true });
assert.equal(frames.size, 0);
send('pointermove', { clientY: 390 });
tick(250);
assert(Math.abs(distance() - interrupted) < 1e-9);
send('pointerdown', { pointerId: 2, clientX: 650 });
send('pointermove', { pointerId: 2, clientX: 680 });
assert(distance() < interrupted);
send('pointercancel', { pointerId: 2 });
assert(controls.isNavigating);
send('lostpointercapture');
send('pointerup');
assert.deepEqual(states.splice(0), [true, false, true, false]);

// Crossing opposite views must stay outside the model, with the pivot centred.
controls.target.set(0, 0, 0);
camera.position.set(0, 0, 30);
controls.aim();
const destination = new Vector3(3, -1, 5);
controls.transitionTo(new Vector3(0, 0, -1), 30, destination);
tick(75);
assert(Math.abs(distance() - 30) < 1e-9);
assert(controls.target.distanceTo(destination.clone().multiplyScalar(.5)) < 1e-9);
assert(Math.abs(camera.getWorldDirection(new Vector3()).z) < 1e-9);
tick(76);
assert.deepEqual(states.splice(0), [true, false]);
assert(camera.position.distanceTo(new Vector3(3, -1, -25)) < 1e-9);
assert(camera.up.distanceTo(new Vector3(0, 1, 0)) < 1e-9);
controls.transitionTo(new Vector3(0, -1, 0), 30);
tick(32);
const pose = camera.position.clone();
send('pointerdown');
send('pointerup');
tick(200);
assert(camera.position.equals(pose));
assert.deepEqual(states.splice(0), [true, false]);

// Picking an off-centre point should re-centre the view without changing surface scale or roll.
camera.rotateZ(.7);
controls.place(30);
const orientation = camera.quaternion.clone();
const pick = new Vector3(3, -4, -26).applyQuaternion(orientation).add(camera.position);
const depth = () => -pick.clone().applyMatrix4(camera.matrixWorldInverse).z;
controls.focusAt(pick);
tick(58);
assert(controls.isNavigating);
assert(Math.abs(depth() - 26) < 1e-9);
tick(100);
assert(controls.target.distanceTo(pick) < 1e-9);
assert(Math.abs(distance() - 26) < 1e-9);
assert(camera.quaternion.equals(orientation));
assert(!controls.isNavigating);
controls.focusAt(pick, 32);
tick(151);
assert(camera.quaternion.equals(orientation));
assert(Math.abs(distance() - 32) < 1e-9);
controls.focusAt(destination);
tick(20);
send('pointerdown');
const focusPose = camera.position.clone();
send('pointerup');
tick(200);
assert(camera.position.equals(focusPose));

controls.minDistance = 10;
controls.maxDistance = 50;
wheel(-1e6);
tick(70);
assert(Math.abs(distance() - 10) < 1e-9);
wheel(1e6);
tick(70);
assert(Math.abs(distance() - 50) < 1e-9);
controls.stopNavigation();
assert(!controls.isNavigating);
reduceMotion = true;
controls.transitionTo(new Vector3(1, 0, 0), 24, destination);
assert(camera.position.distanceTo(new Vector3(27, -1, 5)) < 1e-9);
wheel(-120);
assert(distance() < 24 && frames.size === 0);
reduceMotion = false;
wheel(-120);
controls.enabled = false;
assert(!controls.isNavigating && frames.size === 0);
controls.enabled = true;
wheel(-120);
assert(controls.isNavigating && frames.size === 1);
controls.dispose();
assert(!controls.isNavigating && frames.size === 0);
const fine = new DentalCameraControls(camera, canvas);
fine.rotationSpeed = .5;
fine.zoomSpeed = .5;
const initialPose = camera.quaternion.clone();
send('pointerdown');
send('pointermove', {clientY: 470});
send('pointerup');
assert(Math.abs(initialPose.angleTo(camera.quaternion) - .4) < 1e-8);
const beforeWheel = camera.position.distanceTo(fine.target);
wheel(-120);
assert(Math.abs(camera.position.distanceTo(fine.target) / beforeWheel - Math.exp(-.09)) < 1e-9);
fine.dispose();
console.log('PASS cursor lock, wheel accumulation, pinch, cancellation, presets and reduced motion');
