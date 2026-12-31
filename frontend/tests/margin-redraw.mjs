import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { marginHandles, moveMarginAt } from '../src/features/margin-editor/margin.ts'
import { finalizeRedraw, redrawMargin, validateRedraw } from '../src/features/margin-editor/marginRedraw.ts'
import init, { demo_jaw, make_margin_tracer, open_mesh } from '../generated/wasm/aier_core.js'

const z=[0,0,1]
const n=240
const point=(i,delta=0)=>{
  const a=i*2*Math.PI/n
  return [(4+delta)*Math.cos(a),(4+delta)*Math.sin(a),0.2*Math.cos(2*a)]
}
const ring=Float32Array.from(Array.from({length:n},(_,i)=>point(i)).flat())
const at=(p,i)=>Array.from(p.slice(3*i,3*i+3))
const arc=(start,count,step=1)=>Array.from({length:count},(_,j)=>
  point(start+step*(j+1),0.34*Math.sin(2*Math.PI*(j+1)/count)))

test('按手绘轨迹保留双向起伏，跨越首尾接缝时不移动未描画部分',()=>{
  const before=ring.slice()
  for (const sign of [1,-1]) {
    const start=sign===1 ? 222 : 18
    const path=arc(start,36,sign)
    const next=redrawMargin(ring,start,path,z)
    validateRedraw(ring,next,z)
    assert.equal(next.length,ring.length)
    for(let i=18;i<=222;i++) assert.deepEqual(at(next,i),at(before,i))
    const offset=i=>Math.hypot(...at(next,(i+n)%n).slice(0,2))-4
    assert.ok(offset(-9*sign)>0.29)
    assert.ok(offset(9*sign)<-0.29)
  }
  assert.deepEqual(ring,before)
})

test('稀疏和密集事件描画同一条折线应得到相同的结果',()=>{
  const start=5
  const sparse=arc(start,14,4)
  const dense=sparse.flatMap((p,i)=>{
    const prev=i?sparse[i-1]:at(ring,start)
    return Array.from({length:10},(_,j)=>p.map((v,k)=>prev[k]+(v-prev[k])*(j+1)/10))
  })
  const a=redrawMargin(ring,start,sparse,z)
  const b=redrawMargin(ring,start,dense.flatMap(p=>[p,p]),z)
  validateRedraw(ring,a,z)
  assert.ok(a.every((v,i)=>Math.abs(v-b[i])<1e-6))
  const distances=Array.from({length:56},(_,i)=>
    Math.hypot(...at(a,start+i).map((v,k)=>v-at(a,start+i+1)[k])))
  assert.ok(Math.max(...distances)/Math.min(...distances)<1.08)
})

test('沿线重描结束在旧轮廓外时局部接回，短距离径向手势保持原有推拉',()=>{
  const path=Array.from({length:20},(_,i)=>point(21+i,(i+1)*0.016))
  const next=redrawMargin(ring,20,path,z)
  validateRedraw(ring,next,z)
  assert.ok(Math.hypot(...at(next,40).slice(0,2))>4.25)
  assert.deepEqual(at(next,48),at(ring,48))
  const push=point(20,0.21)
  assert.deepEqual(redrawMargin(ring,20,[push],z),moveMarginAt(ring,marginHandles(n),20,push,'line'))
  assert.equal(redrawMargin(ring,20,[at(ring,20)],z),ring)
})

test('自由笔保留跨过原线的轨迹，支持正反向半圈、大弧和整圈，不会用较短的补弧代替',()=>{
  for (const sign of [-1,1]) for (const count of [120,178,231,240]) {
    const start=193
    const atIndex=i=>(start+i*sign+n)%n
    const path=arc(start,count,sign)
    const next=redrawMargin(ring,start,path,z,atIndex(count))
    validateRedraw(ring,next,z)
    assert.deepEqual(at(next,start),at(ring,start))
    for (let i=count;i<n;i++) assert.deepEqual(at(next,atIndex(i)),at(ring,atIndex(i)))
    const radius=i=>Math.hypot(...at(next,atIndex(Math.round(count*i))).slice(0,2))
    assert.ok(radius(.25)>4.29)
    assert.ok(radius(.75)<3.71)
  }
  assert.throws(()=>redrawMargin(ring,0,arc(0,n+20),z),/整圈/)
  assert.throws(()=>redrawMargin(ring,0,arc(0,40),z,n),/落点/)
})

test('未碰到原线时平滑接到附近的可见落点，剩余短弧逐点不变',()=>{
  for (const sign of [-1,1]) for (const count of [49,n-5,n-1,n]) {
    const start=sign===1?2:n-2
    const index=i=>(start+sign*i+n)%n
    const path=Array.from({length:count},(_,j)=>point(index(j+1),sign*.43*Math.min(1,(j+1)/10)))
    const next=redrawMargin(ring,start,path,z,index(count))
    validateRedraw(ring,next,z)
    for (let i=count;i<=n;i++) assert.deepEqual(at(next,index(i)),at(ring,index(i)))
    const radius=i=>Math.hypot(...at(next,index(i)).slice(0,2))
    assert.ok((radius(count-15)-4)*sign>.35,'preserve pencil away from the join')
    assert.ok(Math.abs(radius(count-1)-4)<.10,'blend before reaching the old boundary')
    if(count>n-6){
      assert.deepEqual(redrawMargin(ring,start,path,z),next)
      assert.throws(()=>redrawMargin(ring,start,path,z,null),/无法安全接线/)
    }
  }
})

test('双向略过起点时裁掉重叠尾段，过远或多圈仍不允许自动闭合',()=>{
  for (const sign of [-1,1]) {
    const start=3
    const trace=arc(start,n,sign)
    const overshoot=[...trace,...Array.from({length:5},(_,i)=>point(start+sign*(i+1),.04))]
    const result=redrawMargin(ring,start,overshoot,z,(start+sign*5+n)%n)
    validateRedraw(ring,result,z)
    assert.deepEqual(result,redrawMargin(ring,start,trace,z))
    assert.throws(()=>redrawMargin(ring,start,overshoot,z,null),/重复描画/)
    const distant=trace.map((q,i)=>i<n-12?q:point(start+sign*(i+1),(i-n+13)*.09))
    assert.throws(()=>redrawMargin(ring,start,distant,z,start),/无法安全接线/)
  }
})

test('拒绝跳到另一侧、非有限命中点、局部塌陷及新增交叉，旧异常不阻断另一侧重描',()=>{
  assert.throws(()=>redrawMargin(ring,0,[point(n/2)],z),/跨越/)
  assert.throws(()=>redrawMargin(ring,0,[[NaN,0,0]],z),/牙面/)
  assert.throws(()=>redrawMargin(ring,0,[...arc(0,40),...arc(40,40,-1)],z),/折返/)
  const folded=ring.slice()
  folded.set(at(ring,11),30)
  assert.throws(()=>validateRedraw(ring,folded,z),/重合点|折返/)
  const crossing=Float32Array.of(0,0,0, 1,0,0, 1,1,0, 0,1,0)
  const crossed=Float32Array.of(0,0,0, 1,1,0, 1,0,0, 0,1,0)
  assert.throws(()=>validateRedraw(crossing,crossed,z),/交叉|折返/)
  const next=redrawMargin(folded,118,arc(118,36),z)
  validateRedraw(folded,next,z)
})

test('贴面时局部重合会沿原投射轨迹重新分布一次，保留端点和原有安全检查',async()=>{
  const sampled=ring.slice()
  const duplicate=point(0,0.02)
  for (const i of [n-1,0,1]) sampled.set(duplicate,i*3)
  const calls=[]
  const project=async p=>{calls.push(p);return p.slice()}
  assert.equal(await finalizeRedraw(ring,ring,z,project),ring)
  assert.equal(calls.length,0)
  const fixed=await finalizeRedraw(ring,sampled,z,project)
  assert.equal(calls.length,1)
  assert.deepEqual(fixed.slice(6,-3),ring.slice(6,-3))
  assert.notDeepEqual(at(fixed,n-1),at(fixed,0))
  assert.notDeepEqual(at(fixed,1),at(fixed,0))
  await assert.rejects(finalizeRedraw(ring,sampled,z,async()=>sampled),/重合点/)
  await assert.rejects(finalizeRedraw(ring,sampled,z,async()=>{throw Error('投射失败')}),/投射失败/)
  const collapse=ring.slice()
  for(let i=5;i<18;i++) collapse.set(duplicate,i*3)
  await assert.rejects(finalizeRedraw(ring,collapse,z,project),/跳跃|折返/)
  assert.equal(calls.length,1)
})

test('上下颌合成网格经 DentCraft BVH 贴面后，重描弧处于牙面并保留其余顶点',async()=>{
  await init({module_or_path:readFileSync(new URL('../generated/wasm/aier_core_bg.wasm',import.meta.url))})
  for(const code of [26,46]) {
    const upper=code===26
    const jaw=open_mesh(demo_jaw(code,upper),'ply')
    const selected=JSON.parse(jaw.analyze_for_tooth(code)).teeth.find(t=>t.fdi===code)
    const prep=jaw.extract_component(selected.component)
    const tracer=make_margin_tracer(prep)
    const axis=[0,0,upper?-1:1]
    const margin=tracer.propose_margin(...prep.extreme_vertex(...axis),...axis)
    const p=margin.points()
    const count=p.length/3
    const start=count-10
    const path=Array.from({length:30},(_,i)=>{
      const q=at(p,(start+i+1)%count)
      q[0]+=0.19*Math.sin(Math.PI*(i+1)/30)
      return q
    })
    const next=redrawMargin(p,start,path,axis)
    const project=async curve=>tracer.project_margin_edit(new Float64Array(p),new Float64Array(curve))
    const projected=await finalizeRedraw(p,await project(next),axis,project)
    assert.notDeepEqual(projected,p)
    for(let i=0;i<count;i++) {
      if (i>=20 && i<=start) assert.deepEqual(at(projected,i),at(p,i))
      else assert.ok(tracer.surface_distance(...at(projected,i))<1e-5)
    }
    for(const obj of [margin,tracer,prep,jaw]) obj.free()
  }
})
