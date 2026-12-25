import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import init, { ModelBuilder, demo_jaw, make_crown_editor, make_margin_tracer, merge_mesh, open_mesh } from '../generated/wasm/aier_core.js'
import { preparationSync, applySamplePreparation } from '../src/features/model-builder/preparationSync.ts'
import { continuousSample } from '../src/features/model-builder/geometry/sample.ts'
import { centerOfMargin } from '../src/features/model-builder/casePlan.ts'
import { marginDeviation } from '../src/features/model-builder/geometry/dieRegistration.ts'

await init({module_or_path:readFileSync(new URL('../generated/wasm/aier_core_bg.wasm',import.meta.url))})

const source = mesh => ({ vertexCount:mesh.vertex_count, triangleCount:mesh.triangle_count })
const buffers = mesh => ({ positions:mesh.positions(), indices:mesh.indices() })
const openEdited = (bytes, edit) => ModelBuilder.with_preparation(bytes, 'obj',
  edit.ids, edit.before, edit.after, edit.vertexCount, edit.triangleCount)

function arch(z = 0) {
  // Include a duplicated seam vertex before the grid. IDs must match the
  // crown loader after welding, not the original OBJ rows.
  const lines = ['v -10 -8 '+z, 'v -10 -8 '+z]
  for (let y=-8; y<=8; y++) for (let x=-10; x<=10; x++) {
    if (x!==-10 || y!==-8) lines.push('v '+x+' '+y+' '+(z+Math.max(0,2-Math.hypot(x,y))))
    if (x===-10 || y===-8) continue
    const v = (y+8)*21+x+12
    lines.push('f '+[v-22,v-21,v].join(' '),'f '+[v-22,v,v-1].join(' '))
  }
  return new TextEncoder().encode(lines.join('\n'))
}

test('连续扫描的局部预备体只改对应原颌，打印旋转后逐点核对 STL 和撤销', t => {
  const handles = [], own = m => { handles.push(m); return m }
  t.after(() => handles.reverse().forEach(m=>m.free()))
  const bytes = arch(), other = arch(15)
  const a = own(open_mesh(other,'obj')), b = own(open_mesh(bytes,'obj'))
  const merged = own(merge_mesh(a,b)), scan = buffers(merged)
  const faces = merged.patch_faces(0,0,2,5)
  const part = own(merged.extract_patch(faces))
  const original = buffers(part)
  const editor = own(make_crown_editor(part))
  const edit = own(editor.prepare_brush(0,0,2,1.8,0.5,'add'))
  const sync = result => preparationSync(scan,buffers(result),0,faces,[source(a),source(b)],original.positions)
  const delta = sync(edit)
  assert.equal(delta.source,1)
  assert(delta.ids.length > 1)
  assert(delta.ids.every(id => id < b.vertex_count))
  assert.throws(()=>openEdited(other,delta),/原始坐标/)
  const built = own(openEdited(bytes,delta))
  const report = JSON.parse(built.generate(JSON.stringify({tilt:[3,-2,32],height:8})))
  const data = Buffer.from(built.stl())
  const m = report.toScan
  const printed = []
  for (let i=84; i<data.length; i+=50) for (let k=i+12; k<i+48; k+=12)
    printed.push([0,1,2].map(j=>m[j]*data.readFloatLE(k)+m[j+4]*data.readFloatLE(k+4)+
      m[j+8]*data.readFloatLE(k+8)+m[j+12]))
  const matches = (x,y,z) => printed.some(p=>Math.hypot(p[0]-x,p[1]-y,p[2]-z)<1e-5)
  for (let i=0; i<delta.after.length; i+=3) assert(matches(...delta.after.subarray(i,i+3)))
  assert(matches(5,0,0))
  assert(!matches(0,0,2))
  assert.equal(sync(own(editor.undo())),undefined)
  assert.deepEqual(bytes,arch())
  assert.deepEqual(buffers(merged),scan)
})

test('拒绝拓扑或参考坐标不一致、重复编号、折叠和裁剪丢失的笔刷', t => {
  const bytes = arch(), mesh = open_mesh(bytes,'obj'), scan = buffers(mesh)
  t.after(()=>mesh.free())
  const sync = (part,ref=scan.positions) => preparationSync(scan,part,0,undefined,[source(mesh)],ref)
  const bad = scan.indices.slice()
  bad[3] = bad[4]
  assert.throws(()=>sync({...scan,indices:bad}),/顶点/)
  const old = scan.positions.slice()
  old[0]++
  assert.throws(()=>sync(scan,old),/坐标/)
  const patch = { ...source(mesh), ids:[0],before:[-10,-8,0],after:[-10,-8,0.1] }
  assert.throws(()=>openEdited(bytes,{...patch,after:[-10,-8,NaN]}),/无效/)
  assert.throws(()=>openEdited(bytes,{...patch,after:[-7.5,-8,0]}),/折叠/)
  assert.throws(()=>openEdited(bytes,{...patch,ids:[0,0],before:[...patch.before,...patch.before],
    after:[...patch.after,...patch.after]}),/重复/)
  const job = openEdited(bytes,patch)
  t.after(()=>job.free())
  job.generate('{"trim":0}')
  assert.throws(()=>job.generate('{"trim":1}'),/修整点/)
  assert.throws(()=>job.stl(),/质量检查/)
})

test('内置双颌按连通分片映射，采样前真实修改预备体且不污染原文件', t => {
  const bytes = demo_jaw(26,true), initial = bytes.slice()
  const jaw = open_mesh(bytes,'ply')
  const target = JSON.parse(jaw.analyze_for_tooth(26)).teeth.find(s=>s.fdi===26)
  const prep = jaw.extract_component(target.component)
  const editor = make_crown_editor(prep)
  const edit = editor.prepare_brush(...prep.extreme_vertex(0,0,-1),1.2,0.6,'add')
  t.after(()=>{for (const h of [edit,editor,prep,jaw]) h.free()})
  const delta = preparationSync({...buffers(jaw),labels:jaw.component_labels()},buffers(edit),
    target.component,undefined,[source(jaw)],prep.positions())
  assert(delta.ids.length)
  const next = applySamplePreparation(bytes,delta)
  assert.deepEqual(bytes,initial)
  assert(!Buffer.from(continuousSample(next,true)).equals(continuousSample(initial,true)))
  assert.throws(()=>applySamplePreparation(next,delta),/坐标/)
})

test('上下颌示例在预备体局部细化，复测原始边缘线偏差及接缝', t => {
  for (const code of [26,46]) {
    const upper = code < 30, axis = [0,0,upper ? -1 : 1]
    const handles = [], own = m => { handles.push(m); return m }
    t.after(()=>handles.reverse().forEach(m=>m.free()))
    const raw = demo_jaw(code,upper)
    const scan = own(open_mesh(raw,'ply'))
    const tooth = JSON.parse(scan.analyze_for_tooth(code)).teeth.find(s=>s.fdi===code)
    const prep = own(scan.extract_component(tooth.component))
    const tracer = own(make_margin_tracer(prep))
    const points = own(tracer.propose_margin(...prep.extreme_vertex(...axis),...axis)).points()
    const rim = Array.from({length:points.length/3},(_,i)=>Array.from(points.slice(i*3,i*3+3)))
    const center = centerOfMargin(points)
    const coarse = own(open_mesh(continuousSample(raw,upper),'ply'))
    const fine = own(open_mesh(continuousSample(raw,upper,center),'ply'))
    const error = m => marginDeviation(buffers(m),m.triangle_count,rim)
    assert.ok(error(fine)<0.025 && error(fine)<error(coarse)/3)
    assert.ok(fine.triangle_count < coarse.triangle_count*1.35)
    // Every one-sided edge must be the same external border as before.
    // An unstitched quadtree T junction would create additional open edges.
    function boundary(m) {
      const {positions:p,indices:f} = buffers(m)
      const pending = new Set()
      for (let k=0;k<f.length;k++) {
        const i=f[k], j=f[k%3===2 ? k-2 : k+1]
        if (!pending.delete(j*m.vertex_count+i)) pending.add(i*m.vertex_count+j)
      }
      const at = i => p.slice(3*i,3*i+3).join(',')
      return [...pending].map(e=>at(Math.floor(e/m.vertex_count))+'/'+at(e%m.vertex_count)).sort()
    }
    assert.deepEqual(boundary(fine),boundary(coarse))
  }
})
