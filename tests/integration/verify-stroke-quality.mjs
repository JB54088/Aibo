// Replay a straight cut across irregular diagonals, then a real ray path
// across the radial fan of the synthetic crown. Use production Worker / WASM.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { strokeSpacing } from '../../frontend/src/viewer/StrokeSampler.ts'
import { call } from './worker-harness.mjs'

function sheet() {
  const rows = [], n = 77
  for (let j=0; j<n; j++) for (let i=0; i<n; i++) {
    const a = i + j*n + 1
    rows.push('v '+[(i-38+.21*Math.sin(a*59))*.085,(j-38+.22*Math.sin(a*32))*.085,0].join(' '))
    if (!i || !j) continue
    const b = a-n-1, c = a-n, d = a-1
    const pair = (i+3*j)%5 < 3 ? [[b,c,a],[b,a,d]] : [[b,c,d],[d,c,a]]
    for (const face of pair) rows.push('f '+face.join(' '))
  }
  return new TextEncoder().encode(rows.join('\n')+'\n')
}

// Orthographic pick on the current front surface, including barycentric weights.
function ray(p, t, s) {
  const x = .96*s, y = .28*s
  let best
  for (let k=0; k<t.length; k+=3) {
    const a=t[k]*3, b=t[k+1]*3, c=t[k+2]*3
    const dx=x-p[a], dy=y-p[a+1]
    const bx=p[b]-p[a], by=p[b+1]-p[a+1], cx=p[c]-p[a], cy=p[c+1]-p[a+1]
    const det=bx*cy-by*cx
    if (det<=1e-12) continue
    const v=(dx*cy-dy*cx)/det, w=(dy*bx-dx*by)/det, u=1-v-w
    if (Math.min(u,v,w)<-1e-8) continue
    const z=p[a+2]*u+p[b+2]*v+p[c+2]*w
    if (!best || z>best.hit[2]) best={hit:[x,y,z],pick:[k/3,u,v,w]}
  }
  assert(best)
  return best
}

async function stroke(m, mode, radius, strength, length) {
  let edit=m
  await call('crown_sculpt_begin')
  for (let d=-length; d<length; d+=strokeSpacing(radius)) {
    edit = await call('crown_sculpt',{...ray(edit.positions,m.indices,d),mode,radius,strength,
      delta:[0,0,0],hardness:.5,falloff:'gaussian'})
  }
  await call('crown_sculpt_end')
  assert.equal(edit.undoSteps,1)
  return edit.positions
}

const grid=await call('crown_editor_open',{format:'obj',bytes:sheet()})
for(const mode of [1,2]) {
  const p=await stroke(grid,mode,.55,.3,2.2)
  const z=Array.from({length:101},(_,i)=>ray(p,grid.indices,-1.3+.026*i).hit[2]*(mode===1?1:-1))
  const mean=z.reduce((s,v)=>s+v,0)/z.length
  const rms=Math.sqrt(z.reduce((s,v)=>s+(v-mean)**2,0)/z.length)
  assert(mean>.085 && mean<.14,'stroke must still move material')
  assert(rms<.001 && rms/mean<.009,'visible ripples along a straight pass')
  for(let i=0;i<p.length;i+=3) {
    const [x,y]=grid.positions.subarray(i,i+2)
    assert.equal(p[i],x)
    assert.equal(p[i+1],y)
    if(Math.abs(.28*x-.96*y)>.55) assert.equal(p[i+2],0)
  }
  assert.deepEqual((await call('crown_undo')).positions,grid.positions)
  console.log('PASS',mode===1?'add':'remove','mean and RMS in microns',mean*1000,rms*1000)
}

const open = bytes => call('crown_editor_open',{format:'stl',bytes})
const crown=await open(readFileSync(new URL('../../fixtures/crown-16.stl',import.meta.url)))
const cut=await stroke(crown,2,.3,.35,1.35)
assert(crown.closed)
for(let i=0;i<41;i++) {
  const s=-.8+i*.04
  const depth=ray(crown.positions,crown.indices,s).hit[2]-ray(cut,crown.indices,s).hit[2]
  assert(depth>.025 && depth<.12,'skipped dab or spike in a long fan triangle')
}
const saved=await call('export_crown',{format:'stl'})
assert.deepEqual((await call('crown_undo')).positions,crown.positions)
const loaded=await open(saved)
assert(loaded.closed)
assert.equal(loaded.triangleCount,crown.triangleCount)
for (let k=0;k<loaded.indices.length;k++) for(let j=0;j<3;j++)
  assert.equal(loaded.positions[3*loaded.indices[k]+j],cut[3*crown.indices[k]+j])
console.log('PASS smallest brush across the occlusal fan, exact undo and oriented STL reload')
