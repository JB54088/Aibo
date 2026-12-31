import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { BufferAttribute, BufferGeometry, Ray, Vector3 } from 'three';
import init, { demo_jaw, make_margin_tracer, open_mesh } from '../generated/wasm/aier_core.js';
import { marginHandles } from '../src/features/margin-editor/margin.ts';
import { MarginSurface, sectionFrame } from '../src/features/margin-editor/marginSection.ts';

await init({module_or_path:readFileSync(new URL('../generated/wasm/aier_core_bg.wasm',import.meta.url))});
function index(part) {
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(part.positions(),3));
  geometry.setIndex(new BufferAttribute(part.indices(),1));
  return new MarginSurface(geometry);
}
for (const code of [26,46]) {
  const upper = code === 26;
  const jaw = open_mesh(demo_jaw(code,upper),'ply');
  const selected = JSON.parse(jaw.analyze_for_tooth(code)).teeth.find(t => t.fdi === code);
  const prep = jaw.extract_component(selected.component);
  const surface = index(prep);
  const axis = new Vector3(0,0,upper ? -1 : 1);
  const seed = prep.extreme_vertex(...axis.toArray());
  const tracer = make_margin_tracer(prep);
  const margin = tracer.propose_margin(...seed, ...axis.toArray());
  const loop = margin.points();
  const handles = marginHandles(loop.length/3);
  const back = axis.clone().applyAxisAngle(new Vector3(0,1,0),Math.PI/3);
  let blocked = 0;
  const timing = performance.now();
  for (const sample of handles) {
    const p = new Vector3().fromArray(loop,sample*3);
    const ray = new Ray(p.clone().addScaledVector(axis,25),axis.clone().negate());
    const hit = surface.hit(ray);
    assert(hit && hit.distanceTo(p) < 0.075, 'front-facing margin should be pickable');
    const {normal} = sectionFrame(loop,hit,axis);
    const profile = surface.section(hit,normal,1.6);
    assert(profile.length >= 3 && profile.includes(hit), 'missing shoulder profile');
    for (const vertex of profile) {
      assert(Math.abs(vertex.clone().sub(hit).dot(normal)) < 1e-5);
      assert(vertex.distanceTo(hit) <= 1.60001);
    }
    const tilted = new Ray(p.clone().addScaledVector(back,25),back.clone().negate());
    if (surface.hit(tilted, undefined,24.925)) blocked++;
  }
  assert(blocked > 0 && blocked < handles.length);
  const ms = (performance.now()-timing)/handles.length;
  console.log('PASS',code,handles.length,'profiles,',blocked,'occluded after tilt,',ms.toFixed(2),'ms/sample');
  for (const obj of [margin,tracer,prep,jaw]) obj.free();
}
