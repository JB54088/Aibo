import assert from 'node:assert/strict';
import test from 'node:test';
import * as T from 'three';
import { brushPick, StrokeSampler, strokeMetric, strokeSpacing } from '../src/viewer/StrokeSampler.ts';
import { SurfacePicker } from '../src/viewer/SurfacePicker.ts';

const point = (x, y = 0) => new T.Vector2(x, y);
const camera = new T.PerspectiveCamera(42, 1.7, .1, 200);
camera.position.set(0, 0, 12);
camera.updateMatrixWorld(true);

test('one equal-length path at 15, 60 and 240 Hz yields the same number, order and spacing of dabs', () => {
  const metric = strokeMetric(camera, new T.Vector3(0, 0, 2));
  const spacing = strokeSpacing(1.6);
  const length = 38 * spacing;
  const start = point(-.5, -.5);
  function run(hz) {
    const sampler = new StrokeSampler(start, metric, spacing);
    const points = [start];
    const emit = p => points.push(p);
    for (let i=0; i<=hz; i++) {
      const d = length * i / hz;
      const position = point(start.x + .6*d/metric.x, start.y + .8*d/metric.y);
      sampler.append(position, emit);
      sampler.append(position, emit); // Also delivered as the parent event or pointerup.
    }
    return points;
  }
  const reference = run(1);
  assert.equal(reference.length, 39);
  for (const hz of [15, 60, 240]) {
    const points = run(hz);
    assert.equal(points.length, reference.length);
    points.forEach((p, i) => {
      assert(p.distanceTo(reference[i]) < 1e-10);
      if (i) assert(Math.abs(p.clone().sub(points[i-1]).multiply(metric).length()-spacing) < 1e-10);
    });
  }
});

test('accumulate sub-step motion through coalesced corners and the final pointerup segment', () => {
  assert.throws(() => new StrokeSampler(point(0), point(1,1), 0));
  const s = new StrokeSampler(point(0), point(1,1), .25);
  const out = [];
  for (const p of [point(.1),point(.2),point(.2,.05),point(.2,.17),point(.2,.57)]) {
    s.append(p, q => out.push(q));
  }
  assert.equal(out.length, 3);
  out.forEach((p,i) => assert(p.distanceTo(point(.2,.05+.25*i)) < 1e-10));
});

test('true ray samples skip a gap and preserve picked face and barycentrics on a curved, translated mesh', () => {
  const left = new T.Mesh(new T.SphereGeometry(1, 24, 16));
  const right = left.clone();
  left.position.set(-1.6, 0, 0);
  right.position.set(1.6, 0, 0);
  const rc = new T.Raycaster(), picker = new SurfacePicker();
  const at = x => {
    const p = new T.Vector3(x, .18, 0).project(camera);
    return point(p.x, p.y);
  };
  const start = at(-1.6);
  const metric = strokeMetric(camera, new T.Vector3());
  const sampler = new StrokeSampler(start, metric, .2);
  const rays = [];
  sampler.append(at(1.6), cursor => {
    rc.setFromCamera(cursor,camera);
    const hit = picker.pick(left,rc) ?? picker.pick(right,rc);
    rays.push(!!hit);
    if (!hit) return;
    const [face,a,b,c] = brushPick(hit);
    const {index, attributes} = hit.object.geometry;
    const q = new T.Vector3();
    [a,b,c].forEach((w,i) => q.addScaledVector(new T.Vector3()
      .fromBufferAttribute(attributes.position,index.getX(3*face+i)), w));
    assert(hit.object.localToWorld(q).distanceTo(hit.point) < 1e-8);
    assert(hit.point.z > 0);
  });
  assert.equal(rays.length,16);
  assert(rays[0] && rays.at(-1) && !rays[7]);
  assert.equal(brushPick({}),undefined);
  assert.deepEqual(brushPick({faceIndex:0,barycoord:new T.Vector3(1,0,0)}), [0,1,0,0]);
});

test('camera-plane spacing remains in mm under zoom and oblique views', () => {
  const c = camera.clone();
  c.position.set(3,-18,8);
  c.lookAt(0,0,0);
  c.zoom = 2.4;
  c.updateProjectionMatrix();
  c.updateMatrixWorld();
  const start = new T.Vector3(.2,.6,1);
  const target = start.clone().add(new T.Vector3(1.2,-1.6,0).applyQuaternion(c.quaternion));
  const ndc = p => { const {x,y}=p.clone().project(c); return point(x,y); };
  const metric = strokeMetric(c,start);
  const sampler = new StrokeSampler(ndc(start),metric,.2);
  let count=0;
  sampler.append(ndc(target),cursor=>{
    const p = new T.Vector3(cursor.x,cursor.y,start.clone().project(c).z).unproject(c);
    assert(Math.abs(p.distanceTo(start) - (++count)*.2)<1e-9);
  });
  assert.equal(count,10);
});
