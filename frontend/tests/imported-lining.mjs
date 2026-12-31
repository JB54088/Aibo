import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import init,{make_crown_editor,open_mesh,restore_crown_draft} from '../generated/wasm/aier_core.js'
import {importedLining} from '../src/features/cases/importedLining.ts'

await init({module_or_path:readFileSync(new URL('../generated/wasm/aier_core_bg.wasm',import.meta.url))})

// Revolve a nested cup: exterior cap, bulging axial surface, short rim,
// inward-sloping wall and flat recess. Tilt the whole fixture away from Z.
function fixture(shift=0) {
  const sides=64, p=[], f=[], line=[], die=[]
  const place=(x,y,z)=>[9+z,10+x,11+y]
  let prev
  for (const [r,z] of [[0,4],[1.1,4],[3.4,4],[3.4,1.5],[3.2,0],[3,0],[2.4,1.5],[2.2,2.5],[0,2.5]]) {
    const ring=[]
    for (let j=0; j<sides; j++) {
      const a=2*Math.PI*j/sides
      const point=place(r*Math.cos(a),r*Math.sin(a),z)
      if (r===3) line.push(...point)
      ring.push(!r && j ? ring[0] : p.length/3)
      if (r || !j) p.push(...point)
    }
    if (prev) for (let j=0; j<sides; j++) {
      const k=(j+1)%sides
      if (ring[j]!==ring[k]) f.push(prev[j],ring[j],ring[k])
      if (prev[j]!==prev[k]) f.push(prev[j],ring[k],prev[k])
    }
    prev=ring
  }
  const innerStart=1+4*sides
  for (let i=innerStart*3; i<p.length; i+=3) die.push(p[i]-.03,p[i+1]+shift,p[i+2])
  function mesh(xyz,faces) {
    const lines=[]
    for(let i=0;i<xyz.length;i+=3) lines.push('v '+xyz.slice(i,i+3).join(' '))
    for(let i=0;i<faces.length;i+=3) lines.push('f '+faces.slice(i,i+3).map(x=>x+1).join(' '))
    return open_mesh(new TextEncoder().encode(lines.join('\n')+'\n'),'obj')
  }
  const source=mesh(p,f)
  const inside=[]
  for(let i=0;i<f.length;i+=3) {
    const face=f.slice(i,i+3)
    if(face.every(v=>v>=innerStart)) inside.push(...face.map(v=>v-innerStart))
  }
  const prep=mesh(die,inside)
  const line3=Float32Array.from(line)
  const crown={positions:Float32Array.from(p),indices:Uint32Array.from(f)}
  return {crown,source,prep,line3,sides,innerStart,
    run:(axis=[1,0,0],line=line3)=>importedLining(crown,prep,line,axis,source),
    free(){source.free();prep.free()}}
}

test('aligned die and closed seam isolate the lining and lock the outer collar without touching the mesh',()=>{
  const x=fixture()
  try {
    const before=structuredClone(x.crown)
    const {inner,rim,innerCount,rimCount,marginError}=x.run()
    assert.equal(innerCount,3*x.sides+1)
    assert.equal(rimCount,x.sides)
    assert(inner.every((v,i)=>v===Number(i>=x.innerStart)))
    assert(rim.every((v,i)=>v===Number(i>=x.innerStart-x.sides && i<x.innerStart)))
    assert(marginError<1e-5)
    const reversed=new Float32Array(x.line3.length)
    for(let i=0;i<x.line3.length;i+=3)reversed.set(x.line3.subarray(i,i+3),x.line3.length-i-3)
    assert.deepEqual(x.run([2,0,0],reversed).inner,inner)
    assert.deepEqual(x.crown,before)
  } finally {x.free()}
})

test('inverted or collapsed axis, displaced loop and chords over the recess cannot bind protection',()=>{
  const x=fixture()
  try {
    assert.throws(()=>x.run([-1,0,0]),/预备体/)
    assert.throws(()=>x.run([0,0,1]),/投影/)
    assert.throws(()=>x.run([0,0,0]),/就位方向/)
    const displaced=x.line3.map((v,i)=>i%3===0 ? v-1 : v)
    assert.throws(()=>x.run(undefined,displaced),/0.35 mm/)
    // Each supplied point individually still touches the mesh.
    const incomplete=x.line3.subarray(0,3*48)
    assert.throws(()=>x.run(undefined,incomplete),/0.35 mm/)
  } finally {x.free()}
})

test('a mismatched die cannot authorize editing even when the crown matches its margin',()=>{
  const x=fixture(5)
  try {assert.throws(()=>x.run(),/预备体/)} finally {x.free()}
})

test('WASM protects the bound intaglio and rim after clearing paint, editing and restoring history',()=>{
  const x=fixture()
  const editor=make_crown_editor(x.source)
  let resumed
  function snapshot() {
    const result=editor.result()
    try { return {positions:result.positions(),indices:result.indices()} }
    finally { result.free() }
  }
  try {
    const original=snapshot()
    const {inner,rim,innerCount}=importedLining(original,x.prep,x.line3,[1,0,0],x.source)
    editor.bind_imported_lining(inner,Float64Array.from(x.line3),[1,0,0],.5,.1)
    const {positions:p,indices:f}=snapshot()
    assert.equal(editor.outer_offset,innerCount)
    assert.equal(f.length,original.indices.length)
    // The Rust editor may reorder vertex IDs but every oriented triangle stays intact.
    const locked=new Uint8Array(p.length/3)
    for (let i=0;i<f.length;i++) {
      const before=original.indices[i]
      locked[f[i]]=inner[before] || rim[before]
      for (let k=0;k<3;k++) assert.equal(p[3*f[i]+k],original.positions[3*before+k])
    }
    editor.invert_sculpt_mask()
    editor.clear_sculpt_mask()
    const add=(x,y,r)=>editor.precision_brush(1,x,y,11,0,0,0,r,.3,[])
    assert.throws(()=>add(11.5,10,.3),/受保护/)
    assert.throws(()=>add(9,13.2,.3),/受保护/)
    // A large radius also covers the cervical seam on this fixture.
    const out=add(11.5,13.4,2.5)
    const edited=out.positions()
    assert(out.closed)
    out.free()
    assert.notDeepEqual(edited,p)
    for (let i=0;i<edited.length;i++) if (locked[Math.floor(i/3)]) assert.equal(edited[i],p[i])
    resumed=restore_crown_draft(editor.crown_draft())
    resumed.restore_case_history(editor.case_history(),editor)
    assert.equal(resumed.outer_offset,innerCount)
    const reverted=resumed.undo()
    assert.deepEqual(reverted.positions(),p)
    reverted.free()
  } finally { resumed?.free();editor.free();x.free() }
})
