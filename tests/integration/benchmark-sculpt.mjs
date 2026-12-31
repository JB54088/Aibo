// Production Worker + release WASM, without browser drawing or postMessage scheduling.
// Run separately on the old build with --legacy for its two available imported tools.
// node tests/integration/benchmark-sculpt.mjs --arap [--smoke] [--defaults | --compare-radius]
// Timing pairs are [mean, nearest-rank P95] in ms. Smoke checks one stroke per case.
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
async function benchmarkArap(mesh, smoke) {
  // Use the outer equator to avoid polar oversampling and keep a fixed physical radius.
  const p=mesh.positions
  let k=0
  for(let i=3;i<p.length;i+=3) if(p[i]>p[k]) k=i
  const corner=mesh.indices.indexOf(k/3)
  assert(corner>=0)
  const pick=[Math.floor(corner/3),0,0,0]
  pick[1+corner%3]=1
  if(process.argv.includes('--compare-radius')){
    // Compare identical small translation gestures, including guard checks
    // and patch packing. The final full snapshot is timed separately.
    const runs=smoke?1:20
    for(const radius of [1.6,2.4]){
      const arap={kind:'translate',axis:[0,0,1],core:.32,amount:0,final:false}
      const preview={hit:Array.from(p.subarray(k,k+3)),pick,mode:0,radius,strength:.6,delta:[.012,0,0],arap}
      const release={...preview,delta:[0,0,0],arap:{...arap,final:true}}
      const times={first:[],reuse:[],final:[],snapshot:[]}
      for(let i=smoke?0:-1;i<runs;i++){
        await call('warm_sculpt_index')
        for(const stage of ['first','reuse','final']){
          const start=performance.now()
          const batch=await call('brush_stream',{begin:stage==='first',samples:[stage==='final'?release:preview]})
          if(i>=0) times[stage].push(performance.now()-start)
          assert.equal(batch.error,undefined)
          assert.equal(batch.processed,1)
          if(stage!=='final')assert.equal(batch.patches.length,1)
        }
        const start=performance.now()
        const end=await call('brush_snapshot',{end:true})
        if(i>=0) times.snapshot.push(performance.now()-start)
        assert(end.closed && end.canUndo && end.undoSteps===1)
        assert.notDeepEqual(end.positions,p)
        assert.deepEqual((await call('crown_undo')).positions,p)
      }
      const result={faces:mesh.triangleCount,radius,runs}
      for(const [stage,values] of Object.entries(times))result[stage]=stats(values)
      console.log(JSON.stringify(result))
    }
    return
  }
  const defaults=process.argv.includes('--defaults')
  const [radius,strength,core]=defaults?[1.6,.6,.32]:[.85,1,.36]
  const base={hit:Array.from(p.subarray(k,k+3)),pick,mode:0,radius,strength}
  const zero=[0,0,0], z=[0,0,1], runs=smoke?1:20
  for(const [kind,delta,amount,axis] of [
    ['translate',[.012,0,0],0,z],
    ['rotate',zero,.016,[1,0,0]],
    ['scale',zero,Math.log(1.012),z],
    ['occlusal',zero,.012,z],
  ]) {
    const preview={...base,delta,arap:{kind,axis,core,amount,final:false}}
    const release={...base,delta:zero,arap:{...preview.arap,amount:0,final:true}}
    const stages=['first','reuse','final'].map(name=>({name,worker:[],wasm:[]}))
    for(let i=smoke?0:-1;i<runs;i++) {
      // Warm spatial indices separately. Every new stroke builds its own ARAP factor.
      await call('warm_sculpt_index')
      await call('crown_sculpt_begin')
      let prev=p
      try {
        for(const stage of stages) {
          const args=stage.name==='final'?release:preview
          const start=performance.now()
          const edit=await call('crown_sculpt',args)
          const ms=performance.now()-start
          assert(edit.closed && edit.canUndo && edit.undoSteps===1)
          assert(edit.positions.some((n,j)=>n!==prev[j]),'inactive '+kind+' '+stage.name)
          assert(Number.isFinite(edit.elapsedMs))
          prev=edit.positions
          if(i>=0) {stage.worker.push(ms);stage.wasm.push(edit.elapsedMs)}
        }
      } finally { await call('crown_sculpt_end') }
      assert.deepEqual((await call('crown_undo')).positions,p)
    }
    const result={faces:mesh.triangleCount,tool:kind,radius,strength,core,runs}
    for(const {name,worker,wasm} of stages) result[name]={worker:stats(worker),wasm:stats(wasm)}
    console.log(JSON.stringify(result))
  }
}
const legacy = process.argv.includes('--legacy')
const arap = process.argv.includes('--arap')
assert(!(arap && legacy),'--arap requires the current build')
const freeform = process.argv.includes('--freeform')
const names = ['drag','add','remove','smooth','flatten','feature','rbf']
const runs = 24
for (const [cols,bands] of [[250,200],[400,250],[500,500]]) {
  const {bytes,faces}=specimen(cols,bands)
  const start=performance.now()
  const original=await call('crown_editor_open',{bytes,format:'ply'})
  assert.equal(original.triangleCount,faces)
  assert(original.closed)
  console.log('open',faces,Math.round(performance.now()-start),'ms')
  if(arap) {
    await benchmarkArap(original,process.argv.includes('--smoke'))
    continue
  }
  for (const mode of legacy ? [0,3] : freeform ? [3,5,6] : [0,3,1,2,4,5,6]) {
    const times=[], wasm=[]
    if (!legacy) {
      const prep=performance.now()
      await call('warm_sculpt_index')
      if (!mode) console.log('prepare',faces,Math.round(performance.now()-prep),'ms')
    }
    await call('crown_sculpt_begin')
    let previous=original.positions
    let anchor
    if (freeform && mode===6) {
      let k=0
      for (let i=3;i<previous.length;i+=3) if (previous[i]>previous[k]) k=i
      const corner=original.indices.indexOf(k/3)
      const pick=[Math.floor(corner/3),0,0,0]
      pick[corner%3+1]=1
      anchor={hit:Array.from(previous.slice(k,k+3)),pick}
    }
    for(let i=-3;i<runs;i++) {
      const t=(i+3)*.035-.46
      const args={mode,smooth:mode===3,hit:[5*Math.cos(t),4.5*Math.sin(t),0],
        radius:freeform ? (mode === 6 ? 3.2 : 1.6) : .85,strength:freeform ? .6 : .3,delta:[.012,0,0],...anchor}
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
