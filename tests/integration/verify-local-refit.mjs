// Opt-in paired PLY regression. Logs aggregate measurements only, with no
// patient identifiers, local paths, point coordinates or mesh output.
import assert from 'node:assert/strict'
import {readFileSync,readdirSync} from 'node:fs'
import {join} from 'node:path'
import {defaults} from '../../frontend/src/lib/prescription.ts'
import {call} from './worker-harness.mjs'

const dir=process.env.AIBO_PAIR
const tooth=Number(process.env.AIBO_TOOTH)
assert(dir && Number.isInteger(tooth) && tooth%10>=6 && tooth%10<=8 && tooth>=16 && tooth<=48,'Set AIBO_PAIR and a molar AIBO_TOOTH')
const upper=tooth<30
const axis=[0,0,upper?-1:1]
const start=Date.now()
for(const arch of ['UpperJaw','LowerJaw']){
  const files=readdirSync(dir).filter(n=>n.toLowerCase().endsWith(arch.toLowerCase()+'.ply'))
  assert.equal(files.length,1)
  await call(arch==='UpperJaw'?'open_mesh':'append_mesh',{bytes:readFileSync(join(dir,files[0])),format:'ply'})
}
const point=process.env.AIBO_PICK?.split(',').map(Number)
if(point)assert(point.length===3 && point.every(Number.isFinite))
let prep=await call('locate_preparation',{tooth,point})
if(!prep&&point){
  const component=await call('pick_component',{point})
  assert(component>=0)
  prep={component,point}
}
assert(prep,'Could not locate preparation automatically. Supply an independently verified AIBO_PICK in mm.')
await call('extract_component',{...prep,radius:9})
const {points}=await call('detect_margin',{seed:prep.point,axis})
const opt=await call('optimize_axis',{axis,points,maxTiltDeg:15})
assert(opt.after?.overhang && opt.after.overhang.depth<=opt.after.marginLimit && !opt.after.obstructions.length)
await call('set_axis',{axis:opt.axis})
const args={tooth,marginPoints:Array.from(points),gridStep:.08}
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
