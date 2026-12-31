// Exercise the exact bundled worker, including vertex indexing after a topology edit.
import assert from 'node:assert/strict'
import { call } from './worker-harness.mjs'
import { defaults } from '../../frontend/src/features/cases/prescription.ts'

const save = () => call('save_crown_draft')
const stl = () => call('export_crown',{format:'stl'})
const mask = (op, args={}) => call('crown_mask',{op,...args})
const restore = data => call('restore_crown_draft',{data})
const atVertex = (m,v) => {
  const corner=m.indices.indexOf(v)
  assert(corner>=0)
  const pick=[Math.floor(corner/3),0,0,0]
  pick[corner%3+1]=1
  return {hit:[...m.positions.slice(v*3,v*3+3)],pick}
}

// A closed thin diamond with a deliberately poor top diagonal. The lower
// sheet cannot participate in a top stroke even though it's close in space.
const rows=[]
for(const z of [1,0])for(const [x,y] of [[-1,0],[1,0],[0,.3],[0,-.3]])rows.push('v '+[x,y,z].join(' '))
for(const t of [[1,2,3],[2,1,4],[5,7,6],[6,8,5]])rows.push('f '+t.join(' '))
for(const [a,b] of [[2,3],[3,1],[1,4],[4,2]]) {
  rows.push('f '+[a,a+4,b+4].join(' '),'f '+[a,b+4,b].join(' '))
}
const m=await call('crown_editor_open',{format:'obj',bytes:new TextEncoder().encode(rows.join('\n')+'\n')})
const patch={hit:[0,0,1],pick:[0,.5,.5,0],radius:3}
assert(m.closed)
const paint = new Float32Array(m.vertexCount)
paint[m.indices[0]]=1
await mask('set',{weights:paint})
await assert.rejects(call('refine_patch',patch),/没有可安全优化/)
assert.deepEqual(await mask('get'),paint)
await mask('clear')
const fixed=await call('refine_patch',patch)
assert(fixed.closed && fixed.undoSteps===1)
assert.notDeepEqual(fixed.indices,m.indices)
assert.deepEqual(fixed.positions,m.positions)
assert.deepEqual((await call('crown_undo')).indices,m.indices)
const again=await call('refine_patch',patch)
const stored=await save()
assert.deepEqual((await restore(stored)).indices,again.indices)
const broken=stored.slice()
broken[40]^=1
await assert.rejects(restore(broken),/草稿/)
assert.deepEqual(await save(),stored)
console.log('PASS quality flip, protected patch refusal, undo, saved indices, atomic rejection of damaged draft')

// Start from paired synthetic jaws. Do not rely on an STL template to
// identify the inner wall. Keep the generated partition through reopening.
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
const crown=design.crown, original=crown.positions, offset=design.innerVertexCount
assert(offset>0 && design.crownClosed)
let tip=offset
for(let i=offset;i<original.length/3;i++)if(original[3*i+2]<original[3*tip+2])tip=i
const dab={...atVertex(crown,tip),radius:1.6,strength:.6,delta:[0,0,0]}
const before=await stl()
const lock=await mask('paint',{...dab,strength:1})
assert.equal(lock[tip],1)
assert(!lock.slice(0,offset).some(Boolean))
// A picked triangle can straddle the feathered boundary. Every locked
// vertex must stay put even when the adjacent unpainted area moves.
const partial=await call('sculpt_crown',{...dab,mode:2,radius:2.4})
for(let i=0;i<lock.length;i++) if(lock[i]===1)
  assert.deepEqual(partial.crownPositions.slice(3*i,3*i+3),original.slice(3*i,3*i+3))
assert.deepEqual((await call('undo_sculpt')).crownPositions,original)
await mask('undo')
await mask('invert')
await assert.rejects(call('sculpt_crown',{...dab,mode:2}),/保护|颈缘|位移|壁厚|锁定/)
assert.deepEqual(await stl(),before)
await mask('undo')
await call('sculpt_begin_stroke')
const add=await call('sculpt_crown',{...dab,mode:1})
const smooth=await call('sculpt_crown',{...dab,mode:5})
await call('sculpt_end_stroke')
assert.notDeepEqual(add.crownPositions,original)
assert.notDeepEqual(smooth.crownPositions,add.crownPositions)
assert.deepEqual(smooth.crownPositions.slice(0,offset*3),original.slice(0,offset*3))
assert.deepEqual((await call('undo_sculpt')).crownPositions,original)
const move=await call('sculpt_crown',{...dab,radius:3.2,mode:6,delta:[.04,0,0]})
assert.notDeepEqual(move.crownPositions,original)
await call('undo_sculpt')
await call('sculpt_begin_stroke')
let split
for(let i=0;i<4;i++) split=await call('sculpt_crown',{...dab,radius:3.2,mode:6,delta:[.01,0,0]})
await call('sculpt_end_stroke')
const gap = move.crownPositions.reduce((d,x,i)=>Math.max(d,Math.abs(x-split.crownPositions[i])),0)
assert(gap < 0.00001,'RBF split-stroke drift in mm '+gap)
console.log('PASS grouped RBF material points, maximum split-stroke difference in mm',gap)
const finalMask=await mask('paint',{...dab,strength:1})
const data=await save()
const file=await stl()
assert.notDeepEqual(file,before)
const resume=await restore(data)
assert.equal(resume.outerOffset,offset)
assert.deepEqual(resume.positions,split.crownPositions)
assert.deepEqual(resume.indices,crown.indices)
assert.deepEqual(await mask('get'),finalMask)
assert.deepEqual(await stl(),file)
assert.deepEqual(await save(),data)
await mask('clear')
const later=await call('crown_sculpt',{...dab,mode:1})
assert.notDeepEqual(later.positions,resume.positions)
assert.deepEqual(later.positions.slice(0,offset*3),original.slice(0,offset*3))
assert.deepEqual((await call('crown_undo')).positions,resume.positions)
const againStl=await call('crown_editor_open',{format:'stl',bytes:file})
assert(againStl.closed)
assert.equal(againStl.triangleCount,resume.triangleCount)
for(let k=0;k<againStl.indices.length;k++) for(let i=0;i<3;i++) {
  assert.equal(againStl.positions[3*againStl.indices[k]+i],resume.positions[3*resume.indices[k]+i])
}
console.log('PASS generated 16, paint, protected rejection, feature smoothing, RBF, inner wall, draft restore and all STL corners',offset,resume.triangleCount)
