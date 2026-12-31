// Opt-in local paired scans. Never persist patient identifiers or geometry.
import assert from 'node:assert/strict'
import {defaults as plan} from '../../frontend/src/features/cases/prescription.ts'
import {reviewTicket} from '../../frontend/src/features/inspection/crownReview.ts'
import {call} from './worker-harness.mjs'
import {localMolar} from './local-molar.mjs'

const {tooth,upper,args,patch,start}=await localMolar()
const options={tooth,opposing:upper?1:0,full:true,minimum:+plan.minimum,proximal:+plan.proximal,
  occlusal:+plan.occlusal,guidance:{angle:10,lift:0,reverse:false}}
const bytes=revision=>call('export_crown',{format:'stl',revision})
async function inspect(design){
  const r=await call('crown_review',options)
  assert(r.closed&&r.complete&&!r.selfIntersection&&!r.wall.failed)
  assert.equal(r.wall.valid,r.wall.total)
  assert.equal(r.flanks.length,2)
  const seen=new Set()
  for(const [slot,f] of r.flanks.entries()){
    const ids=design.flankFaces[slot]
    assert.equal(ids.length,f.faces)
    for(const id of ids){
      assert(id<patch.triangleCount&&!seen.has(id))
      seen.add(id)
    }
    if(f.confidence!=='supported')assert.equal(r[f.side],null)
    if(r[f.side])assert.equal(r[f.side].values.length,r.vertices)
  }
  if(r.shadow?.rim<-.0005)assert(r.issues.some(s=>s.includes('固定颈缘')))
  assert.equal(r.paths.reduce((n,p)=>n+p.samples,0),432)
  for(const p of r.paths){
    assert.equal(p.values.length,r.vertices)
    assert(p.values.subarray(0,design.innerVertexCount).every(Number.isNaN))
    assert.equal(p.affected,p.values.reduce((n,x)=>n+(x<0),0))
    assert(p.affected>=p.negatives)
  }
  assert(!JSON.stringify(reviewTicket(r)).includes('"values"'))
  const stl=await bytes(r.revision)
  assert.equal(stl.length,84+50*r.faces)
  console.log(JSON.stringify({tooth,sec:(Date.now()-start)/1000,faces:r.faces,closed:r.closed,wall:r.wall.failed,
    selfIntersection:!!r.selfIntersection,flanks:r.flanks.map(f=>[f.side,f.faces,f.confidence,r[f.side]?.minimum]),
    antagonist:r.antagonist,z:r.staticGap?.min,residual:r.shadow?.minimum,rim:r.shadow?.rim,
    paths:r.paths.map(p=>[p.motion,p.min,p.affected,p.coverage,p.incompleteAtWorst])}))
  return {r,stl}
}
let design=await call('design_crown',{...args,plan})
let state=await inspect(design)
const input={tooth,plan,gridStep:args.gridStep,revision:state.r.revision,maxTiltDeg:15}
await assert.rejects(call('suggest_rim_axis',{...input,revision:input.revision-1}),/版本/)
await assert.rejects(call('apply_rim_axis',{...input,axis:design.axis}),/候选/)
if(state.r.shadow?.rim<-.0005){
  const p=await call('suggest_rim_axis',input)
  console.log(JSON.stringify({before:p.before,estimate:p.after,tilt:p.tilt,margin:p.marginDepth,tested:p.tested,feasible:p.feasible}))
  assert.deepEqual(await bytes(input.revision),state.stl)
  if(p.axis){
    assert(p.after>p.before&&p.tilt<=15)
    const next=await call('apply_rim_axis',{...input,axis:p.axis})
    assert.deepEqual(next.marginPoints,design.marginPoints)
    await assert.rejects(bytes(input.revision),/重新复核/)
    const check=await inspect(next)
    assert(check.r.shadow.rim!=null&&check.r.shadow.rim>state.r.shadow.rim)
    assert(check.r.shadow.minimum!=null&&check.r.shadow.minimum>=state.r.shadow.minimum)
    if(state.r.antagonist!=null)assert(check.r.antagonist!=null&&check.r.antagonist>=Math.min(state.r.antagonist,+plan.occlusal-.0005)-1e-6)
    for(const side of ['mesial','distal'])if(state.r[side])
      assert(check.r[side]&&check.r[side].minimum>=Math.min(state.r[side].minimum,+plan.proximal-.0005)-1e-6)
    assert(check.r.shadow.sides>=state.r.shadow.sides)
    assert.notDeepEqual(check.stl,state.stl)
    design=next
    state=check
  }
}
if(state.r.paths.some(p=>p.affected)){
  const changed=await call('adapt_dynamic',{...options,passes:3})
  console.log(changed.dynamicStatus)
  assert(changed.canUndo&&changed.undoSteps===1)
  const first=3*design.innerVertexCount
  assert.deepEqual(changed.positions.subarray(0,first),design.crown.positions.subarray(0,first))
  const {r,stl}=await inspect(design)
  assert.notDeepEqual(stl,state.stl)
  assert(r.paths.every((p,i)=>p.coverage>=state.r.paths[i].coverage&&p.affected<=state.r.paths[i].affected))
  assert.deepEqual((await call('crown_undo')).positions,design.crown.positions)
  assert.deepEqual(await bytes(),state.stl)
}
console.log('PASS local flank evidence, protected rim, simulated motion and STL')
