// Drive the real Viewport effects, controls and ray queries with a deterministic
// frame queue. Only the DOM, mount-time hooks and WebGL drawing are simulated.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { compileFunction } from 'node:vm';
import ts from 'typescript';
import * as THREE from 'three';
import { MarginProbe } from '../src/viewer/MarginProbe.ts';
import { makeChannel, throughPoint } from '../src/features/crown-editor/channel.ts';
import { ChannelHandle } from '../src/viewer/ChannelHandle.ts';
import { visibleBounds } from '../src/viewer/standardView.ts';
import { PrintAssembly } from '../src/viewer/PrintAssembly.ts';
import { SectionContours, projectSection, moveSection } from '../src/viewer/SectionGuide.ts';

const frames = new Map();
let frameId = 0, time = 0, renderer, rays = 0, profiles = 0;
performance.now = () => time;
globalThis.requestAnimationFrame = fn => { frames.set(++frameId,fn); return frameId; };
globalThis.cancelAnimationFrame = id => frames.delete(id);
globalThis.ResizeObserver = class { observe(){} disconnect(){} };
globalThis.KeyboardEvent = class extends Event {};
globalThis.PointerEvent = class extends Event {};
globalThis.document = {
  createElement: () => ({
    style:{}, appendChild(){}, remove(){}, setAttribute(){},
    getContext:()=>new Proxy({}, {get:()=>()=>{}}),
  }),
};
const element = () => Object.assign(new EventTarget(), {
  clientWidth:1000, clientHeight:600, style:{}, ownerDocument:document,
  appendChild(child){ child.parentElement=this; }, removeChild(child){ child.parentElement=null; },
  setPointerCapture(){}, releasePointerCapture(){}, hasPointerCapture:()=>true,
  getBoundingClientRect:()=>({left:0,top:0,right:1000,bottom:600,width:1000,height:600}),
  closest:()=>null,
});
class WebGLRenderer {
  constructor(){ renderer=this; }
  domElement = element();
  draws = 0;
  setSize(){} setPixelRatio(){} dispose(){}
  setAnimationLoop(fn){ this.loop=fn; }
  render(scene){ this.draws++; scene.updateMatrixWorld(true); this.scene=scene; }
}
function frame() {
  time+=16;
  for (const [id,fn] of [...frames]) if(frames.delete(id)) fn(time);
  renderer.loop?.(time);
}
class Raycaster extends THREE.Raycaster {
  setFromCamera(...args){ rays++; return super.setFromCamera(...args); }
}
class Probe extends MarginProbe {
  inspect(...args){ profiles++; return super.inspect(...args); }
}

// Node loads the TypeScript dependencies directly. Compile only the TSX entry
// so the component's native event listeners and effect cleanup run unchanged.
const path = new URL('../src/components/Viewport.tsx',import.meta.url);
const require = createRequire(path);
const {outputText} = ts.transpileModule(readFileSync(path,'utf8'), {
  fileName:'Viewport.tsx',
  compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX},
});
let effects;
const modules = {
  react:{useRef:current=>({current}),useEffect:fn=>effects.push(fn)},
  three:{...THREE,WebGLRenderer,Raycaster},
  '../viewer/MarginProbe':{MarginProbe:Probe},
};
const exports = {};
const load = compileFunction(outputText,['require','exports'],{filename:path.pathname});
load(id=>modules[id]??require(id.startsWith('.')?id+'.ts':id),exports);

function box(size){
  const g=new THREE.BoxGeometry(size,size,2);
  return {positions:g.attributes.position.array,normals:g.attributes.normal.array,
    indices:g.index.array,triangleCount:g.index.count/3,bounds:[-size/2,-size/2,-1,size/2,size/2,1]};
}
// Bind the section overlay's actual JSX refs and attributes without a browser.
function svgNode({props}) {
  const children = [props.children].flat(2).filter(child=>child?.props).map(svgNode);
  const attrs = {...props};
  const node = {
    props, setPointerCapture(){},
    setAttribute(k,v){ attrs[k]=v; }, getAttribute(k){ return attrs[k]; },
    querySelectorAll(key){
      return children.flatMap(child=>[
        ...(key.slice(1,-1) in child.props ? [child] : []), ...child.querySelectorAll(key),
      ]);
    },
    querySelector(key){ return this.querySelectorAll(key)[0]; },
  };
  if (props.ref) props.ref.current = node;
  return node;
}
function mount(options) {
  globalThis.window=Object.assign(new EventTarget(),{devicePixelRatio:1,requestAnimationFrame,cancelAnimationFrame});
  const host=element(), directionRef={};
  effects=[];
  const root=exports.default({
    directionRef, mesh:box(14), sourceCounts:[], alpha:{}, view:{id:9}, tooth:46, workingSide:1,
    marginHandles:[], sculptRadius:.5, sculptHardness:.5, sculptFalloff:'gaussian', brushStamp:false,
    transformMode:'translate', crownXray:false,
    crownTransform:{tx:0,ty:0,tz:0,rx:0,ry:0,rz:0,scale:1},
    ...options,
  });
  root.props.ref.current=host;
  const label=element();
  root.props.children.find(child=>child?.type==='output').props.ref.current=label;
  const overlay=root.props.children.find(child=>child?.type==='svg');
  const svg=overlay && svgNode(overlay);
  const cleanup=effects.map(fn=>fn());
  frame();
  assert(renderer.draws>0,'initial scene missing');
  const canvas=renderer.domElement;
  function send(type,x=500,y=300,extra={}) {
    const EventClass=type.startsWith('pointer')?PointerEvent:Event;
    const event=Object.assign(new EventClass(type,{cancelable:true}),{
      clientX:x,clientY:y,isPrimary:true,pointerType:'mouse',pointerId:1,button:0,buttons:0,...extra,
    });
    Object.defineProperty(event,'target',{value:canvas});
    // Viewport captures pointerdown before the canvas. Moves bubble to window.
    const route=type==='pointerdown'?[host,canvas,window]:[canvas,host,window];
    for(const node of route){ node.dispatchEvent(event); if(event.cancelBubble) break; }
  }
  function unmount(){
    cleanup.forEach(fn=>fn?.());
    assert.equal(frames.size,0,'frame left queued after unmount');
    assert(!renderer.loop);
  }
  return {send,unmount,label,svg,api:window.__aierViewport,direction:directionRef.current};
}

function pickedPoint(crown,[face,...weights]) {
  assert(Number.isInteger(face) && face>=0 && face<crown.triangleCount);
  assert(Math.abs(weights.reduce((a,b)=>a+b,0)-1)<1e-8);
  const p = new THREE.Vector3();
  weights.forEach((w,i)=>p.addScaledVector(new THREE.Vector3()
    .fromArray(crown.positions,3*crown.indices[face*3+i]),w));
  return p;
}

{
  const strokes=[], crown=box(6);
  const {send,api,label,direction,unmount}=mount({
    crown,showCrown:true,sculptMode:true,localOrbit:true,deformBrush:true,
    readings:{prep:false,checkFront:false,values:new Float32Array(crown.positions.length/3).fill(.25)},
    onSculptStart:()=>strokes.push('start'),onSculpt:(p,delta,pick)=>strokes.push({p,delta,pick}),onSculptEnd:()=>strokes.push('end'),
  });
  renderer.domElement.dispatchEvent(new Event('webglcontextrestored'));
  const first=renderer.draws;
  frame();
  assert.equal(renderer.draws,first+1,'redraw the scene once after restoring a WebGL context');
  const initial=renderer.draws;
  frame(); frame();
  assert.equal(renderer.draws,initial,'idle viewport should not redraw');
  rays=0;
  for(let i=0;i<30;i++) send('pointermove',500+i);
  assert.equal(rays,0,'hover must wait for the next frame');
  frame();
  assert.equal(rays,1,'hover should use only the last position in the frame');
  assert(api.sculptInfo().cursorVisible);
  assert(!label.hidden && label.textContent==='0.25 mm','heat value should use the hovered face');
  const before=direction();
  send('pointermove'); // queue another hover just before navigation
  send('pointerdown',500,300,{altKey:true,buttons:1});
  for(let i=1;i<=5;i++){
    send('pointermove',500+i*3,300,{altKey:true,buttons:1});
    frame();
  }
  assert(direction()[2] < before[2]-.001,'horizontal local orbit should reveal the crown wall');
  assert(renderer.draws>initial+1,'camera moves must repaint the scene');
  assert.equal(rays,1,'no brush ray queries during camera movement');
  assert(!api.sculptInfo().cursorVisible);
  assert(label.hidden);
  send('pointerup',515,300);
  frame();
  assert(api.sculptInfo().cursorVisible,'restore preview when rotation ends');
  assert(!label.hidden);
  assert.deepEqual(strokes,[]);
  send('pointerdown',500,300,{buttons:1});
  assert(label.hidden,'hide stale reading while sculpting');
  send('pointermove',515,300,{buttons:1});
  send('pointermove',525,300,{buttons:1});
  send('pointerup',530,300);
  assert.equal(strokes.shift(),'start');
  assert.equal(strokes.pop(),'end');
  const anchor = strokes[0].pick;
  const origin = pickedPoint(crown,anchor);
  assert(Math.hypot(...api.modelScreenPoint(origin.toArray()).map((n,i)=>n-[500,300][i]))<1e-7);
  const camera = renderer.scene.children.find(obj=>obj.isCamera);
  const right = new THREE.Vector3(1,0,0).applyQuaternion(camera.quaternion);
  const pixelsPerMm = api.modelScreenPoint(origin.clone().add(right).toArray())[0]-500;
  const travel = 30/pixelsPerMm;
  // The radius is .5 mm. The minimum spacing of .08 mm applies here.
  assert.equal(strokes.length,Math.ceil(travel/.08));
  const accumulated = origin.clone();
  strokes.forEach(({p,delta,pick},i)=>{
    assert.deepEqual(pick,anchor,'the pull follows its initial material point');
    assert(accumulated.distanceTo(new THREE.Vector3(...p))<1e-8);
    accumulated.add(new THREE.Vector3(...delta));
    const expected = origin.clone().addScaledVector(right,Math.min((i+1)*.08,travel));
    assert(accumulated.distanceTo(expected)<1e-8,'uniform steps followed by the actual release displacement');
  });
  const [x,y] = api.modelScreenPoint(accumulated.toArray());
  assert(Math.hypot(x-530,y-300)<1e-7,'pull must include the final pointerup segment');
  frame();
  assert(!label.hidden,'refresh the reading after the stroke');
  unmount();
}
{
  const stamps=[], crown=box(6);
  const {send,api,unmount}=mount({
    view:{id:2},crown,showCrown:true,sculptMode:true,brushStamp:true,
    onSculptStart:()=>stamps.push('start'),onSculptEnd:()=>stamps.push('end'),
    onSculpt:(p,delta,pick)=>stamps.push({p,delta,pick}),
  });
  const screen = (x,y) => api.modelScreenPoint([x,y,1]);
  // Sweep 1 mm to a corner, then 1.01 mm up. Both the turn and the
  // final pointerup carry motion. Neither should introduce an extra dab.
  send('pointerdown',...screen(-.8,-.5),{buttons:1});
  const [clientX,clientY] = screen(.2,-.5);
  send('pointermove',...screen(.2,.25),{buttons:1,getCoalescedEvents:()=>[{clientX,clientY}]});
  send('pointerup',...screen(.2,.51));
  assert.equal(stamps.shift(),'start');
  assert.equal(stamps.pop(),'end');
  assert.equal(stamps.length,26);
  stamps.forEach(({p,delta,pick},i)=>{
    const d = .08*i;
    const expected = new THREE.Vector3(-.8+Math.min(d,1),-.5+Math.max(0,d-1),1);
    assert(new THREE.Vector3(...p).distanceTo(expected)<1e-8);
    assert(pickedPoint(crown,pick).distanceTo(expected)<1e-8,'every dab must include its own surface location');
    assert.deepEqual(delta,[0,0,0]);
  });
  stamps.length=0;
  send('pointerdown',...screen(2.8,0),{buttons:1});
  send('pointerup',...screen(3.3,0));
  assert.equal(stamps.shift(),'start');
  assert.equal(stamps.pop(),'end');
  assert.equal(stamps.length,3,'no stamps past the 3 mm silhouette');
  stamps.forEach(({p},i)=>assert(Math.abs(p[0]-(2.8+.08*i))<1e-8));
  unmount();
}
{
  const edits=[];
  const {send,api,unmount}=mount({
    focus:box(6),marginView:true,marginEditMode:true,marginAxis:[0,0,1],marginTool:'point',
    marginPoints:Float32Array.of(2,0,1, 0,2,1, -2,0,1, 0,-2,1),marginHandles:[0,1,2,3],
    onMoveHandle:i=>edits.push(i),onMarginEnd:cancelled=>edits.push(cancelled),
  });
  assert(api.visibility().handlesVisible,'point mode must keep control handles');
  profiles=0;
  send('pointermove');
  send('pointerdown',500,300,{button:2,buttons:2});
  send('pointermove',510,310,{buttons:2});
  frame();
  assert.equal(profiles,0,'no margin preview during pan');
  send('pointerup',510,310,{button:2});
  frame();
  assert.equal(profiles,1,'restore margin preview after pan');
  send('wheel',510,310,{deltaY:-120,deltaMode:0});
  frame(); frame();
  assert.equal(profiles,1,'wheel navigation should not inspect a moving surface');
  // A handle drag should interrupt the ongoing zoom and retain its final sample.
  const [[x,y]]=api.handleScreenPositions();
  send('pointerdown',x,y,{buttons:1});
  send('pointermove',x+8,y,{buttons:1});
  frame();
  send('pointermove',x+16,y,{buttons:1});
  send('pointerup',x+16,y);
  assert.deepEqual(edits,[0,0,false],'flush the final handle position before committing the edit');
  send('pointerdown',x,y,{buttons:1});
  send('pointermove',x+10,y,{buttons:1});
  window.dispatchEvent(new Event('blur'));
  frame();
  assert.deepEqual(edits,[0,0,false,true],'focus loss should cancel the pending handle edit');
  unmount();
}
{
  const edits=[], ends=[];
  const {send,api,unmount}=mount({
    focus:box(6),marginView:true,marginEditMode:true,marginAxis:[0,0,1],marginTool:'line',
    marginPoints:Float32Array.of(2,2,1, -2,2,1, -2,-2,1, 2,-2,1),marginHandles:[0,1,2,3],
    onMoveHandle:(sample,pos,batch)=>edits.push({sample,pos,batch}),
    onMarginEnd:(cancel,reason)=>ends.push({cancel,reason}),
  });
  assert(api.visibility().marginVisible && !api.visibility().handlesVisible);
  const screen=(x,y)=>api.modelScreenPoint([x,y,1]);
  const event=(x,y)=>{
    const [clientX,clientY]=screen(x,y);
    return {clientX,clientY};
  };
  // Grab between the last and first samples. Both are far from the pointer.
  send('pointerdown',...screen(2,0),{buttons:1});
  send('pointermove',...screen(2.16,.48),{buttons:1,
    getCoalescedEvents:()=>[event(2,.24),event(2.16,.24)]});
  send('pointerup',...screen(2.16,.56));
  assert.deepEqual(ends.map(e=>e.cancel),[false]);
  assert.equal(edits.length,1);
  const {sample,pos,batch}=edits[0];
  assert(sample===3 || sample===0);
  assert.deepEqual(batch.at(-1),pos);
  assert.equal(batch.length,9,'resample the two coalesced corners and the release in one batch');
  for(const [i,q] of batch.entries()) {
    const x=2+.08*Math.min(2,Math.max(0,i-2));
    const y=.08*Math.min(3,i+1)+.08*Math.max(0,i-4);
    assert(new THREE.Vector3(...q).distanceTo(new THREE.Vector3(x,y,1))<1e-7);
  }
  // A captured drag that leaves the tooth cannot commit just the last valid samples.
  send('pointerdown',...screen(2,0),{buttons:1});
  send('pointermove',...screen(2.2,.1),{buttons:1});
  frame();
  assert.ok(api.visibility().inkSegments>1 && api.visibility().marginVisible,
    'the open pencil and original loop should both be visible before release');
  assert.ok(api.visibility().sectionVisible,'red surface trace and black profile should stay visible');
  send('pointerup',...screen(3.2,.1));
  assert.equal(api.visibility().inkSegments,0);
  assert.equal(ends.at(-1).cancel,true);
  assert.match(ends.at(-1).reason,/牙面/);
  for (const type of ['blur','lostpointercapture','pointercancel','keydown']) {
    send('pointerdown',...screen(2,0),{buttons:1});
    send('pointermove',...screen(2.2,.1),{buttons:1});
    frame();
    if (type==='keydown') window.dispatchEvent(Object.assign(new KeyboardEvent(type),{key:'Escape'}));
    else send(type);
    assert.equal(api.visibility().inkSegments,0,'cancelled strokes must not leave any ink');
    send('pointerup',...screen(2.5,.15));
  }
  assert.deepEqual(ends.map(e=>e.cancel),[false,true,true,true,true,true]);
  send('pointerdown',...screen(0,0),{buttons:1});
  send('pointermove',...screen(.5,.5),{buttons:1});
  send('pointerup',...screen(.5,.5));
  assert.equal(ends.length,6,'dragging away from the line should orbit');
  unmount();
}
{
  const seeds=[];
  const {send,unmount}=mount({focus:box(6),showModel:true,onPickSeed:p=>seeds.push(p)});
  let archQueries=0,arch;
  renderer.scene.traverse(obj=>{
    if(obj.isMesh && Array.isArray(obj.material)) arch=obj;
  });
  assert(arch,'full arch mesh missing');
  arch.raycast=()=>{archQueries++};
  send('pointerdown',500,300,{buttons:1});
  send('pointerup');
  assert.equal(seeds.length,1);
  assert.equal(archQueries,0,'do not traverse the arch when the focused tooth is available');
  unmount();
}
{
  const file = new URL('../src/components/Workbench.tsx',import.meta.url);
  const {outputText} = ts.transpileModule(readFileSync(file,'utf8'), {
    fileName:'Workbench.tsx',
    compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX},
  });
  const workbench = {}, ids = [];
  compileFunction(outputText,['require','exports'])(id=>id==='./Icon'?{}:require(id),workbench);
  const buttons = workbench.Views({onView:id=>ids.push(id)}).props.children;
  assert.deepEqual(buttons.map(b=>b.props['aria-label']),['正视图','后视图','顶视图','低视图','左视图','右视图']);
  buttons.forEach(b=>b.props.onClick());
  assert.deepEqual(ids,[0,1,2,3,4,5]);
}
{
  const geometry=new THREE.BufferGeometry();
  geometry.setAttribute('position',new THREE.Float32BufferAttribute([
    -2,-1,0, 0,1,0, 2,-1,0, 10,0,1, 12,1,1, 11,0,2,
  ],3));
  geometry.setIndex([0,1,2,3,4,5]);
  geometry.addGroup(0,3,0);
  geometry.addGroup(3,3,1);
  const layers=[new THREE.MeshBasicMaterial(),new THREE.MeshBasicMaterial()];
  const scan=new THREE.Mesh(geometry,layers);
  scan.position.set(1,2,3);
  layers[1].visible=false;
  assert.deepEqual(visibleBounds([scan]).getCenter(new THREE.Vector3()).toArray(),[1,2,3]);
  layers[1].visible=true;
  assert.equal(visibleBounds([scan]).max.x,13);
  geometry.setIndex([0,1,2,3,3,3]);
  assert.equal(visibleBounds([scan]).max.x,3,'masked faces must no longer contribute to the bounds');
}
// Preserve user opacity, but never cull the back side of an open scan or prep.
for (const alpha of [100,45,0]) {
  const mesh=box(14), focus=box(5), patchFaces=new Uint32Array([0]);
  const {unmount,api}=mount({mesh,focus,showModel:true,sourceCounts:[6,6],patchFaces,
    alpha:{source0:alpha,source1:100,focus:alpha}});
  let scan, prep;
  renderer.scene.traverse(obj=>{
    const pos=obj.geometry?.attributes?.position?.array;
    if (pos===mesh.positions) scan=obj;
    if (pos===focus.positions) prep=obj;
  });
  assert(api.projectionInfo().parallel);
  assert.deepEqual(api.projectionInfo().scanSides,[THREE.DoubleSide,THREE.DoubleSide]);
  assert.equal(scan.geometry.index.getX(1),mesh.indices[0]);
  assert(scan.material[1].depthWrite && scan.material[1].visible);
  for(const m of [scan.material[0],prep.material]) {
    assert.equal(m.side,THREE.DoubleSide);
    assert.equal(m.visible,alpha>0);
    assert.equal(m.depthWrite,alpha===100);
    assert.equal(m.transparent,alpha<100);
    assert.equal(m.opacity,alpha/100);
  }
  unmount();
}
{
  const mesh=box(14);
  const {unmount}=mount({mesh,showModel:true,patchFaces:new Uint32Array([0,1])});
  const scan=renderer.scene.getObjectsByProperty('isMesh',true)
    .find(o=>o.geometry.attributes.position?.array===mesh.positions);
  assert.deepEqual(scan.geometry.index.array,mesh.indices,'no hole before the preparation has arrived');
  unmount();
}
const directions = [[0,-1,0],[0,1,0],[0,0,1],[0,0,-1],[-1,0,0],[1,0,0]];
let presetHeight;
for(const [id,expected] of directions.entries()) {
  const crown=box(6);
  for(let i=0;i<crown.positions.length;i+=3) crown.positions[i]+=4;
  const {direction,api,unmount}=mount({view:{id,animate:true},showModel:true,alpha:{source0:0},crown,showCrown:true});
  for(let i=0;i<12;i++) frame();
  assert(new THREE.Vector3(...direction()).distanceTo(new THREE.Vector3(...expected))<1e-8);
  const [x,y]=api.modelScreenPoint([4,0,0]);
  assert(Math.hypot(x-500,y-300)<1e-6,'hidden scan should not contribute to framing');
  const camera=renderer.scene.children.find(obj=>obj.isCamera);
  assert(camera.isOrthographicCamera);
  const height=camera.top-camera.bottom;
  presetHeight ??= height;
  assert(Math.abs(height-presetHeight)<1e-6,'presets should share a scale');
  for(let i=0;i<crown.positions.length;i+=3) {
    const [sx,sy]=api.modelScreenPoint(crown.positions.subarray(i,i+3));
    assert(sx>1 && sx<999 && sy>1 && sy<599,'fit the entire visible model');
  }
  const anterior=api.modelScreenPoint([4,-2,0]);
  if(id===2) assert(anterior[1]>300);
  if(id===3) assert(anterior[1]<300);
  if(id===4) assert(anterior[0]>500);
  if(id===5) assert(anterior[0]<500);
  unmount();
}
{
  const samples=[];
  const {send,api,direction,unmount}=mount({
    crown:box(6),showCrown:true,sculptMode:true,deformBrush:true,sculptStrength:.35,
    onSculptStart:()=>{},onSculpt:(_,delta)=>samples.push(delta),onSculptEnd:()=>samples.push('end'),
  });
  send('pointermove'); frame();
  const cursor=api.sculptInfo().cursorPosition;
  send('pointerdown',500,300,{buttons:1});
  send('pointermove',526,305,{buttons:1}); frame();
  assert.notDeepEqual(api.sculptInfo().cursorPosition,cursor);
  assert(Math.abs(new THREE.Vector3(...samples[0]).dot(new THREE.Vector3(...direction())))<1e-7);
  send('pointercancel');
  assert.equal(samples.at(-1),'end');
  assert(!api.sculptInfo().cursorVisible);
  unmount();
}
for(const side of [-1,1]) {
  const crown = box(6);
  const preview=makeChannel(crown.bounds,side,null,[0,0],.75,4);
  const tilts=[],hits=[];
  const {send,api,direction,unmount}=mount({
    view:{id:side<0?3:2},workingSide:side,crown,showCrown:true,channelPreview:preview,
    onChannelPick:p=>hits.push(p),onChannelTilt:p=>tilts.push(p),
  });
  const before=direction();
  let handle;
  renderer.scene.traverse(obj=>{if(obj instanceof ChannelHandle) handle=obj});
  const initialColor=handle.children[0].material.color.getHex();
  send('pointerdown',500,300,{buttons:1});
  assert.notEqual(handle.children[0].material.color.getHex(),initialColor);
  send('pointermove',533,321,{buttons:1});
  assert(Math.hypot(...tilts[0])>0);
  send('pointercancel');
  assert.deepEqual(tilts.at(-1),[0,0]);
  send('pointerdown',500,300,{buttons:1});
  send('pointermove',526,318,{buttons:1});
  window.dispatchEvent(Object.assign(new KeyboardEvent('keydown'),{key:'Escape'}));
  send('pointerup',526,318);
  assert.deepEqual(tilts.at(-1),[0,0],'Escape rolls back the preview');
  send('pointerdown',500,300,{buttons:1});
  send('pointermove',530,318,{buttons:1});
  send('pointerup',530,318);
  assert.deepEqual(direction(),before,'tilting cannot rotate the camera');
  assert.equal(handle.children[0].material.color.getHex(),initialColor);
  assert.equal(hits.length,0);
  const tilted=makeChannel(crown.bounds,side,null,tilts.at(-1),.75,4);
  handle.updatePreview(tilted);
  const axis=new THREE.Vector3(...tilted.axis);
  assert(axis.z*side>0);
  assert(axis.clone().add(new THREE.Vector3(...tilted.cut.dir)).length()<1e-9);
  const tip=handle.children[1].getWorldPosition(new THREE.Vector3());
  assert(tip.distanceTo(axis.clone().multiplyScalar(2))<1e-6);
  const p=api.modelScreenPoint([-2,1,side]);
  send('pointerdown',...p,{buttons:1}); send('pointerup',...p);
  assert.equal(hits.length,1);
  const moved=makeChannel(crown.bounds,side,throughPoint(tilted,hits[0]),tilted.tilt,.75,12);
  const line=new THREE.Ray(new THREE.Vector3(...moved.cut.origin),new THREE.Vector3(...moved.cut.dir));
  assert(line.distanceToPoint(new THREE.Vector3(...hits[0]))<1e-6,'tilted axis must pass through the picked surface');
  assert.deepEqual(tilted.cut,makeChannel(crown.bounds,side,null,tilted.tilt,.75,10).cut);
  unmount();
}
function printPart(key,x,y,z) {
  const geometry=box(10);
  // The bed origin and axes differ from both the camera's and the scan's.
  const toScan=new THREE.Matrix4().makeRotationZ(Math.PI/2).setPosition(x,y,z).toArray();
  return {key,geometry,toScan};
}
for(const id of [11,0,2]) {
  const source=box(14);
  source.bounds=[0,-7,-1,14,7,1];
  for(let i=0;i<source.positions.length;i+=3) source.positions[i]+=7;
  const layers=[printPart('upper',24,0,9),printPart('lower',24,0,-9),printPart('printDie',90,0,0)];
  const {send,api,direction,unmount}=mount({
    mesh:source,showModel:true,view:{id,animate:true},printLayers:layers,
    alpha:{source0:0,lower:35,printDie:0},
  });
  for(let i=0;i<12;i++) frame();
  assert.deepEqual(api.printInfo().map(p=>[p.key,p.visible,p.opacity,p.faces]),
    [['upper',true,1,12],['lower',true,.35,12],['printDie',false,0,12]]);
  const upper=renderer.scene.getObjectByName('upper');
  const lower=renderer.scene.getObjectByName('lower');
  assert.equal(upper.material.depthWrite,true);
  assert.equal(lower.material.depthWrite,false);
  assert(upper.localToWorld(new THREE.Vector3(2,0,0)).distanceTo(new THREE.Vector3(17,2,9))<1e-6,
    'apply the build inverse exactly once, inside the centered scan group');
  const [x,y]=api.modelScreenPoint([24,0,0]);
  assert(Math.hypot(x-500,y-300)<1e-5,'fit both visible jaws without hidden scan and die');
  for(const z of [-10,10]) for(const u of [19,29]) for(const v of [-5,5]) {
    const [sx,sy]=api.modelScreenPoint([u,v,z]);
    assert(sx>1&&sx<999&&sy>1&&sy<599,'fit full visible print geometry');
  }
  if(id===11) {
    assert(new THREE.Vector3(...direction()).distanceTo(new THREE.Vector3(0,-1,0))<1e-6);
    const point=[23,-5,9];
    send('dblclick',...api.modelScreenPoint(point));
    for(let i=0;i<15;i++) frame();
    const [u,v]=api.modelScreenPoint(point);
    assert(Math.hypot(u-500,v-300)<.01,'focus a printable surface with scans hidden');
  }
  let releases=0;
  for(const item of [upper.geometry,upper.material,lower.geometry,lower.material]) {
    item.addEventListener('dispose',()=>releases++);
  }
  unmount();
  assert.equal(releases,4,'release GPU objects when leaving the case');
}
{
  const assembly=new PrintAssembly(), parent=new THREE.Group(), top=printPart('upper',0,0,2);
  assembly.update(parent,[top],{});
  const original=assembly.parts.get('upper');
  let releases=0;
  original.geometry.addEventListener('dispose',()=>releases++);
  original.material.addEventListener('dispose',()=>releases++);
  assembly.update(parent,[{...top},printPart('lower',0,0,-2)],{upper:0});
  assert.equal(original,assembly.parts.get('upper'),'reuse output while computing the other arch');
  assert.equal(original.visible,false);
  assembly.update(parent,[printPart('upper',0,0,3)],{upper:90});
  assert.equal(original.parent,null);
  assert.equal(releases,2);
  assert.equal(parent.children.length,1);
  assembly.update(parent,[],{});
  assert.equal(parent.children.length,0);
  assert.equal(frames.size,0,'cancel pending index preparation');
}
for (const opacity of [0,50,100]) {
  const strokes=[];
  const {send,api,unmount}=mount({
    view:{id:2},crown:box(6),showCrown:true,sculptMode:true,
    printLayers:[printPart('upper',0,0,6)],alpha:{upper:opacity},
    onSculptStart:()=>strokes.push('start'),onSculptEnd:()=>strokes.push('end'),
  });
  send('pointermove'); frame();
  assert.equal(api.sculptInfo().cursorVisible,opacity<100);
  send('pointerdown'); send('pointerup');
  assert.deepEqual(strokes,opacity===100?[]:['start','end'],'do not sculpt through an opaque jaw');
  unmount();
}
for (const picking of [false,true]) {
  const {send,api,unmount}=mount({
    crown:box(6),showCrown:true,localOrbit:true,onPickSeed:picking?()=>{}:undefined,
  });
  const point=[1,0,1], initial=api.modelScreenPoint(point);
  assert(Math.hypot(initial[0]-500,initial[1]-300)>10);
  send('dblclick',...initial);
  for(let i=0;i<15;i++) frame();
  const [x,y]=api.modelScreenPoint(point);
  const [u,v]=picking?initial:[500,300];
  assert(Math.hypot(x-u,y-v)<.01,picking?'double-click must respect seed mode':'double-click should center the hit');
  unmount();
}
const marginLoop = new Float32Array([-2,-2,-1, 2,-2,-1, 2,2,-1, -2,2,-1]);
for (const [showCrown,minimum,margin] of [[true,45,100],[false,100,50],[true,0,0]]) {
  const shell = box(5);
  const {api,unmount}=mount({
    crown:box(6),showCrown,minimumShell:shell,marginPoints:marginLoop,
    marginHandles:[0,1,2,3],marginEditMode:false,alpha:{minimum,margin},
    crownTransform:{tx:1,ty:2,tz:3,rx:0,ry:0,rz:0,scale:1},
  });
  const info=api.heatInfo();
  assert.equal(info.hasMinimum,true);
  assert.equal(info.minimum,minimum>0);
  assert.equal(info.minimumFaces,shell.triangleCount);
  assert.equal(info.minimumOpacity,minimum/100);
  assert.equal(info.marginVisible,margin>0);
  assert.equal(info.marginOpacity,margin/100);
  assert(!api.visibility().handlesVisible,'persistent margin should not enter edit mode');
  const obj=renderer.scene.getObjectByName('minimum-thickness');
  assert.equal(obj.geometry.attributes.position.array,shell.positions);
  assert.equal(obj.material.depthWrite,minimum===100);
  assert(obj.getWorldPosition(new THREE.Vector3()).length()<1e-6,'shell moved with the crown');
  const ray=new THREE.Raycaster(new THREE.Vector3(0,0,10),new THREE.Vector3(0,0,-1));
  assert.equal(ray.intersectObject(obj).length,0,'reference must not intercept sculpting');
  let disposed=false;
  obj.geometry.addEventListener('dispose',()=>{disposed=true});
  unmount();
  assert(disposed);
}
{
  const contours = new SectionContours();
  const trace=new Float32Array([0,0,0, 0,1,0]);
  contours.setLayer('minimum',trace,true);
  const obj=contours.children[0];
  assert(obj.material.depthTest && !obj.material.depthWrite);
  let releases=0;
  obj.geometry.addEventListener('dispose',()=>releases++);
  obj.material.addEventListener('dispose',()=>releases++);
  contours.setLayer('minimum',trace,false);
  assert.equal(contours.children[0],obj,'visibility must not remesh');
  assert(!obj.visible);
  assert.equal(releases,0);
  contours.setLayer('minimum',null,false);
  assert.equal(contours.count('minimum'),0);
  assert.equal(releases,2);
}
{
  const camera = new THREE.OrthographicCamera(-10,10,6,-6,0.1,100);
  camera.position.z=20;
  camera.updateMatrixWorld();
  const offset=new THREE.Vector3(-10,-20,-30);
  const plane={origin:[10,20,30],normal:[2,0,0],along:[0,1,0]};
  const view=projectSection(plane,camera,offset,1000,600);
  assert(view.visible);
  assert.deepEqual(view.center.toArray(),[500,300]);
  assert.deepEqual(view.project([11,20,30]).toArray(),[550,300]);
  assert.deepEqual(moveSection(plane,view.delta,100,-90).origin,[12,20,30]);
  assert.equal(moveSection(plane,view.delta,0,-90),plane);
  camera.position.set(20,0,0);
  camera.lookAt(0,0,0);
  camera.updateMatrixWorld();
  assert(!projectSection(plane,camera,offset,1000,600).visible,'no line when viewing a plane face-on');
}
{
  let plane;
  const {svg,api,unmount}=mount({
    view:{id:2},crown:box(6),showCrown:true,onSection:value=>{plane=value},
  });
  const pointer=(x,y)=>({pointerId:3,button:0,clientX:x,clientY:y,currentTarget:svg,
    nativeEvent:{offsetX:x,offsetY:y}});
  const a=pointer(450,250), b=pointer(600,320);
  svg.props.onPointerDown(a);
  svg.props.onLostPointerCapture(a);
  svg.props.onPointerUp(b);
  assert(!plane,'cancelled line must not produce a plane');
  svg.props.onPointerDown(a);
  svg.props.onPointerMove(b);
  svg.props.onPointerUp(b);
  const [x,y]=api.modelScreenPoint(plane.origin);
  assert(Math.hypot(x-525,y-285)<1e-4,'guide should be centered on the stroke');
  assert(Math.abs(plane.origin[2])<1e-4,'anchor should stay at crown depth on orbit');
  const along=new THREE.Vector3(...plane.along), normal=new THREE.Vector3(...plane.normal);
  assert(Math.abs(along.dot(normal))<1e-6 && Math.abs(normal.length()-1)<1e-6);
  const [u,v]=api.modelScreenPoint(new THREE.Vector3(...plane.origin).add(along).toArray());
  assert(Math.abs((v-y)/(u-x)-70/150)<1e-6,'projected plane must match the line direction');
  unmount();
}
{
  const changes=[];
  const trace=new Float32Array([0,-3,1, 0,3,1]);
  const sectionPlane={origin:[0,0,0],normal:[1,0,0],along:[0,1,0]};
  const a=[0,-1,0],b=[0,0.2,0];
  const {svg,api,unmount}=mount({
    view:{id:2},crown:box(6),showCrown:true,minimumShell:box(5),alpha:{minimum:40},
    sectionPlane,sectionMarks:[{a,b,mm:1.2},{a,b,mm:1.2}],
    sectionSegments:trace,minimumSegments:trace,innerSegments:trace,prepSegments:trace,opposingSegments:trace,
    onSectionMove:plane=>changes.push(plane),
  });
  const info=api.heatInfo();
  assert(info.sectionGuideVisible);
  for (const key of ['sectionCount','minimumSectionCount','innerSectionCount','prepSectionCount','opposingSectionCount'])
    assert.equal(info[key],1);
  assert.equal(info.sectionMarkCount,2);
  const labels=svg.querySelectorAll('[data-label]');
  assert.notEqual(labels[0].getAttribute('transform'),labels[1].getAttribute('transform'));
  const span=svg.querySelector('[data-span]');
  for (const [suffix,p] of [[1,a],[2,b]]) {
    const [x,y]=api.modelScreenPoint(p);
    assert(Math.abs(Number(span.getAttribute('x'+suffix))-x)<1e-4);
    assert(Math.abs(Number(span.getAttribute('y'+suffix))-y)<1e-4);
  }
  const handle=svg.querySelector('[data-guide-handle]');
  const events=handle.querySelector('[data-testid]').props;
  const pointer=(x,y)=>({pointerId:4,button:0,clientX:x,clientY:y,currentTarget:handle,stopPropagation(){}});
  const start=handle.getAttribute('transform');
  events.onPointerDown(pointer(500,300));
  events.onPointerMove(pointer(550,300)); frame();
  assert.notEqual(start,handle.getAttribute('transform'));
  assert.equal(changes.length,0,'drag preview must not queue section work');
  assert.equal(svg.querySelector('[data-section-mark]').getAttribute('visibility'),'hidden');
  events.onPointerCancel(pointer(550,300)); frame();
  assert.equal(start,handle.getAttribute('transform'));
  assert.equal(changes.length,0);
  events.onPointerDown(pointer(500,300));
  events.onPointerUp(pointer(530,300)); frame();
  assert.equal(changes.length,1);
  const [x,y]=api.modelScreenPoint(changes[0].origin);
  assert(Math.hypot(x-530,y-300)<1e-4);
  unmount();
}
console.log('PASS six views, scan masks, registered print layers, assembly framing, occlusion, hover, idle drawing, strokes, local pull, channel tilt/cancel, margin drag, focus, minimum shell, persistent margin and 3D section guides');
