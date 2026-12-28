// Production Worker + release WASM, without browser drawing or postMessage scheduling.
// Run separately on the old build with --legacy for its two available imported tools.
import assert from 'node:assert/strict'
import { call } from './worker-harness.mjs'

function specimen(cols, bands) {
  // A closed, indexed ellipsoid with a corrugated occlusal surface, in mm.
  const n = cols*bands+2, faces = cols*bands*2
  const head = new TextEncoder().encode([
    'ply','format binary_little_endian 1.0','element vertex '+n,
    'property float x','property float y','property float z','element face '+faces,
    'property list uchar int vertex_indices','end_header','',
  ].join('\n'))
  const bytes = new ArrayBuffer(head.length+12*n+13*faces)
  new Uint8Array(bytes).set(head)
  const v = new DataView(bytes)
  let k = head.length
  const point = (x,y,z) => {
    for(const c of [x,y,z+.23*Math.cos(x*1.6)*Math.sin(y*1.3)]) {
      v.setFloat32(k,c,true)
      k+=4
    }
  }
  point(0,0,4)
  for(let j=1;j<=bands;j++) for(let i=0;i<cols;i++) {
    const a=2*Math.PI*i/cols, b=Math.PI*j/(bands+1)
    point(5*Math.cos(a)*Math.sin(b),4.5*Math.sin(a)*Math.sin(b),4*Math.cos(b))
  }
  point(0,0,-4)
  const tri = (a,b,c) => {
    v.setUint8(k++,3)
    for (const id of [a,b,c]) {v.setUint32(k,id,true); k+=4}
  }
  for(let j=0;j<bands;j++) for(let i=0;i<cols;i++) {
    const a=1+j*cols+i, b=1+j*cols+(i+1)%cols
    if(!j) tri(0,a,b)
    if(j===bands-1) tri(a,n-1,b)
    else {tri(a,a+cols,b);tri(b,a+cols,b+cols)}
  }
  assert.equal(k,bytes.byteLength)
  return {bytes,faces}
}
const stats = values => {
  const sorted = values.slice().sort((a,b)=>a-b)
  return [values.reduce((a,b)=>a+b)/values.length, sorted[Math.ceil(values.length*.95)-1]].map(v=>+v.toFixed(2))
}
const legacy = process.argv.includes('--legacy')
const names = ['drag','add','remove','smooth','flatten']
const runs = 24
for (const [cols,bands] of [[250,200],[400,250],[500,500]]) {
  const {bytes,faces}=specimen(cols,bands)
  const start=performance.now()
  const original=await call('crown_editor_open',{bytes,format:'ply'})
  assert.equal(original.triangleCount,faces)
  assert(original.closed)
  console.log('open',faces,Math.round(performance.now()-start),'ms')
  for (const mode of legacy ? [0,3] : [0,3,1,2,4]) {
    const times=[], wasm=[]
    if (!legacy) {
      const prep=performance.now()
      await call('warm_sculpt_index')
      if (!mode) console.log('prepare',faces,Math.round(performance.now()-prep),'ms')
    }
    await call('crown_sculpt_begin')
    let previous=original.positions
    for(let i=-3;i<runs;i++) {
      const t=(i+3)*.035-.46
      const args={mode,smooth:mode===3,hit:[5*Math.cos(t),4.5*Math.sin(t),0],
        radius:.85,strength:.3,delta:[.012,0,0]}
      const begin=performance.now()
      const edit=await call('crown_sculpt',args)
      const ms=performance.now()-begin
      assert(edit.canUndo && edit.positions.some((n,j)=>n!==previous[j]),'inactive brush '+mode)
      previous=edit.positions
      if(i>=0) {times.push(ms);wasm.push(edit.elapsedMs)}
      if(i===-3 && !mode) console.log('first dab',faces,Math.round(ms),'ms')
    }
    await call('crown_sculpt_end')
    console.log(JSON.stringify({faces,tool:names[mode],runs,worker:stats(times),wasm:stats(wasm)}))
    assert.deepEqual((await call('crown_undo')).positions,original.positions)
  }
}
