// Opt in to a local scan via AIBO_PAIR and AIBO_TOOTH. No case files are persisted.
import assert from 'node:assert/strict'
import {call} from './worker-harness.mjs'
import {localMolar} from './local-molar.mjs'
import {defaults} from '../../frontend/src/features/cases/prescription.ts'
import {sliceReference,sliceSurface} from '../../frontend/src/features/inspection/sectionMeasure.ts'

async function demo(){
  const tooth=16,axis=[0,0,-1]
  const [upper,lower]=await call('demo_arch',{tooth})
  await call('open_mesh',{format:'ply',bytes:upper})
  await call('append_mesh',{format:'ply',bytes:lower})
  const target=JSON.parse(await call('analyze_dentition',{tooth})).teeth.find(t=>t.fdi===tooth)
  await call('extract_component',{component:target.component})
  const seed=await call('extreme_vertex',{axis})
  await call('set_axis',{axis})
  const {points}=await call('detect_margin',{seed,axis})
  return {args:{tooth,marginPoints:[...points],gridStep:.08},tooth,upper:true}
}
const {args,tooth,upper}=await (process.env.AIBO_PAIR?localMolar():demo())
const design=await call('design_crown',{...args,plan:defaults})
assert(design.crownClosed)
const shell=async(plan=defaults)=>{
  const data=await call('save_crown_draft')
  const t=performance.now()
  const r=await call('build_minimum_shell',{data})
  const ms=Math.round(performance.now()-t)
  const flagged=r.faceErrors.filter(e=>e>.02).length
  console.log({tooth,ms,wall:r.minWall,faces:r.indices.length/3,flagged,max:r.maxError,rms:r.rmsError,usableRms:r.usableRms,warning:r.warning})
  assert.equal(r.minWall,+plan.minimum)
  assert.equal(r.minOcclusal,+plan.minimum)
  assert.equal(r.marginThickness,+plan.edge)
  assert(r.positions.length>300&&r.indices.length>300&&r.margin.length>=9)
  assert(r.positions.every(Number.isFinite)&&r.normals.every(Number.isFinite)&&r.margin.every(Number.isFinite))
  assert.equal(r.positions.length,r.normals.length)
  assert(r.indices.every(i=>i*3<r.positions.length))
  assert.equal(r.faceErrors.length,r.indices.length/3)
  assert(r.faceErrors.every(e=>e>=0&&e<=r.maxError+1e-6))
  assert.equal(r.uncertainFaces,flagged)
  const usable=r.faceErrors.length-flagged
  assert(usable>0 && r.faceErrors.every((d,i)=>(i<usable)===(d<=.02)))
  const rms=Math.sqrt(r.faceErrors.slice(0,usable).reduce((s,v)=>s+v*v,0)/usable)
  assert(rms<.01&&Math.abs(rms-r.usableRms)<1e-9)
  assert(r.maxError>=r.rmsError && r.rmsError>=0)
  if(r.rmsError>=.01)assert(flagged>0&&r.warning,'a globally inaccurate surface must identify unreliable faces')
  if(r.maxError>.02)assert(flagged>0&&r.warning)
  return r
}
const review=()=>call('crown_review',{tooth,opposing:upper?1:0,full:true,minimum:+defaults.minimum,
  proximal:+defaults.proximal,occlusal:+defaults.occlusal,guidance:{angle:10,lift:0,reverse:false}})
const {revision}=await review()
const stl=()=>call('export_crown',{format:'stl',revision})
const original=await stl()
const r=await shell()
const origin=[0,1,2].map(j=>r.margin.reduce((s,v,i)=>s+(i%3===j?v:0),0)*3/r.margin.length)
for(const normal of [[0,1,0],[1,0,0],[.6,.8,0]]){
  const plane={origin,normal,prep:true,opposing:upper?1:0}
  const lines=await call('crown_section',plane)
  const cap=sliceSurface(r,plane)
  const {minimum,uncertain}=sliceReference(r,plane)
  assert.equal(minimum.length+uncertain.length,cap.length)
  assert(minimum.length>0)
  for(const line of [lines.crown,lines.inner,lines.outer,lines.prep,cap]){
    assert(line.length>6&&line.length%6===0)
    for(let i=0;i<line.length;i+=3)assert(Math.abs(normal.reduce((s,n,j)=>s+n*(line[i+j]-origin[j]),0))<1e-4)
  }
  assert(lines.opposing instanceof Float32Array)
  assert.deepEqual(lines.crown,sliceSurface(design.crown,plane))
}
assert.deepEqual(await stl(),original)
await assert.rejects(call('build_minimum_shell',{data:new Uint8Array(4)}))
assert.deepEqual(await stl(),original)
const tip=design.features.find(f=>f.name==='mesiobuccal').vertex
const hit=[...design.crown.positions.slice(3*tip,3*tip+3)]
const brush=await call('sculpt_crown',{hit,mode:1,delta:[0,0,upper?-.012:.012],radius:1.35,strength:.3})
assert(brush.canUndo)
const stable=await shell()
assert.deepEqual(stable.positions,r.positions)
const check=await call('crown_section',{origin:hit,normal:[1,0,0],prep:false})
assert.deepEqual(check.crown,sliceSurface({positions:brush.crownPositions,indices:design.crown.indices},{origin:hit,normal:[1,0,0]}))
const plan={...defaults,minimum:'0.60'}
await call('design_crown',{...args,marginPoints:Array.from(design.marginPoints),plan})
const thicker=await shell(plan)
assert.notDeepEqual(thicker.positions,r.positions)
const opened=await call('crown_editor_open',{bytes:original,format:'stl'})
assert(opened.outerOffset>0)
await shell()
const raw=original.slice()
raw.fill(0,0,80)
const unlabelled=await call('crown_editor_open',{bytes:raw,format:'stl'})
assert(!unlabelled.outerOffset)
await assert.rejects(call('build_minimum_shell',{data:await call('save_crown_draft')}),/内冠分区/)
console.log('PASS independent reference, oblique sections, STL identity, edit stability, prescription change')
