import assert from 'node:assert/strict'
import {call} from './worker-harness.mjs'
import {defaults} from '../../frontend/src/features/cases/prescription.ts'
const tooth=16, axis=[0,0,-1]
const [upper,lower]=await call('demo_arch',{tooth})
await call('open_mesh',{format:'ply',bytes:upper})
await call('append_mesh',{format:'ply',bytes:lower})
const target=JSON.parse(await call('analyze_dentition',{tooth})).teeth.find(t=>t.fdi===tooth)
await call('extract_component',{component:target.component})
const seed=await call('extreme_vertex',{axis})
await call('set_axis',{axis})
const {points}=await call('detect_margin',{seed,axis})
const design=await call('design_crown',{tooth,marginPoints:[...points],plan:defaults,gridStep:.08})
const args={tooth,opposing:1,occlusal:.34,guidance:{angle:0,reverse:false,lift:0}}
const review=()=>call('crown_review',{...args,full:true,minimum:.50,proximal:-.04})
const before=await review()
console.log("before",before.paths.map(p=>[p.motion,p.min,p.negatives]))
const bytes=revision=>call('export_crown',{format:'stl',revision})
const original=await bytes(before.revision)
await assert.rejects(call('adapt_dynamic',{...args,passes:4}),/运动参数/)
assert.deepEqual(await bytes(before.revision),original)
assert(before.paths.every(p=>p.values.length===before.vertices&&p.point?.every(Number.isFinite)))
await assert.rejects(call('adapt_dynamic',{...args,guidance:{...args.guidance,lift:.1}}),/归零/)
assert.deepEqual(await bytes(before.revision),original)
const initial=design.crown.positions
const maxReduction=(positions,limit)=>{
  let max=0
  for(let j=0;j<positions.length;j+=3){
    assert.equal(positions[j],initial[j])
    assert.equal(positions[j+1],initial[j+1])
    const dz=positions[j+2]-initial[j+2]
    assert(dz>=0&&dz<=limit+1e-5)
    max=Math.max(max,dz)
  }
  return max
}
const change=await call('adapt_dynamic',args)
console.log(change.dynamicStatus)
assert(change.closed&&change.canUndo&&change.undoSteps===1)
assert.notDeepEqual(change.positions,initial)
assert(maxReduction(change.positions,.35)>0)
assert.deepEqual(change.positions.subarray(0,3*design.innerVertexCount),initial.subarray(0,3*design.innerVertexCount))
await assert.rejects(bytes(before.revision),/重新复核/)
const after=await review()
assert(after.complete&&after.closed&&!after.selfIntersection&&after.wall.failed===0)
assert(after.paths.every((p,i)=>p.min>=Math.min(before.paths[i].min,0)))
assert(after.paths.some((p,i)=>before.paths[i].min<0&&p.min>before.paths[i].min))
assert.notDeepEqual(await bytes(after.revision),original)
assert.deepEqual((await call('crown_undo')).positions,initial)
assert.deepEqual(await bytes(),original)
const fine=await call('adapt_dynamic',{...args,passes:3})
console.log(fine.dynamicStatus)
assert(fine.closed&&fine.canUndo&&fine.undoSteps===1)
assert.deepEqual(fine.positions.subarray(0,3*design.innerVertexCount),initial.subarray(0,3*design.innerVertexCount))
assert(maxReduction(fine.positions,.70)>.35)
const refined=await review()
assert(refined.complete&&refined.closed&&!refined.selfIntersection&&refined.wall.failed===0)
assert(refined.paths.every((p,i)=>p.min>=Math.min(after.paths[i].min,0)&&p.coverage>=after.paths[i].coverage))
assert(refined.paths.some((p,i)=>p.affected<after.paths[i].affected))
for(const side of ['mesial','distal'])if(before[side])
  assert(Math.abs(refined[side].minimum-before[side].minimum)<.0005)
if(before.shadow?.minimum!=null)assert(refined.shadow.minimum>=Math.min(before.shadow.minimum,0))
assert.notDeepEqual(await bytes(refined.revision),original)
assert.deepEqual((await call('crown_undo')).positions,initial)
assert.deepEqual(await bytes(),original)
console.log('PASS single and iterative synthetic relief, cumulative depth, wall, lift rejection, revision, exact undo')
