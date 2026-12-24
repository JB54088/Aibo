// Drive the real Viewport effects, controls and ray queries with a deterministic
// frame queue. Only the DOM, mount-time hooks and WebGL drawing are simulated.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { compileFunction } from 'node:vm';
import ts from 'typescript';
import * as THREE from 'three';
import { MarginProbe } from '../src/viewer/MarginProbe.ts';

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
function mount(options) {
  globalThis.window=Object.assign(new EventTarget(),{devicePixelRatio:1,requestAnimationFrame,cancelAnimationFrame});
  const host=element(), directionRef={};
  effects=[];
  const root=exports.default({
    directionRef, mesh:box(14), sourceCounts:[], alpha:{}, view:{id:9}, tooth:46, workingSide:1,
    marginHandles:[], sculptRadius:.5, transformMode:'translate', crownXray:false,
    crownTransform:{tx:0,ty:0,tz:0,rx:0,ry:0,rz:0,scale:1},
    ...options,
  });
  root.props.ref.current=host;
  const label=element();
  root.props.children.find(child=>child?.type==='output').props.ref.current=label;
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
  return {send,unmount,label,api:window.__aierViewport,direction:directionRef.current};
}

{
  const strokes=[], crown=box(6);
  const {send,api,label,direction,unmount}=mount({
    crown,showCrown:true,sculptMode:true,localOrbit:true,
    readings:{prep:false,checkFront:false,values:new Float32Array(crown.positions.length/3).fill(.25)},
    onSculptStart:()=>strokes.push('start'),onSculpt:()=>strokes.push('sample'),onSculptEnd:()=>strokes.push('end'),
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
  send('pointermove',530,300,{buttons:1});
  send('pointerup',530,300);
  assert.deepEqual(strokes,['start','sample','sample','end'],'real strokes retain all samples');
  frame();
  assert(!label.hidden,'refresh the reading after the stroke');
  unmount();
}
{
  const edits=[];
  const {send,api,unmount}=mount({
    focus:box(6),marginView:true,marginEditMode:true,marginAxis:[0,0,1],marginTool:'point',
    marginPoints:Float32Array.of(2,0,1, 0,2,1, -2,0,1, 0,-2,1),marginHandles:[0,1,2,3],
    onMoveHandle:i=>edits.push(i),onMarginEnd:cancelled=>edits.push(cancelled),
  });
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
  const {direction,unmount}=mount({view:{id:4,animate:true}, showModel:true});
  for(let i=0;i<12;i++) frame();
  const [x,y,z]=direction();
  assert(Math.abs(x+1)<1e-8 && Math.hypot(y,z)<1e-8, 'left preset must reach the requested orientation');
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
console.log('PASS viewport navigation, hover batching, idle drawing, strokes, margin drag, local picking and focus');
