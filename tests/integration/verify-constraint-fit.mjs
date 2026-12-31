// Opt-in regression for the paired lower 47 fixture with a known scan frame.
// Pass POINT (center) and AXIS from the registered scan, in mm. Never log
// source paths, facial geometry or landmark coordinates.
import assert from 'node:assert/strict'
import {readFileSync,readdirSync} from 'node:fs'
import {join} from 'node:path'
import {defaults} from '../../frontend/src/features/cases/prescription.ts'
import {reviewTicket} from '../../frontend/src/features/inspection/crownReview.ts'
import {call} from './worker-harness.mjs'

const dir=process.env.AIBO_PAIR
assert(dir,'Set AIBO_PAIR, POINT and AXIS for the registered 47 regression case')
const vector=key=>{
  const v=process.env[key]?.split(',').map(Number)
  assert(v?.length===3&&v.every(Number.isFinite),'Expected three finite numbers for '+key)
  return v
}
const axis=vector('AXIS'),point=vector('POINT').map((v,j)=>v+axis[j]*2.5)
assert(Math.abs(Math.hypot(...axis)-1)<.001)
const t0=performance.now()
for(const arch of ['UpperJaw','LowerJaw']){
  const names=readdirSync(dir).filter(n=>n.toLowerCase().endsWith(arch.toLowerCase()+'.ply'))
  assert.equal(names.length,1)
  const bytes=readFileSync(join(dir,names[0]))
  await call(arch==='UpperJaw'?'open_mesh':'append_mesh',{bytes,format:'ply'})
}
const component=await call('pick_component',{point})
assert(component>=0)
await call('extract_component',{point,component,radius:9})
const {points}=await call('detect_margin',{seed:point,axis})
const tooth=47
const plan={...defaults,proximal:'-0.08',occlusal:'0.32',cement:'0.03',height:'1.3',
  smooth:'0.5',edge:'0.2',angle:'60',minimum:'0.5'}
const start=performance.now()
const d=await call('design_crown',{tooth,marginPoints:Array.from(points),gridStep:.08,plan})
const generated=performance.now()
const args={tooth,opposing:0,occlusal:+plan.occlusal,guidance:{angle:10,reverse:false,lift:0}}
const review=()=>call('crown_review',{...args,full:true,minimum:+plan.minimum,proximal:+plan.proximal})
const stl=revision=>call('export_crown',{format:'stl',revision})
function inspect(r){
  assert(r.complete&&r.closed&&!r.selfIntersection)
  assert.equal(r.antagonistCrossings,0)
  assert(r.antagonist>=args.occlusal-.0005&&r.staticGap.min>=args.occlusal-.0005)
  assert(!r.wall.failed&&r.wall.valid===r.wall.total&&r.wall.zoned)
  assert(r.shadow.rim>=-.0005)
  assert(Math.abs(r.mesial.minimum-r.target.proximal)<.0005)
  assert.equal(r.distal,null)
  assert.equal(r.flanks[1].status,'low_support')
  assert.equal(r.flanks[1].crossings,0)
  assert.equal(reviewTicket(r).status,'待复核草稿')
  console.log(JSON.stringify({faces:r.faces,wallFailures:r.wall.failed,wallSamples:r.wall.valid,
    mesial:r.mesial.minimum,distal:r.flanks[1].status,antagonist:r.antagonist,z:r.staticGap.min,
    crossingFaces:r.antagonistCrossings,flanks:r.flanks.map(f=>[f.crossings,f.unclassifiedCrossings]),
    motion:r.paths.map(p=>[p.motion,p.min,p.affected,p.coverage]),quality:reviewTicket(r).quality.level}))
}
const r=await review()
inspect(r)
console.log('Elapsed ms for import, build and review',
  [start-t0,generated-start,performance.now()-generated].map(Math.round))
const original=await stl(r.revision)
assert.equal(original.length,84+50*r.faces)
const snapshot=await call('save_crown_draft')
if(process.env.AIBO_CHECK_PATHS){
  let edit
  try { edit=await call('adapt_dynamic',{...args,passes:3}) }
  catch(err){
    assert.match(err.message,/未应用，保留原冠/)
    console.log(err.message)
    assert.deepEqual(await stl(r.revision),original)
  }
  if(edit){
    assert(edit.closed&&edit.canUndo)
    const end=3*d.innerVertexCount
    assert.deepEqual(edit.positions.subarray(0,end),d.crown.positions.subarray(0,end))
    console.log(edit.dynamicStatus)
    const next=await review()
    inspect(next)
    assert(next.paths.every((p,k)=>p.min>=Math.min(0,r.paths[k].min)))
    assert(next.paths.some((p,k)=>p.affected<r.paths[k].affected||p.min>r.paths[k].min))
    assert.deepEqual((await call('crown_undo')).positions,d.crown.positions)
    assert.deepEqual(await stl(),original)
  }
}
const restored=await call('restore_crown_draft',{data:snapshot})
assert.deepEqual(restored.positions,d.crown.positions)
assert.deepEqual(restored.indices,d.crown.indices)
assert.deepEqual(await stl(),original)
console.log('PASS 47 constrained seating, local evidence, face checks, exact STL and draft round trip')
