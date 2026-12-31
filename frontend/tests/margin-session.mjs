// Replay alternating tilts and short drags through the camera, picking and
// projection code on the actual demo meshes. No browser or network required.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { BufferAttribute, BufferGeometry, Group, Mesh, PerspectiveCamera, Vector2, Vector3 } from 'three';
import init, { demo_jaw, make_margin_tracer, open_mesh } from '../generated/wasm/aier_core.js';
import { DentalCameraControls } from '../src/viewer/DentalCameraControls.ts';
import { MarginProbe } from '../src/viewer/MarginProbe.ts';
import { StrokeSampler, strokeMetric } from '../src/viewer/StrokeSampler.ts';
import { redrawMargin, finalizeRedraw } from '../src/features/margin-editor/marginRedraw.ts';
import { marginHandles, MarginStroke, moveMarginAt, rememberMargin, restoreMargin } from '../src/features/margin-editor/margin.ts';

await init({module_or_path:readFileSync(new URL('../generated/wasm/aier_core_bg.wasm',import.meta.url))});
const width = 1910, height = 830;
let chart, marker;
const context = {
  scale() {}, clearRect() { marker = null; }, moveTo() {}, beginPath() {}, closePath() {},
  stroke() {}, lineTo() {}, arc(x,y) { marker = [x,y]; }, fill() {},
};
const canvas = Object.assign(new EventTarget(), {
  style: {}, clientWidth: width, clientHeight: height, setPointerCapture() {},
  parentElement:{ appendChild(child) { chart = child; } },
  closest: () => ({ querySelector: key => ({getBoundingClientRect: () =>
    key === '.left-dock' ? {right:330,width:310} : {left:1565,width:325}}) }),
  getBoundingClientRect: () => ({left:0, top:0, width, height}),
});
const send = (type,x) => canvas.dispatchEvent(Object.assign(new Event(type), {
  clientX: x, clientY: height / 2, button:0, pointerId:1,
}));
function asMesh(part, exclude) {
  const geometry = new BufferGeometry();
  geometry.setAttribute('position',new BufferAttribute(part.positions(),3));
  const indices = part.indices();
  if (exclude !== undefined) {
    const labels = part.component_labels();
    for (let i=0; i<indices.length; i+=3) {
      if (labels[indices[i]] === exclude) indices[i+2] = indices[i+1] = indices[i];
    }
  }
  geometry.setIndex(new BufferAttribute(indices,1));
  return new Mesh(geometry);
}
for (const code of [26,46]) {
  const upper = code === 26;
  const jaw = open_mesh(demo_jaw(code,upper),'ply');
  const selected = JSON.parse(jaw.analyze_for_tooth(code)).teeth.find(t => t.fdi === code);
  const prep = jaw.extract_component(selected.component);
  const tracer = make_margin_tracer(prep);
  const axis = [0,0,upper ? -1 : 1];
  const margin = tracer.propose_margin(...prep.extreme_vertex(...axis), ...axis);
  const original = margin.points();
  const samples = marginHandles(original.length/3);
  const state = {
    marginPoints: original, marginHandles:samples, marginAxis: Array.from(margin.axis()),
    focusObj: asMesh(prep), meshObj: asMesh(jaw,selected.component),
    marginEditMode:true, marginTool:'point', marginSnap:true,
    handles: samples.map(() => { const h = new Mesh(); h.userData.radius = 0.1; return h; }),
  };
  const camera = new PerspectiveCamera(38,width/height,0.01,1000);
  camera.position.set(0,0,30);
  const controls = new DentalCameraControls(camera,canvas);
  controls.marginOrbit = true;
  const content = new Group();
  content.position.set(-5,4,0);
  controls.frameMargin(original,content.position,state.marginAxis);
  globalThis.document = {createElement: () => ({
    style:{},getContext:()=>context,setAttribute(){},appendChild(){},remove(){},
  })};
  const probe = new MarginProbe(state,content,camera,canvas);
  delete globalThis.document;
  const screen = i => {
    const p = new Vector3().fromArray(state.marginPoints,i*3).add(content.position).project(camera);
    return new Vector2(p.x,p.y);
  };
  // Trace a curved section through the seam, using the actual screen-space
  // hit tests, snap, redraw and WASM projection in the same order as Viewport.
  state.marginTool = 'line';
  const n = original.length/3, start = n-9;
  const drag = {sample:start,start:probe.pick(screen(start)).point,loop:original};
  const sampler = new StrokeSampler(screen(start),strokeMetric(camera,drag.start.clone().add(content.position)),0.08);
  const path = [];
  for(let j=1;j<=6;j++) {
    const cursor = screen((start+j*3)%n).multiplyScalar(1-0.06*Math.sin(Math.PI*j/6));
    sampler.append(cursor,point=>path.push(probe.inspect(point,drag,false,false).toArray()));
    path.push(probe.inspect(cursor,drag).toArray());
  }
  const project = async points=>tracer.project_margin_edit(new Float64Array(original),new Float64Array(points));
  const preview = await project(redrawMargin(original,start,path,axis));
  const done = await finalizeRedraw(original,preview,axis,project);
  assert.notDeepEqual(done.subarray(0,3),original.subarray(0,3));
  assert.deepEqual(done.subarray(3*12,3*(n-12)),original.subarray(3*12,3*(n-12)));
  for (let i=0;i<done.length;i+=3) {
    if (done.subarray(i,i+3).some((v,j)=>v!==original[i+j]))
      assert(tracer.surface_distance(...done.subarray(i,i+3))<0.00001);
  }
  console.log('PASS',code,'visible traced path with automatic snapping across seam');
  let history = {past:[],future:[]};
  const coverage = [];
  let maxDistance = 0;
  for (const [dx,mode] of [[-90,'point'],[180,'point'],[-90,'line']]) {
    send('pointerdown',950);
    send('pointermove',950+dx);
    send('pointerup',950+dx);
    state.marginTool = mode;
    state.marginSnap = mode === 'point';
    const visible = samples.filter(i => probe.pick(screen(i))?.sample === i);
    assert(visible.length >= 5);
    coverage.push(visible.length);
    const side = Math.sign(dx);
    const candidates = mode === 'point' ? visible : visible.map(i=>i+1);
    candidates.sort((a,b) => side*(screen(a).x-screen(b).x));
    const sample = candidates.find(i => probe.pick(screen(i))?.sample === i && probe.inspect(screen(i)) && !chart.hidden);
    assert(sample !== undefined);
    const cursor = screen(sample), before = state.marginPoints;
    const drag = {sample,start:probe.pick(cursor).point,loop:before};
    const stroke = new MarginStroke(before, async next =>
      tracer.project_margin_edit(new Float64Array(before),new Float64Array(next)),
      pts => { state.marginPoints = pts; });
    for (const step of [2,4,8,12,16,10]) {
      const pointer = cursor.clone().add(new Vector2(side*step*2/width,step/height));
      const target = probe.inspect(pointer,drag);
      assert(target && !chart.hidden && marker, 'lost the section during a visible drag');
      stroke.update(moveMarginAt(before,samples,sample,target.toArray(),mode));
      await Promise.resolve();
      for (let i=0; i<before.length; i+=3) {
        const q = state.marginPoints.subarray(i,i+3);
        if (q.some((v,j) => v !== before[i+j])) {
          maxDistance = Math.max(maxDistance,tracer.surface_distance(...q));
        }
      }
    }
    const end = await stroke.finish();
    assert.equal(end,state.marginPoints);
    assert.notDeepEqual(end,before);
    history = rememberMargin(history,before);
    const undo = restoreMargin(history,end,false);
    assert.deepEqual(undo.points,before);
    assert.deepEqual(restoreMargin(undo.history,undo.points,true).points,end);
    probe.hide();
    assert(chart.hidden);
  }
  assert(maxDistance < 0.00001);
  const lowered = tracer.sink_margin_on(new Float64Array(state.marginPoints),0.3);
  state.marginPoints = lowered.points();
  state.marginHandles = marginHandles(state.marginPoints.length/3);
  state.marginTool = 'point';
  send('pointerdown',950);
  send('pointermove',881);
  send('pointerup',881);
  const sideHandles = state.marginHandles.filter(i => probe.pick(screen(i))?.sample === i);
  assert(sideHandles.length > 5 && sideHandles.length < samples.length);
  const probePoint = sideHandles[Math.floor(sideHandles.length/2)];
  assert(probe.inspect(screen(probePoint)) && !chart.hidden && marker);
  lowered.free();
  console.log('PASS',code,'sunk side wall remains editable, visible handles',sideHandles.length);
  console.log('PASS',code,'tilt / reverse / return, visible handles',coverage.join('/'),
    'point + arc projection, undo/redo, max mesh distance',maxDistance.toFixed(7),'mm');
  probe.dispose();
  controls.dispose();
  for (const obj of [margin,tracer,prep,jaw]) obj.free();
}
