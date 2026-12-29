// Exercise the actual Three.js pick and projection paths with a recording 2D surface.
import assert from 'node:assert/strict';
import { BoxGeometry, Group, Mesh, PerspectiveCamera, Vector2, Vector3 } from 'three';
import { MarginProbe } from '../src/viewer/MarginProbe.ts';
import { MarginTube } from '../src/viewer/MarginTube.ts';
import { MarginInk } from '../src/viewer/MarginInk.ts';

const arcs = [], strokes = [];
const context = {
  scale() {}, clearRect() { arcs.length = strokes.length = 0; },
  moveTo() {}, beginPath() {}, closePath() {}, lineTo() {}, fill() {},
  arc(x,y) { arcs.push([x,y]); }, stroke() { strokes.push(this.strokeStyle); },
};
let lens, docks = {};
const canvas = {
  style: {}, clientHeight: 640, clientWidth: 1280,
  parentElement: { appendChild(child) { lens = child; } },
  closest: () => ({ querySelector: key => docks[key] }),
  getBoundingClientRect: () => ({left:10, top:50}),
};
globalThis.document = {
  createElement: () => ({
    style: {}, getContext: () => context, setAttribute() {}, appendChild() {},
    remove() { lens = undefined; },
  }),
};
const content = new Group();
content.position.set(-5, -3, 0);
const camera = new PerspectiveCamera(38, 2, 0.1, 100);
camera.position.set(0,0,20);
camera.updateMatrixWorld();
const mesh = new Mesh(new BoxGeometry(6,6,2));
mesh.geometry.translate(5,3,0);
const handles = Array.from({length:4}, () => new Mesh());
handles.forEach(h => { h.userData.radius = 0.1; });
const scene = {
  focusObj: mesh, meshObj: null, marginEditMode: true, marginSnap: true,
  marginTool: 'point', marginAxis: [0,0,1], marginHandles: [0,1,2,3], handles,
  marginPoints: new Float32Array([7.94,3,1, 5,5.94,1, 2.06,3,1, 5,0.06,1]),
};
const probe = new MarginProbe(scene,content,camera,canvas);
delete globalThis.document;
const trace = content.children[0];
function cursor(x) {
  const p = new Vector3(x,0,1).project(camera);
  return new Vector2(p.x,p.y);
}
function checkLayout(width,height,left,right) {
  canvas.clientWidth = width;
  canvas.clientHeight = height;
  camera.aspect = width/height;
  camera.updateProjectionMatrix();
  docks = left ? {
    '.left-dock': { getBoundingClientRect: () => ({right:10+left,width:left}) },
    '.right-dock': { getBoundingClientRect: () => ({left:10+width-right,width:right}) },
  } : {};
  for (const sign of [-1,1]) {
    const pointer = cursor(sign*2.94);
    const i = sign > 0 ? 0 : 2;
    assert.equal(probe.pick(pointer).sample,i);
    assert(probe.inspect(pointer));
    assert.equal(handles[i].material.color.getHex(),0xff3037);
    assert(trace.visible && !lens.hidden);
    assert(trace.geometry.drawRange.count >= 3);
    assert.deepEqual(arcs,[[120,120]]);
    assert(strokes.includes('#171d25') && strokes.includes('#ffdf19'));
    const [size,,x,y] = lens.style.cssText.match(/-?[\d.]+(?=px)/g).map(Number);
    assert(size > 0 && x >= left && x+size <= width-right && y >= 0 && y+size <= height);
    assert(Math.abs(y + size/2 - height * 0.30) < 1e-5, 'profile should stay at reading height');
    const px = (pointer.x+1)*width/2;
    if (width >= 1280 && right && width-right-px >= 180) {
      assert(x > px, 'prefer a compact right-hand section over obscuring the opposite rim');
    }
    assert(px < x || px > x+size, 'profile should not cover active point');
    const drag = {sample:i,start:new Vector3(5+sign*2.94,3,1)};
    const snapped = probe.inspect(cursor(sign*2.96),drag);
    assert(Math.abs(snapped.x - (5+sign*3)) < 1e-6);
    assert(arcs[0][0] > 121, 'show displacement of snapped dot relative to the cursor');
    scene.marginSnap = false;
    const free = probe.inspect(cursor(sign*2.96),drag);
    assert(Math.abs(free.x - (5+sign*2.96)) < 1e-6);
    assert.deepEqual(arcs,[[120,120]]);
    scene.marginSnap = true;
    probe.hide();
    assert(!trace.visible && lens.hidden);
    assert.equal(handles[i].material.color.getHex(),0x4130ec);
  }
}
checkLayout(1920,830,330,346);
checkLayout(1280,615,245,280);
checkLayout(1275,548,264,300);
checkLayout(462,520,0,0);
scene.marginTool='line';
scene.marginSnap=false;
// Release 17 px short of a visible edge. Picking on mouse-down remains
// narrow and a point behind the wall must never snap just because it is near in 2D.
canvas.clientWidth=1280;
canvas.clientHeight=640;
camera.aspect=2;
camera.updateProjectionMatrix();
const beside=cursor(2.59);
assert.equal(probe.pick(beside),null);
assert.equal(probe.pick(beside,false,new Vector3(7.59,3,1))?.sample,0);
assert.equal(probe.pick(beside,false,new Vector3(7.59,3,-1)),null);
const start=new Vector3(7.94,3,1);
const pencil=probe.inspect(cursor(2.55),{sample:0,start,loop:scene.marginPoints});
assert.ok(probe.sectionVisible && strokes.includes('#171d25') && strokes.includes('#ffdf19'));
assert.ok(arcs[0][0]>130,'the original rim marker must stay separate from the pencil');
assert.ok(Math.abs(pencil.x-7.55)<1e-6);
const ink=new MarginInk();
ink.append(start,[[7.55,3,1]]);
const tail=Array.from({length:660},(_,i)=>[7.55,3+i/1000,1]);
ink.append(pencil,tail);
assert.equal(ink.geometry.instanceCount,661);
const edge=i=>new Vector3().fromBufferAttribute(ink.geometry.getAttribute('instanceStart'),i);
assert.ok(edge(0).distanceTo(start)<1e-5 && edge(1).distanceTo(pencil)<1e-5);
assert.ok(new Vector3().fromBufferAttribute(ink.geometry.getAttribute('instanceEnd'),660)
  .distanceTo(new Vector3(...tail.at(-1)))<1e-5);
ink.reset();
assert.ok(!ink.visible && !ink.geometry.instanceCount);
ink.append(pencil,[start.toArray()]);
assert.equal(ink.geometry.instanceCount,1);
assert.ok(edge(0).distanceTo(pencil)<1e-5);
ink.geometry.dispose();
ink.material.dispose();
scene.focusObj.visible = false;
assert.equal(probe.pick(cursor(2.94)),null);
probe.dispose();
assert(!lens && !content.children.length);
// The curve must not cut the corners of a sparse imported loop. The centre
// of each ring must equal the scanned sample, including the first and last.
const tube = new MarginTube(4);
const position = tube.geometry.getAttribute('position'), index = tube.geometry.index;
const vertices = position.count/4;
for (const axis of [[0,0,1],[1,0,0]]) {
  const points = scene.marginPoints.slice();
  points[0] += axis[0]*0.25;
  tube.update(points,axis);
  assert.equal(position,tube.geometry.getAttribute('position'));
  assert.equal(index,tube.geometry.index);
  for (let i=0;i<4;i++) {
    const center = new Vector3();
    for (let j=0;j<vertices;j++) center.add(new Vector3().fromBufferAttribute(position,i*vertices+j));
    center.divideScalar(vertices);
    assert(center.distanceTo(new Vector3().fromArray(points,i*3))<1e-6);
  }
}
assert.equal(position.version,2);
tube.geometry.dispose();
tube.material.dispose();
console.log('PASS profile placement, hover, trace, snap on/off and cleanup at four viewport sizes');
