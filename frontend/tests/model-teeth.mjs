import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import init, { open_mesh } from '../generated/wasm/aier_core.js'
import { archTeeth, bindTeeth } from '../src/features/model-builder/teeth.ts'
import { reconcileJob } from '../src/features/model-builder/archJob.ts'
import { teethSummary } from '../src/features/model-builder/format.ts'

await init({module_or_path:readFileSync(new URL('../generated/wasm/aier_core_bg.wasm',import.meta.url))})

function label(tooth) {
  const body = ['ply','format ascii 1.0','element vertex 3',
    'property float x','property float y','property float z','element face 1',
    'property list uchar int vertex_indices','end_header',tooth+' 0 0',tooth+' 1 0',tooth+' 0 1','3 0 1 2','']
  return {tooth, file:new File([body.join('\n')],'label_'+tooth+'.ply')}
}
const both = [1,2,3,4].flatMap(q=>Array.from({length:6},(_,i)=>label(q*10+i+1)))
const ids = teeth => teeth.map(t=>t.tooth)
const no = tooth => both.filter(t=>t.tooth!==tooth)

test('print labels require two continuous quadrants and any target on this jaw',()=>{
  assert.equal(archTeeth('upper',16),undefined)
  assert.match(archTeeth('upper',16,[]),/缺少本颌/)
  assert.deepEqual(ids(archTeeth('upper',16,[...both].reverse())),[11,12,13,14,15,16,21,22,23,24,25,26])
  assert.deepEqual(ids(archTeeth('lower',16,[...no(12), label(37), label(38)])),[31,32,33,34,35,36,37,38,41,42,43,44,45,46])
  assert.match(archTeeth('upper',16,no(16)),/目标牙/)
  assert.match(archTeeth('upper',17,both),/目标牙/)
  for(const invalid of [no(11),no(23),no(26),[...both,label(28)],[...both,label(20)],[...both,label(21)]])
    assert.match(archTeeth('upper',16,invalid),/未启用分牙保护/)
  assert.match(archTeeth('upper',16,[...no(11),{tooth:11,file:new File([],'label_11.ply')}]),/无效/)
})

test('arch cache follows per-tooth File identity and reuses the loaded label set on option edits',()=>{
  const file=new File(['jaw'],'upper.ply')
  const job = (labels, height=6) => ({ file, initial:{height}, tooth:16, teeth:archTeeth('upper',16,labels) })
  const a = job(both)
  assert.equal(reconcileJob(a,job([...both].reverse())),a)
  assert.equal(reconcileJob(a,job(no(33))),a)
  assert.equal(reconcileJob(a,job(both,7)).teeth,a.teeth)
  for(const next of [job(no(12)),job([...no(12),label(12)]),job(undefined)]) assert.equal(reconcileJob(a,next),next)
})

test('worker uses original scanner coordinates, cumulative vertex offsets and frees each mesh',async()=>{
  const selected=archTeeth('lower',46,both)
  let freed=0,bound=0
  const open=(...args)=>{
    const mesh=open_mesh(...args)
    const release=mesh.free.bind(mesh)
    mesh.free=()=>{ freed++; release() }
    return mesh
  }
  const builder={bind_teeth(points,ends) {
    bound++
    assert(points instanceof Float32Array && ends instanceof Uint32Array)
    assert.deepEqual([...ends],selected.map((_,i)=>(i+1)*3))
    assert.deepEqual([...points].filter((_,i)=>i%9===0),ids(selected))
  }}
  assert.equal(await bindTeeth(builder,selected,open),undefined)
  assert.equal(bound,1)
  assert.equal(freed,12)
  freed=0
  const broken=selected.slice()
  broken[2]={tooth:33,file:new File(['invalid'],'label_33.ply')}
  assert.match(await bindTeeth(builder,broken,open),/33 号牙分牙读取失败/)
  assert.equal(bound,1)
  assert.equal(freed,2)
  const reject={bind_teeth(){throw Error('原始坐标不匹配')}}
  assert.match(await bindTeeth(reject,selected,open),/原始坐标不匹配.*未启用分牙保护/)
  assert.equal(freed,14)
})

test('report distinguishes matched labels from retained scan area and requests operator review',()=>{
  assert.equal(teethSummary({}),undefined)
  const summary=teethSummary({labeledTeeth:12,labeledPoints:150,unmatchedPoints:8,retained:.725,gingivalBand:1.2})
  assert.match(summary,/12 颗分牙.*142\/150.*1\.20 mm.*72\.5%.*复核/)
  assert.doesNotMatch(summary,/已验证|已通过/)
})
