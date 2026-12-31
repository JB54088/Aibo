import {readdirSync} from 'node:fs';
import {strict as assert} from 'node:assert';
import {initialGuidance,steps} from '../src/features/inspection/jawMotion.ts';

const dist = new URL('../dist/assets/', import.meta.url);
const file = readdirSync(dist).find(name=>/^jawWorker-.*\.js$/.test(name));
assert(file,'Build the web app before running this test');
const surface={
  xyz:Float32Array.of(-40,-40,0,40,-40,0,40,40,0,-40,40,0),
  triangles:Uint32Array.of(0,1,2,2,3,0),
  upper:true, points:Float32Array.of(5,2,0.4,-5,2,0.3)
};
let response=[];
let done;
const query={motion:'open',guidance:initialGuidance,lowerBounds:[-30,-35,-10,30,18,0]};
const receive=({id,frame,error},opts)=>{
  if(error) throw Error(error);
  if(id===1) return;
  response.push(structuredClone(frame,opts));
  if(frame.step===steps) done();
};
globalThis.self={postMessage:receive};
await import(new URL(file,dist));
function run(data){
  return new Promise((resolve,reject)=>{
    const timer=setTimeout(()=>reject(Error('missing motion frames')),5000);
    done=()=>{clearTimeout(timer);resolve()};
    self.onmessage({data});
  });
}
self.onmessage({data:{id:1,query,surface}});
for(const [id,motion] of ['forward','left','right','open'].entries()) {
  response=[];
  await run({id:id+2,query:{...query,motion}});
  assert.equal(response.length,61);
  for(const [step,f] of response.entries()){
    assert.equal(f.step,step);
    assert.equal(f.values.length,2);
    assert.equal(f.pose.length,12);
    assert(Number.isFinite(f.minimum));
  }
  assert(response[steps].minimum>response[0].minimum);
}
console.log('PASS production motion worker, replaced request, 4 paths with 61 complete poses and matching gap buffers');
