import test from 'node:test'
import assert from 'node:assert/strict'
import { plateauSeeds, consensusSeed } from '../src/features/margin-editor/prepConsensus.ts'

function ring(id,offset,reverse=false) {
  const curve = new Float32Array(3*120)
  for(let i=0;i<120;i++){
    const a=2*Math.PI*i/120*(reverse?-1:1)+id
    curve.set([4*Math.cos(a)+offset,5*Math.sin(a),.3*Math.cos(2*a)],i*3)
  }
  return {point:[id,0,0],curve}
}
test('consensus returns a traced seed despite two unrelated contours and reversed winding',()=>{
  const traces=[ring(1,1.5),ring(2,0),ring(3,.03,true),ring(4,0),ring(5,-1.5)]
  assert(traces.slice(1,4).some(t=>t.point===consensusSeed(traces)))
  assert.equal(consensusSeed(traces.filter(t=>t.point[0]!==3)),null)
  assert.equal(consensusSeed([]),null)
})

test('seating ranks supported traces without accepting a stray low-overhang contour',()=>{
  const traces=[ring(1,0),ring(2,.02),ring(3,-.03),ring(4,0),ring(5,2)]
  traces.forEach((t,i)=>{t.seat={depth:[.08,.04,.02,.03,0][i],limit:.05,tilt:12}})
  assert.equal(consensusSeed(traces),traces[2].point)
  traces[2].seat.depth=NaN
  assert.equal(consensusSeed(traces),traces[3].point)
})

// An analytic, connected scan with plateau, elevated occlusal neighbours,
// incisal edge and a contralateral tooth. Vary height polarity and X side.
function testArch(side,dir,flat=false) {
  const positions=[],indices=[]
  for(let y=0;y<=50;y+=.5)for(let x=-32;x<=32;x+=.5){
    const i=positions.length/3, px=side*x
    const peak=(cx,cy,r)=>Math.max(0,Math.min(1,r-Math.hypot(px-cx,y-cy)))
    const z=flat?0:Math.max(3*peak(20,29.5,4.2),6*peak(20,23,2.4),6*peak(20,36,2.4),
      6*peak(-20,30,4.5),6*peak(0,4,4.5))
    positions.push(x,y,dir*z)
    if(x>-32 && y>0)indices.push(i-130,i-129,i, i-130,i,i-1)
  }
  return {positions:Float32Array.from(positions),indices:Uint32Array.from(indices),bounds:[-32,0,-6,32,50,6]}
}
test('automatic candidate rejects flat fields, invalid clicks and unrelated FDI quadrants',()=>{
  const jaw=testArch(1,-1)
  assert.deepEqual(plateauSeeds(testArch(1,-1,true),26),[])
  assert.deepEqual(plateauSeeds(jaw,26,[Infinity,0,0]),[])
  assert.deepEqual(plateauSeeds(jaw,16),[])
  assert.deepEqual(plateauSeeds(jaw,27),[])
  assert.deepEqual(plateauSeeds(jaw,36),[])
  assert.deepEqual(plateauSeeds(jaw,26,[0,4,-6]),[])
})
test('paired polarity and left/right flips retain the same family of material seeds',()=>{
  for (const [fdi,side,sign] of [[26,1,-1],[16,-1,-1],[36,1,1],[46,-1,1]]) {
    const jaw=testArch(side,sign)
    const seeds=plateauSeeds(jaw,fdi)
    assert.equal(seeds.length,5)
    assert(seeds.every(p=>p[2]===3*sign && Math.abs(p[0]-20*side)<1.5))
    for(const delta of [-.56,0,.56])assert.deepEqual(plateauSeeds(jaw,fdi,[20*side+delta,29.5,3*sign]),seeds)
  }
})
