// Production Worker/WASM regression. No browser, patient files or generated assets.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { StrokeSampler, strokeSpacing } from '../../frontend/src/viewer/StrokeSampler.ts'
import { call } from './worker-harness.mjs'

const {Vector2} = createRequire(new URL('../../frontend/package.json',import.meta.url))('three')

const open = (format,bytes) => call('crown_editor_open',{format,bytes})
const save = () => call('export_crown',{format:'stl'})
const dab = (mode,options={}) => call('crown_sculpt',{
  mode,hit:[0,0,.125],delta:[0,0,0],radius:1,strength:1,
  hardness:.5,falloff:'gaussian',...options,
})
const near = (a,b,tol=1e-6) => assert(Math.abs(a-b)<tol, a+' != '+b)

// Closed, non-uniformly tessellated slab with a very close reverse-facing
// sheet. Both sides are reachable via edges inside a large brush radius.
function slab(peak=0) {
  const x = [-1.25,-.84,-.5,-.21,0,.32,.5,.92,1.25]
  const n=x.length, count=n*n, rows=[]
  for(const z of [.125,0]) for(const v of x) for(const u of x)
    rows.push('v '+[u,v,z && !u && !v ? z+peak : z].join(' '))
  const tri = (a,b,c) => rows.push('f '+[a+1,b+1,c+1].join(' '))
  const wall = (a,b) => {tri(a,b+count,b);tri(a,a+count,b+count)}
  for(let j=0;j<n-1;j++) for(let i=0;i<n-1;i++) {
    const a=j*n+i, b=a+1, c=b+n, d=a+n
    tri(a,b,c); tri(a,c,d)
    tri(a+count,c+count,b+count); tri(a+count,d+count,c+count)
    if(!j) wall(a,b)
    if(i===n-2) wall(b,c)
    if(j===n-2) wall(c,d)
    if(!i) wall(d,a)
  }
  return new TextEncoder().encode(rows.join('\n')+'\n')
}

// Compare all incremental normals to a fresh area-weighted reconstruction,
// including unchanged vertices immediately outside the active region.
function checkNormals({positions:p,normals},indices) {
  const sum = new Float64Array(p.length)
  for(let i=0;i<indices.length;i+=3) {
    const a=3*indices[i], b=3*indices[i+1], c=3*indices[i+2]
    const x=p[b]-p[a], y=p[b+1]-p[a+1], z=p[b+2]-p[a+2]
    const u=p[c]-p[a], v=p[c+1]-p[a+1], w=p[c+2]-p[a+2]
    for(const k of [a,b,c]) {
      sum[k]+=y*w-z*v
      sum[k+1]+=z*u-x*w
      sum[k+2]+=x*v-y*u
    }
  }
  for(let i=0;i<p.length;i+=3) {
    const len=Math.hypot(sum[i],sum[i+1],sum[i+2])
    for(let j=0;j<3;j++) near(normals[i+j],sum[i+j]/len,2e-6)
  }
}

const flat = await open('obj',slab())
assert(flat.closed)
const {positions:p,indices} = flat
const vertex = (x,y=0) => {
  const k=p.findIndex((v,i)=>i%3===0 && v===Math.fround(x) && p[i+1]===Math.fround(y) && p[i+2]===.125)
  assert(k>=0)
  return k/3
}
const center=vertex(0), peakZ=3*center+2
const corner=indices.indexOf(center)
const pick=[Math.floor(corner/3),0,0,0]
pick[1+corner%3]=1
const rise = (edit,x=0) => edit.positions[3*vertex(x)+2]-.125
const restore = async () => {
  const original=await call('crown_undo')
  assert.deepEqual(original.positions,p)
  assert.deepEqual(original.normals,flat.normals)
  assert.equal(original.undoSteps,0)
}

for(const [falloff,target] of [['gaussian',Math.exp(-.5)],['smoothstep',.5]]) {
  const add=await dab(1,{falloff})
  near(rise(add),.055)
  // Two edge paths with different spacings but the same length.
  for(const x of [-.5,.5]) near(rise(add,x),.055*target)
  checkNormals(add,indices)
  await restore()
  const soft=await dab(1,{falloff,hardness:0})
  assert(rise(soft,.5)>0 && rise(soft,.5)<rise(add,.5))
  await restore()
  const hard=await dab(1,{falloff,hardness:1})
  assert(rise(hard,.5)>rise(add,.5))
  near(rise(hard,.5),rise(hard))
  await restore()
}
const cut=await dab(2,{strength:.4})
near(rise(cut),-.055*.4)
checkNormals(cut,indices)
await restore()
// This cell has a SW-NE diagonal. Its NW vertex lies 0.383 mm from
// the hit in space but requires two edges of total length 0.53 mm.
const diagonalZ=3*vertex(-.21,.32)+2
const short=await dab(1,{radius:.5})
assert.equal(short.positions[diagonalZ],p[diagonalZ])
await restore()
const long=await dab(1)
near(long.positions[diagonalZ]-.125,.055*Math.exp(-2*.53**2))
await restore()
console.log('PASS irregular edges, Gaussian and Smoothstep, hardness, add/remove and incremental normals')

// The original cursor XYZ can already be closer to the opposite sheet by
// the time the Worker runs. Follow the actual hit triangle and barycentrics.
const pinned=await dab(1,{pick,hit:[0,0,.001],radius:4,strength:.3})
near(rise(pinned),.055*.3)
for(let i=0;i<p.length;i+=3) if(p[i+2]===0)
  assert.deepEqual(pinned.positions.subarray(i,i+3),p.subarray(i,i+3))
checkNormals(pinned,indices)
await restore()

const initialSTL=await save()
for(const bad of [{hardness:1.1},{falloff:'unsupported'},{pick:[0,1.1,-.1,0]}])
  await assert.rejects(dab(1,bad),/硬度|衰减|命中/)
assert.deepEqual(await save(),initialSTL)
for(const [delta,error] of [[[.6,0,0],/折叠/],[[0,0,-.2],/网格自交/]]) {
  await assert.rejects(dab(0,{delta,radius:.3}),error)
  assert.deepEqual(await save(),initialSTL)
  await assert.rejects(call('crown_undo'),/撤销/)
  const retry=await dab(2,{strength:.4})
  assert.deepEqual(retry.positions,cut.positions)
  assert.deepEqual(retry.normals,cut.normals)
  await restore()
}
console.log('PASS face anchoring, back-face protection and exact rollback of rejected dabs')

// Replay one path with one large event or irregular substeps. Test the final
// geometry and history, not just the number of samples in the event stream.
async function replay(times) {
  const radius=.65
  const at=t=>new Vector2(-.52+1.06*t,.067)
  const samples=[at(0)]
  const sampler=new StrokeSampler(samples[0],new Vector2(1,1),strokeSpacing(radius))
  for(const t of times) sampler.append(at(t),point=>samples.push(point))
  assert.equal(samples.length,1+Math.floor(1.06/strokeSpacing(radius)))
  await call('crown_sculpt_begin')
  let result
  for(const {x,y} of samples)
    result=await dab(1,{hit:[x,y,.125],strength:.1,radius})
  await call('crown_sculpt_end')
  assert.equal(result.undoSteps,1)
  assert(rise(result)>.005)
  checkNormals(result,indices)
  await restore()
  return result.positions
}
const sparse=await replay([1])
const dense=await replay(Array.from({length:60},(_,i)=>((i+1)/60)**2))
for(let i=0;i<dense.length;i++) near(dense[i],sparse[i])
console.log('PASS sparse and irregular event paths yield equivalent edits and one undo')

const hill=await open('obj',slab(.04))
for(const mode of [3,4]) {
  const edit=await dab(mode,{hit:[0,0,.165],strength:.65})
  assert(edit.positions[peakZ]>.125 && edit.positions[peakZ]<hill.positions[peakZ])
  checkNormals(edit,hill.indices)
  assert.deepEqual((await call('crown_undo')).positions,hill.positions)
}
console.log('PASS Taubin and fitted-plane flatten both reduce an isolated peak')

// STL welds equal coordinates, so compare every oriented triangle corner
// rather than requiring identical vertex numbering after reimport.
const crown=await open('stl',readFileSync(new URL('../../fixtures/crown-16.stl',import.meta.url)))
let tip=0
for(let k=3;k<crown.positions.length;k+=3)
  if(crown.positions[k+2]>crown.positions[tip+2]) tip=k
const stroke=async () => {
  await call('crown_sculpt_begin')
  const hit=Array.from(crown.positions.slice(tip,tip+3))
  const first=await dab(0,{hit,delta:[0,0,.006]})
  const second=await dab(0,{hit,delta:[0,0,.006]})
  await call('crown_sculpt_end')
  assert(second.positions[tip+2]>first.positions[tip+2] && first.positions[tip+2]>hit[2])
  assert.equal(second.undoSteps,1)
  return second
}
const edited=await stroke()
assert.deepEqual((await call('crown_undo')).positions,crown.positions)
assert.deepEqual((await stroke()).positions,edited.positions)
const bytes=await save()
assert.equal(bytes.length,84+50*crown.triangleCount)
const loaded=await open('stl',bytes)
assert(loaded.closed && loaded.triangleCount===crown.triangleCount)
for(let i=0;i<loaded.indices.length;i++) for(let k=0;k<3;k++)
  assert.equal(loaded.positions[3*loaded.indices[i]+k],edited.positions[3*crown.indices[i]+k])
console.log('PASS imported FDI 16, grouped undo, deterministic replay and STL round-trip',loaded.triangleCount)
