import test from 'node:test'
import assert from 'node:assert/strict'
import { calculationKey, crownGeometryKey, defaults, fields } from '../src/features/cases/prescription.ts'
import { CoreClient } from '../src/services/coreClient.ts'

test('only groove and model options leave the effective crown geometry key unchanged', () => {
  const plan = {...defaults, process:'切削'}
  for (const field of fields) {
    const key = field.key
    const value = field.options?.find(s => s !== plan[key]) ?? String(field.range?.[1] ?? 'other')
    const next = {...plan, [key]:value}
    const groove = ['groove', 'width', 'gingival', 'top'].includes(key)
    assert.equal(crownGeometryKey(next) === crownGeometryKey(plan), !!field.modelOnly || groove, key)
    if (groove) assert.notEqual(calculationKey(next), calculationKey(plan))
  }
  assert.notEqual(crownGeometryKey({...plan, groove:'否', minimum:'0.6'}), crownGeometryKey(plan))
})

test('placement replay folds only acknowledged groove updates into the fitted design', async t => {
  const requests = []
  const original = globalThis.Worker
  t.after(() => {
    if (original) globalThis.Worker = original
    else delete globalThis.Worker
  })
  const template = new Float64Array([26, 3, 0.123456789])
  // Exercise the real client replay queue. Geometry is checked by the production Worker test.
  globalThis.Worker = class {
    postMessage({id, method, args}) {
      requests.push(structuredClone({method,args}))
      const data = args?.plan?.width === '0'
        ? {id, ok:false, error:'invalid width'}
        : {id, ok:true, result:method, fittedTemplate:method === 'design_crown' ? template : undefined}
      queueMicrotask(() => this.onmessage({data}))
    }
    terminate() {}
  }
  const client = new CoreClient()
  t.after(() => client.dispose())
  await client.call('design_crown', { tooth:26, plan:defaults })
  await client.call('transform_crown', { resetFirst:false })
  const plan = {...defaults,width:'0.42'}
  await client.call('update_groove', { tooth:26, plan })
  plan.width = '0.55'
  await assert.rejects(client.call('update_groove',{ tooth:26, plan:{...defaults, width:'0'} }), /invalid width/)
  requests.length = 0
  await client.place({resetFirst:true}, () => {})
  assert.deepEqual(requests.map(r => r.method), ['design_crown'])
  assert.equal(requests[0].args.plan.width, '0.42')
  assert.deepEqual(requests[0].args.fittedTemplate, template)
})

test('placement replays only the committed rim axis and exact template, without stale proposals',async t=>{
  const original=globalThis.Worker, calls=[]
  t.after(()=>{
    if(original)globalThis.Worker=original
    else delete globalThis.Worker
  })
  const template=Float64Array.of(1.123456789)
  globalThis.Worker=class {
    postMessage({id,method,args}){
      calls.push([method,args])
      const ok=method!=='apply_rim_axis'||args.revision===3
      const result={axis:[0,.1,-.995],marginPoints:Float32Array.of(1,2,3)}
      queueMicrotask(()=>this.onmessage({data:{id,ok,result,error:'stale',fittedTemplate:template}}))
    }
    terminate(){}
  }
  const client=new CoreClient()
  t.after(()=>client.dispose())
  await client.call('design_crown',{tooth:26,plan:defaults})
  await client.call('suggest_rim_axis',{revision:3})
  await assert.rejects(client.call('apply_rim_axis',{revision:2}),/stale/)
  const accepted=await client.call('apply_rim_axis',{revision:3,tooth:26,plan:defaults,gridStep:.08})
  accepted.axis.fill(0)
  accepted.marginPoints.fill(0)
  calls.length=0
  await client.place({resetFirst:true},()=>{})
  assert.deepEqual(calls.map(([method])=>method),['design_crown','set_axis','design_crown'])
  assert.deepEqual(calls[1][1].axis,[0,.1,-.995])
  assert.deepEqual(calls[2][1],{tooth:26,plan:defaults,gridStep:.08,marginPoints:[1,2,3],fittedTemplate:template})
})

test('restore a prior rim only if the previous design replays exactly, including topology',async t=>{
  const original=globalThis.Worker
  t.after(()=>{if(original)globalThis.Worker=original;else delete globalThis.Worker})
  const workers=[]
  const expected={crown:{positions:Float32Array.of(0,0,1),indices:Uint32Array.of(0,1,2)},
    axis:[0,0,1],marginPoints:Float32Array.of(1,2,3)}
  let mismatch=false
  globalThis.Worker=class {
    constructor(){workers.push(this)}
    postMessage({id}){
      const result=structuredClone(expected)
      if(mismatch)result.crown.indices.reverse()
      queueMicrotask(()=>this.onmessage({data:{id,ok:true,result}}))
    }
    terminate(){this.stopped=true}
  }
  const client=new CoreClient()
  t.after(()=>client.dispose())
  const restore=()=>client.place({resetFirst:true},()=>{},undefined,expected)
  await client.call('design_crown',{tooth:26,plan:defaults})
  await assert.rejects(restore(),/原就位记录/)
  await client.call('apply_rim_axis',{revision:1,tooth:26,plan:defaults,gridStep:.08})
  mismatch=true
  await assert.rejects(restore(),/已保留当前冠/)
  assert(!workers[0].stopped&&workers[1].stopped)
  mismatch=false
  assert.deepEqual(await restore(),expected)
  assert(workers[0].stopped)
  await assert.rejects(restore(),/原就位记录/)
})

test('replaying a confirmed placement keeps the transform before its parameter refit',async t=>{
  const original=globalThis.Worker, calls=[]
  t.after(()=>{
    if(original)globalThis.Worker=original
    else delete globalThis.Worker
  })
  globalThis.Worker=class {
    postMessage({id,method,args}){
      calls.push([method,args?.preserveEdits])
      queueMicrotask(()=>this.onmessage({data:{id,ok:true,result:method}}))
    }
    terminate(){}
  }
  const client=new CoreClient()
  t.after(()=>client.dispose())
  await client.call('design_crown',{plan:defaults})
  await client.call('transform_crown',{tx:.1})
  await client.call('design_crown',{preserveEdits:true,plan:{...defaults,occlusal:'0.48'}})
  calls.length=0
  await client.place({tx:.2},()=>{})
  assert.deepEqual(calls,[['design_crown',undefined],['transform_crown',undefined],
    ['design_crown',true],['transform_crown',undefined]])
  calls.length=0
  await client.place({resetFirst:true},()=>{})
  assert(calls.every(([method])=>method==='design_crown'))
})

test('placement transfers paint only when the replacement keeps vertex IDs, otherwise the old editor survives', async t => {
  const original = globalThis.Worker
  const workers = []
  t.after(() => {
    if (original) globalThis.Worker = original
    else delete globalThis.Worker
  })
  const indices = new Uint32Array([0,1,2])
  const weights = new Float32Array([0,.5,1])
  globalThis.Worker = class {
    constructor() { workers.push(this) }
    postMessage({id,method,args}) {
      if (method === 'crown_mask') this.paint = args.weights
      const result = {crown:{positions:new Float32Array(9),indices}}
      queueMicrotask(() => this.onmessage({data:{id,ok:true,result}}))
    }
    terminate() { this.closed=true }
  }
  const client = new CoreClient()
  t.after(()=>client.dispose())
  await client.call('design_crown',{tooth:16,plan:defaults})
  const replace = indices => client.place({resetFirst:true},()=>{},{weights,indices})
  await assert.rejects(replace(new Uint32Array([1,0,2])),/保留原冠/)
  assert.equal(workers[1].closed,true)
  assert(!workers[0].closed)
  await replace(indices)
  assert.equal(workers[0].closed,true)
  assert.deepEqual(workers[2].paint,weights)
})
