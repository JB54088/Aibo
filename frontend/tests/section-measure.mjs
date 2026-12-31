import test from 'node:test'
import assert from 'node:assert/strict'
import {
  sectionBasis, sectionCamera, sectionDistances, sectionEdges, sectionFit, sectionMark, sectionSnap,
  referenceGroups, sliceLayers, sliceReference, sliceSurface
} from '../src/features/inspection/sectionMeasure.ts'

const close=(actual,expected,tol=1e-7)=>assert(Math.abs(actual-expected)<tol,actual+' vs '+expected)
const zPlane={normal:[0,0,4],origin:[0,0,0]}

test('grey and amber triangle groups preserve winding and per-face errors, disallow an unreliable reference',()=>{
  const indices=Uint32Array.from({length:15},(_,i)=>i)
  const values=Float32Array.from([.09,.003,NaN,.004,.05])
  const original=values.slice()
  const {uncertainFaces,usableRms}=referenceGroups(indices,values)
  assert.equal(uncertainFaces,3)
  close(usableRms,Math.sqrt((.003**2+.004**2)/2))
  for(let i=0;i<5;i++){
    const a=indices[i*3]
    assert.deepEqual([...indices.subarray(3*i,3*i+3)],[a,a+1,a+2])
    assert.equal(values[i],original[a/3])
    assert.equal(i<2,values[i]<=.02)
  }
  assert.throws(()=>referenceGroups(indices,values.fill(.05)),/精度不足/)
  assert.throws(()=>referenceGroups(indices,values.fill(.016)),/精度不足/)
  assert.throws(()=>referenceGroups(indices,values.slice(1)),/缺少误差/)
})

test('section plane coordinates retain metric distance through rotation, translation and imperfect screen direction',()=>{
  const plane={normal:[1,2,3],origin:[123,-55,0.42],along:[-2,1,.04]}
  const basis=sectionBasis(plane)
  const a={x:2.345,y:-4.567},b={x:-1.2,y:3.3}
  const line=sectionMark(basis,a,b)
  close(Math.hypot(...line.a.map((p,i)=>p-line.b[i])),line.mm)
  for(const [p,point] of [[line.a,a],[line.b,b]]){
    close(p.reduce((d,c,i)=>d+(c-plane.origin[i])*plane.normal[i],0),0)
    close(basis.project(p).x,point.x)
    close(basis.project(p).y,point.y)
  }
  for(const normal of [[0,0,1],[0,0,-1],[1,0,0],[0,1,0],[1e-15,0,-1]]){
    const frame=sectionBasis({...plane,normal,along:normal})
    const {x,y}=frame.project(frame.world(b))
    close(x,b.x)
    close(y,b.y)
  }
  assert.throws(()=>sectionBasis({...plane,normal:[0,0,0]}),/剖面方向无效/)
})

test('slices split walls by topology and retain mixed seam triangles only on the full crown',()=>{
  const positions=Float32Array.of(
    -1,0,-1, 1,0,1, -1,2,-1,
    -1,0,-.5, 1,0,1.5, -1,2,-.5,
  )
  const mesh={positions,indices:Uint32Array.of(0,1,2,3,4,5,0,2,4)}
  const layers=sliceLayers(mesh,3,zPlane)
  assert.deepEqual([...layers.inner],[0,0,0,0,1,0])
  assert.deepEqual([...layers.outer],[-.5,0,0,-.5,1.5,0])
  const crown=sliceSurface(mesh,zPlane)
  assert.equal(crown.length,18)
  assert.deepEqual(crown.slice(0,6),layers.inner)
  assert.deepEqual(crown.slice(6,12),layers.outer)
  assert.equal(sliceLayers(mesh,0,zPlane).outer.length,0)
  assert.equal(sliceLayers(mesh,positions.length/3,zPlane).inner.length,0)
  const shifted={...zPlane,origin:[0,0,2]}
  assert.equal(sliceSurface(mesh,shifted).length,0)
})

test('reference sections classify the original face index including skipped, signed and invalid residuals',()=>{
  const positions=[],indices=[]
  for(let i=0;i<8;i++){
    const v=positions.length/3
    positions.push(i,0,-1,i,0,i===0?-2:1,i,2,-1)
    indices.push(v,v+1,v+2)
  }
  const mesh={positions:Float32Array.from(positions),indices:Uint32Array.from(indices),
    faceErrors:Float32Array.of(-2,.02,-.02,.0201,-.021,NaN,Infinity)}
  const {minimum,uncertain}=sliceReference(mesh,zPlane)
  const faces=segments=>[...segments].filter((_,i)=>i%6===0)
  assert.deepEqual(faces(minimum),[1,2])
  assert.deepEqual(faces(uncertain),[3,4,5,6,7])
  assert.equal(minimum.length+uncertain.length,sliceSurface(mesh,zPlane).length)
})

const edge=(layer,ax,ay,bx,by)=>({layer,ax,ay,bx,by})
test('outer hover estimates exact unsigned distances without extrapolation at gaps or branch junctions',()=>{
  const outer=edge('outer',-3,1.4,3,1.4)
  const inner=[edge('inner',-2,0,0,0),edge('inner',0,0,2,0)]
  const reference=edge('minimum',-2,.5,2,.5)
  const distances=sectionDistances([outer,...inner,reference])
  const at=x=>({layer:'outer',x,y:1.4})
  for(const x of [-1.941,0,.818]){
    close(distances(at(x)).inner,1.4)
    close(distances(at(x)).minimum,.9)
  }
  assert.equal(distances(null),null)
  assert.equal(distances({...at(0),layer:'inner'}),null)
  assert.equal(distances(at(2)),null)
  assert.equal(distances(at(2.5)),null)
  const branch=sectionDistances([outer,...inner,reference,edge('inner',0,0,0,-1)])
  assert.equal(branch(at(0)).inner,undefined)
  close(branch(at(0)).minimum,.9)
  const outside=sectionDistances([outer,...inner,edge('minimum',-4,1.6,4,1.6)])
  close(outside(at(0)).minimum,.2)
  assert.equal(outside(at(3)),null)
})

test('uncertain section does not snap or fall back to farther valid surface, and a seam blocks through-wall readings',()=>{
  const inner=edge('inner',-5,0,5,0),outer=edge('outer',-5,1.2,5,1.2)
  const reliable=edge('minimum',-5,.4,5,.4)
  const unknown=edge('uncertain',-2,.6,2,.6)
  const edges=[outer,inner,reliable,unknown]
  assert.equal(sectionSnap(edges,{x:0,y:.53},.4),null)
  assert.equal(sectionSnap([reliable,{...reliable,layer:'uncertain'}],{x:0,y:.4},.4),null)
  assert.equal(sectionSnap(edges,{x:0,y:.41},.4).layer,'minimum')
  const p={layer:'outer',x:0,y:1.2}
  const distances=sectionDistances(edges)
  assert.equal(distances(p).minimum,undefined)
  close(distances(p).inner,1.2)
  close(distances({...p,x:4}).minimum,.8)
  assert.equal(sectionDistances([inner,outer,unknown])(p).minimum,undefined)
  assert.equal(sectionDistances([...edges,edge('crown',-1,.9,1,.9)])(p),null)
})

test('plane hits use the same half-open side rule as Rust and discard tangent and coplanar faces',()=>{
  const mesh={
    positions:Float32Array.of(0,0,0,1,0,0,0,1,0,0,1,1,1,0,-1,2,2,2),
    indices:Uint32Array.of(0,1,2,0,1,3,0,1,4,0,3,5)
  }
  const trace=sliceSurface(mesh,zPlane)
  assert.deepEqual([...trace],[1,0,0,0,0,0])
  const moved=mesh.positions.slice()
  for(let i=0;i<moved.length;i+=3)moved[i+2]+=45
  assert.deepEqual([...sliceSurface({...mesh,positions:moved},{...zPlane,origin:[1,-8,45]})],[1,0,45,0,0,45])
})

test('snap uses closest point on a segment with a finite pick radius, never a missing or distant reading',()=>{
  const basis=sectionBasis(zPlane)
  const traces=sectionEdges(basis,'minimum',Float32Array.of(-9,0,0,9,0,0,0,0,0,0,0,0,1,2,3,NaN,0,0))
  assert.equal(traces.length,1)
  const hit=sectionSnap(traces,{x:.42,y:.13},.14)
  close(hit.x,.42)
  close(hit.y,0)
  assert.equal(hit.layer,'minimum')
  close(sectionSnap(traces,{x:9.1,y:0},.11).x,9)
  assert.equal(sectionSnap(traces,{x:.42,y:.13},.12),null)
  assert.equal(sectionSnap([],{x:.42,y:.13},1),null)
  assert.deepEqual(sectionFit([]),{x:0,y:0,width:1,height:1})
})

test('several opposing sections, minimum shell and crown at one coordinate are distinguished by nearer picked layer',()=>{
  const basis=sectionBasis(zPlane)
  const edges=[]
  for(const [layer,y] of [['outer',1.25],['crown',1.25],['inner',0],['minimum',.5],['opposing',2.1],['opposing',5]]){
    edges.push(...sectionEdges(basis,layer,Float32Array.of(-8,y,0,8,y,0)))
  }
  const at=d=>sectionSnap(edges,{x:2.419,y:-d},.13)
  assert.equal(at(1.24).layer,'outer')
  assert.equal(at(.58).layer,'minimum')
  assert.equal(at(2.12).layer,'opposing')
  assert.equal(at(4),null)
  close(sectionMark(basis,at(1.24),at(.58)).mm,.75)
  close(sectionMark(basis,at(1.24),at(.08)).mm,1.25)
  close(sectionMark(basis,at(1.24),at(2.12)).mm,.85,1e-6)
})

test('zoom pivots around cursor, resize and panning preserve section millimetres',()=>{
  const fit={x:1.2,y:-22,width:11,height:17}
  const size={width:209,height:170}
  const view={x:fit.x,y:fit.y,zoom:1}
  const base=sectionCamera(size,fit,view)
  const pointer={x:132,y:86}
  const q=base.local(pointer)
  const zoomed=sectionCamera(size,fit,base.zoomAt(pointer,4))
  close(zoomed.screen(q).x,pointer.x)
  close(zoomed.screen(q).y,pointer.y)
  const resized=sectionCamera({width:623,height:285},fit,{x:3,y:1.8,zoom:3.4})
  for(const c of [base,zoomed,resized]){
    const a={x:5,y:.5},b={x:5.3,y:.9}
    const A=c.local(c.screen(a)),B=c.local(c.screen(b))
    close(sectionMark(sectionBasis(zPlane),A,B).mm,.5)
  }
})
