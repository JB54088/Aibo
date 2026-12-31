// Opt-in paired PLY regression. Logs aggregate measurements only, with no
// patient identifiers, local paths, point coordinates or mesh output.
import assert from 'node:assert/strict'
import {localMolar} from './local-molar.mjs'
import {defaults} from '../../frontend/src/features/cases/prescription.ts'
import {call} from './worker-harness.mjs'

const {args,tooth,upper,start}=await localMolar()
const inspect=async(plan,d)=>{
  const r=await call('crown_review',{tooth,opposing:upper?1:0,full:true,minimum:+plan.minimum,proximal:+plan.proximal,occlusal:+plan.occlusal,
    guidance:{angle:10,lift:0,reverse:false}})
  console.log({tooth,sec:(Date.now()-start)/1000,faces:d.crownTriangleCount,closed:d.crownClosed,wall:r.wall.failed,
    selfIntersection:!!r.selfIntersection,antagonist:r.antagonist,z:r.staticGap?.min,contact:d.contactReport,residual:r.shadow?.minimum,rim:r.shadow?.rim,issues:r.issues})
  assert(d.crownClosed && !r.selfIntersection && !r.wall.failed)
  assert(r.shadow)
  if(r.shadow.rim!==null && r.shadow.rim<-.0005){
    assert(r.issues.some(s=>s.includes('固定颈缘')))
    assert(r.shadow.point?.every(Number.isFinite))
  }
  const file=await call('export_crown',{format:'stl',revision:r.revision})
  assert.equal(file.length,84+50*d.crownTriangleCount)
}
const d=await call('design_crown',{...args,plan:defaults})
await inspect(defaults,d)
const tip=d.features.find(f=>f.name==='mesiobuccal')?.vertex
assert(tip)
const hit=Array.from(d.crown.positions.slice(3*tip,3*tip+3))
const brush=await call('sculpt_crown',{hit,mode:1,delta:[0,0,upper?-.012:.012],radius:1.35,strength:.3})
assert(brush.canUndo)
const plan={...defaults,occlusal:'0.42'}
const d2=await call('design_crown',{...args,marginPoints:Array.from(d.marginPoints),plan,preserveEdits:true})
assert(d2.transferredSculpt)
await inspect(plan,d2)
const base=await call('undo_sculpt')
assert(!base.canUndo)
assert.equal(d.crownVertexCount-d.innerVertexCount,d2.crownVertexCount-d2.innerVertexCount)
for(let i=3*d2.innerVertexCount;i<base.crownPositions.length;i++){
  const j=i+3*(d.innerVertexCount-d2.innerVertexCount)
  assert(Math.abs((d2.crown.positions[i]-base.crownPositions[i])-(brush.crownPositions[j]-d.crown.positions[j]))<1e-5)
}
console.log('PASS local paired refit')
