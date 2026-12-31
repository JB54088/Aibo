import test from 'node:test'
import assert from 'node:assert/strict'
import {prepareInsertion,clearPath} from '../src/features/margin-editor/preparationAxis.ts'
import {CoreClient} from '../src/services/coreClient.ts'

const axis=[0,0,-1],points=new Float32Array([0,0,0,1,0,0,0,1,0])
const improved=[Math.sin(.1),0,-Math.cos(.1)]
const blocked={regionFaces:42,axis,overhang:{depth:.33},obstructions:new Float32Array([1,2,3])}
const clear={regionFaces:42,axis:improved,overhang:{depth:.003},obstructions:new Float32Array()}
async function survey({initial=blocked,automatic=true,proposed=clear,recheck=clear,expire=0}={}){
  const events=[]
  const client={async call(method,args){
    events.push(method)
    if(method==='set_axis')return args.axis
    assert.equal(args.points,points)
    if(method==='optimize_axis'){
      assert.equal(args.maxTiltDeg,15)
      return {after:proposed,axis:proposed.axis}
    }
    assert.equal(method,'analyze_axis')
    return events.length===1?initial:recheck
  }}
  const result=await prepareInsertion(client,axis,points,automatic,()=>events.length!==expire)
  return {events,result}
}
test('automatic direction must pass a separate survey on the same margin',async()=>{
  const {result,events}=await survey()
  assert.deepEqual(events,['analyze_axis','optimize_axis','analyze_axis','set_axis'])
  assert(clearPath(result.report))
  assert(result.tilt>5 && result.tilt<6)
  assert(result.applied)
})
test('manual and safe axes, failed or stale checks never change direction',async()=>{
  for(const opts of [{automatic:false},{initial:clear},{initial:{...blocked,overhang:null}},
    {proposed:blocked},{proposed:{...clear,axis:[1,0,0]}},{recheck:blocked},
    {recheck:{...clear,regionFaces:0}},{recheck:{...clear,axis}},
    {expire:1},{expire:2},{expire:3}]){
    const {result,events}=await survey(opts)
    assert(!events.includes('set_axis'))
    if(opts.expire)assert.equal(result,undefined)
    else if(opts.initial===clear)assert(clearPath(result.report))
    else assert(!clearPath(result.report))
  }
})
test('a failed core worker rejects the active and later commands instead of hanging',async t=>{
  const old=globalThis.Worker
  t.after(()=>{if(old)globalThis.Worker=old;else delete globalThis.Worker})
  let worker
  globalThis.Worker=class { constructor(){worker=this} postMessage(){} terminate(){} }
  for(const event of ['onerror','onmessageerror']){
    const client=new CoreClient()
    const pending=client.call('version')
    worker[event]({})
    await assert.rejects(pending,/工作台/)
    await assert.rejects(client.call('ping'),/工作台/)
    client.dispose()
  }
})
