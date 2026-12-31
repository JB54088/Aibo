import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import init, {make_crown_editor, open_mesh} from '../generated/wasm/aier_core.js'
import {loadAiContacts,neighborFdi} from '../src/features/inspection/aiContacts.ts'
import {reviewCrown,reviewTicket} from '../src/features/inspection/crownReview.ts'

await init({module_or_path:readFileSync(new URL('../generated/wasm/aier_core_bg.wasm',import.meta.url))})

test('FDI adjacency crosses the anterior midline without wrapping distal terminals',()=>{
  for(const [target,m,d] of [[16,15,17],[47,46,48],[11,21,12],[21,11,22],[31,41,32],[41,31,42],[48,47,undefined]])
    assert.deepEqual(neighborFdi(target),[m,d])
  assert.throws(()=>neighborFdi(10))
})

// Open surfaces with consistent winding and no cap. Leave room beyond
// both flanks on the opposing scan so the samples are away from its seam.
function tile(plane,at,reverse=false){
  const p=[],t=[]
  for(let y=0;y<=16;y++)for(let x=0;x<=16;x++){
    const a=x/4-2,b=y/4-2,k=p.length
    p.push(plane==='x'?[at,a,b]:[1.5*a,b,at])
    if(x&&y)for(const tri of [[k-18,k-17,k],[k-18,k,k-1]])t.push(reverse?tri.reverse():tri)
  }
  return {p,t}
}

function ply(...tiles){
  const v=[],f=[]
  for(const {p,t} of tiles){
    for(const face of t)f.push('3 '+face.map(i=>i+v.length).join(' '))
    v.push(...p.map(row=>row.join(' ')))
  }
  return new TextEncoder().encode(['ply','format ascii 1.0','element vertex '+v.length,
    'property float x','property float y','property float z','element face '+f.length,
    'property list uchar int vertex_indices','end_header',...v,...f,''].join('\n'))
}

const req={tooth:16,opposing:1,full:false,occlusal:.1,proximal:-.02,minimum:.5}
const mesial=tile('x',-2),distal=tile('x',2,true)
const file=(n,t)=>({tooth:n,file:new File([ply(t)],'label_'+n+'.ply')})
const target={
  p:[[-1.95,0,0],[-1.85,.10,.10],[-1.95,.20,0],[2.03,0,.1],[1.95,.15,0],[2,.20,.15],[-1.95,2,0]],
  t:[[0,1,2],[3,4,5],[1,2,6]],
}

async function check(segments,run,height=-.30){
  const peers=await loadAiContacts(16,segments,open_mesh)
  const jaw=open_mesh(ply(mesial,distal),'ply'),opposing=open_mesh(ply(tile('z',height)),'ply')
  const crown=open_mesh(ply(target),'ply'),editor=make_crown_editor(crown)
  const review=(args=req,sources=[jaw,opposing])=>reviewCrown(editor,null,sources,1,args,peers)
  try {run(review,editor,jaw,opposing)}
  finally {peers.free(); editor.free(); crown.free(); jaw.free(); opposing.free()}
}

test('registered segments use triangle and ray evidence, reject open boundaries, follow edits and undo',async()=>{
  await check([file(17,distal),file(15,mesial)],(review,e,jaw,opposite)=>{
    const before=review()
    assert.equal(before.flanks[0].source,'segment')
    assert.equal(before.flanks[0].tooth,15)
    assert.equal(before.flanks[0].confidence,'supported')
    assert.equal(before.flanks[1].tooth,17)
    assert(before.flanks[1].crossings>0)
    assert(Math.abs(before.mesial.minimum-.05)<1e-5)
    assert(Math.abs(before.distal.minimum+.03)<1e-5)
    assert(Number.isNaN(before.mesial.values[6]))
    assert.equal(before.mesial.values.length,target.p.length)
    assert.equal(before.flanks[0].valid,3)
    assert(before.opposingEstimate.valid>0)
    assert(Math.abs(before.antagonist-.30)<1e-5)
    assert(before.issues.some(x=>x.includes('局部法向')))
    const ticket=reviewTicket(before)
    assert(!('values' in ticket.mesial) && !('opposingValues' in ticket))
    const v0=before.mesial.values.slice()
    const oldTarget=review({...req,proximal:.05})
    assert(!oldTarget.issues.includes('近中偏离目标'))
    structuredClone(oldTarget,{transfer:[oldTarget.mesial.values.buffer,oldTarget.distal.values.buffer,oldTarget.opposingValues.buffer]})
    assert.deepEqual(review().mesial.values,v0)
    e.sculpt(-1.95,0,0,.03,0,0,.35,1,false).free()
    assert.notDeepEqual(review().mesial.values,v0)
    assert.deepEqual(before.mesial.values,v0)
    e.undo().free()
    assert.deepEqual(review().mesial.values,v0)
    assert.equal(review({...req,tooth:17}).mesial,null)
    assert.equal(review(req,[opposite,jaw]).mesial,null)
    assert.equal(review(req,[jaw]).mesial,null)
  })
})

test('opposing overlap outside the supported band is reported only as a bound',async()=>{
  await check([],review=>{
    const r=review()
    assert.equal(r.antagonist,null)
    assert(r.opposingEstimate.overRange)
    assert.equal(r.opposingEstimate.limit,1.5)
    assert(r.issues.some(x=>x.includes('仅有下界')))
  },1.8)
})

test('remote, duplicate, missing or both-on-one-side segments cannot produce signed evidence',async()=>{
  await check([file(15,tile('x',-8)),file(17,distal),file(17,distal)],review=>{
    const r=review()
    assert.equal(r.mesial,null)
    assert.equal(r.distal,null)
    assert.match(r.flanks[0].reason,/配准/)
    assert.match(r.flanks[1].reason,/多份/)
  })
  await check([file(15,mesial),file(17,mesial)],review=>{
    const r=review()
    assert(r.flanks.every(f=>f.confidence==='unavailable'))
    assert.match(r.flanks[0].reason,/同侧/)
  })
  await check([],review=>{
    const r=review()
    assert.equal(r.mesial,null)
    assert.equal(r.distal,null)
    assert(r.antagonist>0)
  })
})
