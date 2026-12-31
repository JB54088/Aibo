import assert from 'node:assert/strict'
import {call} from './worker-harness.mjs'
import {defaults as plan} from '../../frontend/src/features/cases/prescription.ts'
import {readFileSync} from 'node:fs'

const tooth=16,axis=[0,0,-1]
const [upper,lower]=await call('demo_arch',{tooth})
await call('open_mesh',{format:'ply',bytes:upper})
await call('append_mesh',{format:'ply',bytes:lower})
const target=JSON.parse(await call('analyze_dentition',{tooth})).teeth.find(t=>t.fdi===tooth)
await call('extract_component',{component:target.component})
const seed=await call('extreme_vertex',{axis})
await call('set_axis',{axis})
const {points}=await call('detect_margin',{seed,axis})
const design=await call('design_crown',{tooth,marginPoints:[...points],plan,gridStep:.08})
const {positions:p,indices:t}=design.crown
let tip=design.innerVertexCount
for(let i=tip;i<p.length/3;i++)if(p[3*i+2]<p[3*tip+2])tip=i
const k=t.indexOf(tip),pick=[Math.floor(k/3),0,0,0];pick[1+k%3]=1
const a={hit:[...p.subarray(3*tip,3*tip+3)],pick,delta:[0,0,0],strength:.45}
let t0=performance.now()
await call('warm_sculpt_index')
console.log('warm',performance.now()-t0,'faces',t.length/3)

// Reconstruct the delta protocol independently. Check both the local
// normals (including the stationary ring) and all moved coordinates.
function apply(words,p,n) {
  assert(words instanceof Uint32Array && words.length && words.length%7===0)
  const f=new Float32Array(words.buffer,words.byteOffset,words.length)
  for(let j=0;j<words.length;j+=7){
    const k=words[j]*3
    assert(k+2<p.length)
    p.set(f.subarray(j+1,j+4),k)
    n.set(f.subarray(j+4,j+7),k)
  }
}
async function stream(samples,p,n) {
  let bytes=0,errors=0
  while(samples.length){
    const reply=await call('brush_stream',{samples:samples.slice(0,8)})
    assert(reply.processed>=1 && reply.processed<=Math.min(samples.length,8))
    if(reply.error)errors++
    for(const patch of reply.patches){
      apply(patch,p,n)
      bytes+=patch.byteLength
    }
    samples=samples.slice(reply.processed)
  }
  return {bytes,errors}
}
for(const [mode,radius] of [[1,1.6],[2,.6],[3,3.2],[4,1.6],[1,3.2],[5,1.6]]){
  const sample={...a,mode,radius}
  const {error}=await call('brush_stream',{samples:[sample]})
  assert(error,'a delta without a stroke must not be applied')
  const pos=p.slice(), normals=design.crown.normals.slice()
  await call('sculpt_begin_stroke')
  const times=[]
  let bytes=0
  for(let i=0;i<21;i++){
    t0=performance.now()
    const reply=await call('brush_stream',{samples:[sample]})
    if(i)times.push(performance.now()-t0)
    assert.equal(reply.error,undefined)
    assert.equal(reply.patches.length,1)
    bytes+=reply.patches[0].byteLength
    apply(reply.patches[0],pos,normals)
  }
  await call('sculpt_end_stroke')
  const result=await call('brush_snapshot')
  assert(result.crownClosed)
  assert.deepEqual(result.crownPositions,pos)
  assert.deepEqual(result.crownNormals,normals)
  const undone=await call('undo_sculpt')
  assert.deepEqual(undone.crownPositions,p)
  assert(undone.canRedo)
  const redone=await call('redo_sculpt')
  assert.deepEqual(redone.crownPositions,pos)
  assert.deepEqual(redone.crownNormals,normals)
  assert.equal(redone.minThicknessMm,result.minThicknessMm)
  assert.equal(redone.canRedo,false)
  assert.deepEqual((await call('undo_sculpt')).crownPositions,p)
  await call('sculpt_begin_stroke')
  let reference
  for(let i=0;i<21;i++)reference=await call('sculpt_crown',sample)
  await call('sculpt_end_stroke')
  await assert.rejects(call('redo_sculpt'),/没有可重做/)
  assert.deepEqual(reference.crownPositions,pos)
  assert.deepEqual(reference.crownNormals,normals)
  assert.equal(reference.minThicknessMm,result.minThicknessMm)
  assert.deepEqual((await call('undo_sculpt')).crownPositions,p)
  const size=p.byteLength+normals.byteLength
  assert(bytes+size<21*size)
  console.log('PASS mode',mode,'r',radius,'mean ms',(times.reduce((a,b)=>a+b)/times.length).toFixed(2),
    'p95 ms',times.sort((a,b)=>a-b)[18].toFixed(2),'transfer incl release %',((bytes+size)*100/(21*size)).toFixed(1))
}

// Gesture start/end may ride the first request and final snapshot. Check a
// converged release and ensure its empty result cannot replay an older patch.
const handle={kind:'translate',axis,amount:0,core:.32}
const pose={...a,mode:0,radius:1.6,delta:[.024,0,0],arap:handle}
const finish={...pose,delta:[0,0,0],arap:{...handle,final:true}}
const local=p.slice(),directions=design.crown.normals.slice()
let sent=0
for(const [i,sample] of [pose,pose,finish,finish].entries()){
  const batch=await call('brush_stream',{begin:i===0,samples:[sample]})
  assert.equal(batch.error,undefined)
  assert.equal(batch.processed,1)
  if(i===3)assert.equal(batch.patches.length,0)
  for(const patch of batch.patches){
    apply(patch,local,directions)
    sent+=patch.byteLength
  }
}
const release=await call('brush_snapshot',{end:true})
assert.deepEqual(local,release.crownPositions)
assert.deepEqual(directions,release.crownNormals)
assert.deepEqual(local.subarray(0,design.innerVertexCount*3),p.subarray(0,design.innerVertexCount*3))
assert.notDeepEqual(local,p)
assert((await call('brush_stream',{samples:[pose]})).error)
assert.deepEqual((await call('undo_sculpt')).crownPositions,p)
await call('sculpt_begin_stroke')
await call('sculpt_crown',pose)
await call('sculpt_crown',pose)
const exact=await call('sculpt_crown',finish)
await call('sculpt_end_stroke')
assert.deepEqual(exact.crownPositions,local)
assert.deepEqual(exact.crownNormals,directions)
assert.deepEqual((await call('undo_sculpt')).crownPositions,p)
console.log('PASS local handle, stable repeated release, unchanged lining, delta bytes',sent)

const stl=readFileSync(new URL('../../fixtures/crown-16.stl',import.meta.url))
const imported=await call('crown_editor_open',{format:'stl',bytes:new Uint8Array(stl).buffer})
const pos=imported.positions.slice(),normals=imported.normals.slice()
let v=0
for(let i=0;i<pos.length/3;i++)if(pos[3*i+2]<pos[3*v+2])v=i
const corner=imported.indices.indexOf(v)
const at=[Math.floor(corner/3),0,0,0]
at[1+corner%3]=1
const dab={...a,hit:[...pos.slice(3*v,3*v+3)],pick:at,mode:1,radius:1.2}
await call('crown_sculpt_begin')
const {errors}=await stream([dab,{...dab,hit:[]},dab],pos,normals)
assert.equal(errors,1)
await call('crown_sculpt_end')
const after=await call('brush_snapshot')
assert.deepEqual(after.positions,pos)
assert.deepEqual(after.normals,normals)
assert.notDeepEqual(pos,imported.positions)
assert.deepEqual((await call('crown_undo')).positions,imported.positions)
assert.deepEqual((await call('crown_redo')).positions,pos)
assert.deepEqual((await call('crown_undo')).positions,imported.positions)
await call('crown_sculpt_begin')
await call('crown_sculpt',dab)
const two=await call('crown_sculpt',dab)
await call('crown_sculpt_end')
assert.deepEqual(two.positions,pos)
await assert.rejects(call('crown_redo'),/没有可重做/)
await call('crown_undo')
await call('crown_reset')
await assert.rejects(call('crown_redo'),/没有可重做/)
console.log('PASS imported STL, rejected middle stamp, batched neighbours, complete stroke undo')
