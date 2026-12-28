// Production Worker/WASM. All lengths are in millimetres. No patient data.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { call } from './worker-harness.mjs'

const open = (format,bytes) => call('crown_editor_open',{format,bytes})
const save = () => call('export_crown',{format:'stl'})
const pos = (p,i) => [p[3*i],p[3*i+1],p[3*i+2]]
const add = (a,b) => a.map((v,i)=>v+b[i])
const sub = (a,b) => a.map((v,i)=>v-b[i])
const mul = (a,t) => a.map(v=>v*t)
const length = a => Math.hypot(...a)
const dot = (a,b) => a.reduce((s,v,i)=>s+v*b[i],0)
const cross = ([x,y,z],[a,b,c]) => [y*c-z*b,z*a-x*c,x*b-y*a]
const near = (a,b,eps=1e-6) => assert(length(sub(a,b))<eps,a+' vs '+b)
const zAxis=[0,0,1], zero=[0,0,0]
const radius=2.4, core=.36

// Closed analytic relief with four cusps, a transverse ridge and a central fossa.
// Alternating diagonals avoid privileging one particular direction of drag.
function specimen(thin=false) {
  const n=73, bottom=n*n, rows=[]
  function height(x,y) {
    if(thin) return .1
    const peak=(x0,y0,u,v)=>Math.exp(-(((x-x0)/u)**2+((y-y0)/v)**2))
    return 2+.85*peak(-1.5,1.5,.9,.82)+.72*peak(1.5,1.5,.82,.95)
      +.64*peak(-1.5,-1.5,.79,.96)+.7*peak(1.5,-1.5,.94,.88)
      +.42*peak(0,-1.5,2,.52)-.28*peak(0,0,.92,.78)
  }
  for(const top of [true,false]) for(let y=-36;y<=36;y++) for(let x=-36;x<=36;x++) {
    rows.push('v '+[x/8,y/8,top?height(x/8,y/8):0].join(' '))
  }
  const face=(a,b,c)=>rows.push('f '+[a+1,b+1,c+1].join(' '))
  const double=(a,b,c)=>{face(a,b,c);face(a+bottom,c+bottom,b+bottom)}
  const wall=(a,b)=>{face(a,a+bottom,b+bottom);face(a,b+bottom,b)}
  for(let j=0;j<n-1;j++) for(let i=0;i<n-1;i++) {
    const a=j*n+i,b=a+1,c=a+n+1,d=a+n
    if((i+j)%2) { double(a,b,d);double(b,c,d) }
    else { double(a,b,c);double(a,c,d) }
    if(!i) wall(d,a)
    if(!j) wall(a,b)
    if(i===n-2) wall(b,c)
    if(j===n-2) wall(c,d)
  }
  return new TextEncoder().encode(rows.join('\n')+'\n')
}

function anchor(mesh,x,y) {
  const k=mesh.positions.findIndex((v,i,p)=>i%3===0 && v===x && p[i+1]===y && p[i+2]>0)
  assert(k>=0)
  return pickVertex(mesh,k/3)
}
function pickVertex(mesh,index) {
  const corner=mesh.indices.indexOf(index)
  assert(corner>=0)
  const pick=[Math.floor(corner/3),0,0,0]
  pick[1+corner%3]=1
  return {hit:pos(mesh.positions,index),pick}
}
const arap=(kind,amount=0,axis=zAxis)=>({kind,amount,axis,core,final:true})
async function stroke(at,steps) {
  await call('crown_sculpt_begin')
  let result
  try {
    for(const step of steps) {
      result=await call('crown_sculpt',{...at,mode:0,delta:zero,radius,strength:1,...step})
      assert(result.closed && result.canUndo)
      assert.equal(result.undoSteps,1)
    }
  } finally { await call('crown_sculpt_end') }
  return result.positions
}
async function undo(mesh) {
  const restored=await call('crown_undo')
  assert.equal(restored.undoSteps,0)
  assert.deepEqual(restored.positions,mesh.positions)
  assert.deepEqual(restored.normals,mesh.normals)
}

// Independent shortest paths on the original mesh. Measure the same edges
// before and after each tool, including free vertices outside the handle.
function patch(mesh,at) {
  const {indices,positions:p}=mesh
  const graph=Array.from({length:p.length/3},()=>new Set())
  for(let k=0;k<indices.length;k+=3) for(let j=0;j<3;j++) {
    const a=indices[k+j],b=indices[k+(j+1)%3]
    graph[a].add(b);graph[b].add(a)
  }
  const seed=indices[3*at.pick[0]+at.pick.slice(1).indexOf(1)]
  const queue=[seed],dist=new Float64Array(graph.length).fill(Infinity)
  dist[seed]=0
  for(let i=0;i<queue.length;i++) {
    const a=queue[i]
    for(const b of graph[a]) {
      const d=dist[a]+length(sub(pos(p,a),pos(p,b)))
      if(d<radius && d<dist[b]) {
        dist[b]=d
        queue.push(b)
      }
    }
  }
  const edges=[]
  for(let a=0;a<graph.length;a++) for(const b of graph[a]) {
    if(a<b && Math.min(dist[a],dist[b])<radius) {
      edges.push({a,b,d:Math.max(dist[a],dist[b]),rest:length(sub(pos(p,a),pos(p,b)))})
    }
  }
  return {seed,dist,edges}
}
function strain(edges,q) {
  const rms=subset=>{
    assert(subset.length>20)
    const squared=subset.map(({a,b,rest})=>(length(sub(pos(q,a),pos(q,b)))/rest-1)**2)
    return 100*Math.sqrt(squared.reduce((a,b)=>a+b)/squared.length)
  }
  const inside=({d})=>d<=core*radius
  return {
    handle:rms(edges.filter(inside)),
    transition:rms(edges.filter(e=>!inside(e))),
    overall:rms(edges),
  }
}

function check(mesh,patch,q,transform) {
  const {indices,positions:p}=mesh
  assert.equal(q.length,p.length)
  near(pos(q,patch.seed),transform(pos(p,patch.seed)))
  let transition=0
  for(let i=0;i<patch.dist.length;i++) {
    const d=patch.dist[i], a=pos(p,i),b=pos(q,i)
    if(d>=radius || a[2]===0) assert.deepEqual(b,a,'outside region or underside moved')
    else if(d<=core*radius) near(b,transform(a))
    else if(length(sub(b,a))>1e-5) transition++
  }
  assert(transition>20,'the transition must participate in the solve')
  for(let k=0;k<indices.length;k+=3) {
    const [i,j,l]=indices.subarray(k,k+3)
    const normal=v=>cross(sub(pos(v,j),pos(v,i)),sub(pos(v,l),pos(v,i)))
    assert(dot(normal(p),normal(q))>0,'flipped or degenerate triangle '+k/3)
  }
}

const mesh=await open('obj',specimen())
assert(mesh.closed)
const center=anchor(mesh,0,0)
const tilted=[0,.6,.8]
for(const [name,at,delta,operation] of [
  ['cusp',anchor(mesh,-1.5,1.5),[.14,0,0],arap('translate')],
  ['ridge',anchor(mesh,0,-1.5),[0,.12,.04],arap('translate')],
  ['occlusal',center,mul(tilted,.13),arap('occlusal',.13,tilted)],
]) {
  const zone=patch(mesh,at)
  const legacy=await stroke(at,[{delta}])
  near(pos(legacy,zone.seed),add(at.hit,delta))
  await undo(mesh)
  const q=await stroke(at,[{arap:operation,delta:name==='occlusal'?zero:delta}])
  check(mesh,zone,q,a=>add(a,delta))
  const before=strain(zone.edges,legacy),after=strain(zone.edges,q)
  assert(after.handle<before.handle,'expected smaller strain at '+name)
  assert(after.handle<.001,'rigid translation distorted the handle')
  assert(after.transition<before.transition,'strain displaced into transition at '+name)
  assert(after.overall<before.overall,'expected lower local strain at '+name)
  if(name==='cusp') {
    // A translated falloff mask alone cannot produce this transverse adjustment.
    const transverse=zone.dist.some((d,i)=>d>core*radius && d<radius &&
      Math.hypot(q[3*i+1]-mesh.positions[3*i+1],q[3*i+2]-mesh.positions[3*i+2])>1e-5)
    assert(transverse)
  }
  console.log('PASS equal movement, edge RMS strain (%)',name,{before,after})
  await undo(mesh)
}

const zone=patch(mesh,center)
const t=.09, c=Math.cos(t), s=Math.sin(t)
const rotated=await stroke(center,[{arap:arap('rotate',t)}])
check(mesh,zone,rotated,a=>{
  const [x,y,z]=sub(a,center.hit)
  return add(center.hit,[c*x-s*y,s*x+c*y,z])
})
await undo(mesh)
const scaled=await stroke(center,[{arap:arap('scale',Math.log(1.08))}])
check(mesh,zone,scaled,a=>add(center.hit,mul(sub(a,center.hit),1.08)))
await undo(mesh)
console.log('PASS rotation and scaling around the picked origin')

const delta=[.08,-.04,.12]
const single=await stroke(center,[{delta,arap:arap('translate')}])
await undo(mesh)
for(const weights of [[.1,.35,.3,.25],[.1,.35,.3,.25,0],[1,0]]) {
  const split=await stroke(center,weights.map((w,i)=>({
    delta:mul(delta,w),arap:{...arap('translate'),final:i===weights.length-1},
  })))
  for(let i=0;i<single.length;i++) assert(Math.abs(single[i]-split[i])<1e-6,'path dependence at '+i)
  await undo(mesh)
}
console.log('PASS identical final solve under irregular sampling, zero-delta release and one-stroke undo')

// An invalid cumulative displacement midway through a stroke must not advance
// the cache. A subsequent legal step must start from the last accepted pose.
const next=(delta,final)=>call('crown_sculpt',{
  ...center,mode:0,delta,radius,strength:1,arap:{...arap('translate'),final},
})
await call('crown_sculpt_begin')
try {
  await next(mul(delta,.5),false)
  const prior=await save()
  await assert.rejects(next([4,0,0],false),/过大|位移/)
  assert.deepEqual(await save(),prior)
  const after=await next(mul(delta,.5),true)
  assert.equal(after.undoSteps,1)
  const repeated=await next(zero,true)
  assert.equal(repeated.undoSteps,1)
  assert.deepEqual(repeated.positions,after.positions)
  for(let i=0;i<single.length;i++) assert(Math.abs(single[i]-after.positions[i])<1e-6)
} finally { await call('crown_sculpt_end') }
await undo(mesh)
console.log('PASS interrupted stroke resumes from the accepted pose')

const thin=await open('obj',specimen(true))
const at=anchor(thin,0,0)
const initial=await save()
for(const [step,reason] of [
  [{arap:arap('rotate',.1,zero)},/轴|方向/],
  [{delta:[5,0,0],arap:arap('translate')},/参数|过大|位移/],
  [{arap:arap('scale',Math.log(2))},/过大|比例|缩放/],
]) {
  await assert.rejects(stroke(at,[step]),reason)
  assert.deepEqual(await save(),initial)
  await assert.rejects(call('crown_undo'),/撤销/)
}
// A downward target below the opposing sheet must be rejected or safely limited.
let limited
try { limited=await stroke(at,[{delta:[0,0,-.2],arap:arap('translate')}]) }
catch(e) { assert.match(e.message,/自交|折叠|碰撞|干涉|穿透/) }
if(limited) {
  for(let i=2;i<limited.length;i+=3)
    if(thin.positions[i]===0) assert.equal(limited[i],0)
    else assert(limited[i]>0)
  await save()
  await undo(thin)
}
assert.deepEqual(await save(),initial)
console.log('PASS invalid control rollback and opposing-sheet collision guard')

const crown=await open('stl',readFileSync(new URL('../../fixtures/crown-16.stl',import.meta.url)))
let tip=0
for(let i=1;i<crown.vertexCount;i++) if(crown.positions[3*i+2]>crown.positions[3*tip+2]) tip=i
const edited=await stroke(pickVertex(crown,tip),[{
  delta:[0,0,.025],radius:1.6,arap:arap('translate'),
}])
assert(edited[3*tip+2]>crown.positions[3*tip+2])
const bytes=await save()
await undo(crown)
const reload=await open('stl',bytes)
assert(reload.closed && reload.triangleCount===crown.triangleCount)
for(let i=0;i<reload.indices.length;i++) for(let j=0;j<3;j++)
  assert.equal(reload.positions[3*reload.indices[i]+j],edited[3*crown.indices[i]+j])
console.log('PASS FDI 16 simulated crown, STL oriented corners after reload',crown.triangleCount)
