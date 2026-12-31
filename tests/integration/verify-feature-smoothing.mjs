// Compare the raw Taubin API with the adaptive smoothing brush on closed,
// analytically defined flat / crest / groove surfaces at two densities.
import assert from 'node:assert/strict'
import { call } from './worker-harness.mjs'

const surface=(x,y)=>.25*Math.exp(-((x/1.6)**2+(y/.25)**2))
function specimen(density,sign,seed){
  const n=8*density+1, offset=n*n, rows=[]
  let random=seed
  const noise=()=>{
    if(!seed) return 0
    random=(Math.imul(random,1664525)+1013904223)>>>0
    return .012*(random/2147483648-1)
  }
  for(const top of [true,false]) for(let j=0;j<n;j++) for(let i=0;i<n;i++){
    const x=i/density-4,y=j/density-4
    rows.push('v '+[x,y,top ? noise()+2+sign*surface(x,y) : 0].join(' '))
  }
  const face=(a,b,c)=>rows.push('f '+[a+1,b+1,c+1].join(' '))
  const double=(a,b,c)=>{face(a,b,c);face(a+offset,c+offset,b+offset)}
  const wall=(a,b)=>{face(a,a+offset,b+offset);face(a,b+offset,b)}
  for(let j=0;j<n-1;j++) for(let i=0;i<n-1;i++){
    const a=j*n+i,b=a+1,c=a+n+1,d=a+n
    if((i+j)%2) { double(a,b,d);double(b,c,d) }
    else { double(a,b,c);double(a,c,d) }
    if(!i) wall(d,a)
    if(!j) wall(a,b)
    if(i===n-2) wall(b,c)
    if(j===n-2) wall(c,d)
  }
  return new TextEncoder().encode(rows.join('\n')+'\n')
}

for(const density of [8,16]){
  const errors=[0,0,0]
  for(const [sign,seed] of [[1,0],[-1,0],[1,17],[1,77],[1,608],[1,1099],[0,17]]){
    const m=await call('crown_editor_open',{format:'obj',bytes:specimen(density,sign,seed)})
    const p=m.positions
    const k=p.findIndex((v,i)=>i%3===0 && v===0 && p[i+1]===0 && p[i+2]>1)
    assert(m.closed && k>=0)
    const corner=m.indices.indexOf(k/3)
    const pick=[Math.floor(corner/3),0,0,0]
    pick[1+corner%3]=1
    const rms=points=>{
      let n=0,s=0
      for(let j=0;j<p.length;j+=3) if(p[j+1]===0 && p[j+2]>1 && Math.abs(p[j])<=1.1){
        s+=(points[j+2]-2-sign*surface(points[j],points[j+1]))**2
        n++
      }
      return 1000*Math.sqrt(s/n)
    }
    const loss=[]
    if(seed && sign) errors[0]+=rms(p)/4
    const flat=[rms(p)]
    let adaptive
    // Historical command 5 must still produce exactly the same geometry
    // as command 4 on both a crest and a flat noisy patch.
    for(const mode of seed===17 ? [3,4,5] : [3,4]){
      let result
      await call('crown_sculpt_begin')
      for(let i=0;i<10;i++) result=await call('crown_sculpt',{mode,pick,hit:[...p.slice(k,k+3)],
        delta:[0,0,0],radius:1.6,strength:.6,hardness:.5,falloff:'gaussian'})
      await call('crown_sculpt_end')
      assert(result.closed && result.undoSteps===1)
      if(mode===4)adaptive=result
      if(mode===5){
        assert.deepEqual(result.positions,adaptive.positions)
        assert.deepEqual(result.normals,adaptive.normals)
      }
      else if(!sign)flat.push(rms(result.positions))
      else if(seed) errors[mode===3 ? 1 : 2]+=rms(result.positions)/4
      else loss.push(400*(.25-sign*(result.positions[k+2]-2)))
      assert.deepEqual((await call('crown_undo')).positions,p)
    }
    if(!sign){
      assert(flat[2]<flat[0] && flat[2]<flat[1])
      console.log('PASS spacing and flat RMS in microns [input, Taubin, adaptive]',1/density,flat)
    }else if(!seed){
      assert(Math.abs(loss[1])<.25 && Math.abs(loss[1])<Math.abs(loss[0]))
      console.log('PASS spacing, sign, height loss % [Taubin, adaptive]',1/density,sign,loss)
    }
  }
  assert(errors[2]<errors[0])
  console.log('PASS spacing and crest RMS in microns [input, Taubin, adaptive]',1/density,errors)
}
