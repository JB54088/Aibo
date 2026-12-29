import test from 'node:test'
import assert from 'node:assert/strict'
import Module from 'manifold-3d'
import { initialFinish } from '../src/features/model-builder/types.ts'
import { separate } from '../src/features/model-builder/geometry/dieSolid.ts'
import { dieFrame } from '../src/features/model-builder/geometry/dieRelief.ts'
import { dieProfile,grooveCutter } from '../src/features/model-builder/geometry/dieProfile.ts'
import { Matrix4, Vector3 } from 'three'

const lib=await Module()
lib.setup()
const M=lib.Manifold

test('额外代型分离高位邻牙并保留预备体和整弓，仍需按实际刀具复查', t=>{
  const parts=[]
  const own=p=>{parts.push(p);return p}
  t.after(()=>parts.reverse().forEach(p=>p.delete()))
  const base=own(own(M.cube([30,22,10])).translate([-15,-11,0]))
  const tooth=own(own(M.cylinder(4.5,4,3.6,96)).translate([0,0,9.5]))
  const peak=own(own(M.cylinder(1.2,3.65,0,96)).translate([0,0,13.8]))
  const neighbor=own(own(M.cube([3,1,3.5])).translate([4.32,-0.5,9.8]))
  const jaw=own(M.union([base,tooth,peak,neighbor]))
  const mesh=jaw.getMesh(), volume=jaw.volume()
  const geometry={positions:mesh.vertProperties,indices:mesh.triVerts}
  const matrix=new Matrix4().makeRotationX(Math.PI).setPosition(14,22,10)
  const margin=Array.from({length:96},(_,i)=>[4.04*Math.cos(i*Math.PI/48),4.04*Math.sin(i*Math.PI/48),10]).flat()
  const build=(axis)=>{
    const report={scanFaces:jaw.numTri(),toScan:matrix.toArray()}
    const options={...initialFinish(),margin,groove:{width:0.5,gingival:0.5,top:0.5},removalAxis:axis}
    return {...separate(lib,own,jaw,options,6,report,geometry,true),report}
  }
  const old=build()
  assert.ok(old.report.dieRiskRise>2)
  assert.ok(old.report.grooveAudit.roof>0)
  const {die,report,model}=build([0,0,-1])
  assert.equal(model,jaw)
  assert.equal(model.volume(),volume)
  assert.equal(report.grooveAudit.residual,0)
  assert.equal(report.grooveAudit.roof,0)
  assert.ok(report.grooveAudit.cutSamples>0)
  assert.ok(report.relief.shoulderVolume>0 && report.relief.protectedVertices>8)
  assert.ok(report.dieRiskRise<0.35)
  assert.equal(report.dieWarning,undefined)
  assert.equal(die.rayCast([0,0,20],[0,0,0])[0].position[2],15)
  assert.equal(jaw.rayCast([4.4,0,20],[4.4,0,0])[0].position[2],13.3)
  assert.ok(Math.abs(die.rayCast([4.4,0,20],[4.4,0,0])[0].position[2]-9.5)<1e-5)
  assert.throws(()=>build([0,0,1]),/方向/)
})

test('旋转与平移扫描后就位轴和实际点共用同一个刚性变换',()=>{
  const matrix=new Matrix4().makeRotationX(2.94).setPosition(15,9,47)
  const direction=new Vector3(0.13,0.2,0.96).normalize()
  const frame=dieFrame(direction.clone().transformDirection(matrix).toArray(),matrix.toArray(),[[5,0,6],[9,0,7],[7,4,8]])
  const p=new Vector3(6,1,9)
  const a=frame.point(p.toArray()),b=frame.point(p.clone().add(direction).toArray())
  assert.ok(Math.hypot(b[0]-a[0],b[1]-a[1],b[2]-a[2]-1)<1e-10)
  assert.ok(p.distanceTo(new Vector3(...frame.bed(a)))<1e-10)
})

test('可变宽开沟从外伸的保护区起步，仍按边缘线约束外沿', t=>{
  const parts=[]
  const own=p=>{parts.push(p);return p}
  t.after(()=>parts.reverse().forEach(p=>p.delete()))
  const profile=dieProfile(lib,[-3,-2,10, 3,-2,10, 3,2,10, -3,2,10])
  const protectedRim=[[-3,-2,10],[3,-2,10],[3,-1,10],[3.04,-0.5,10],[3.04,0.5,10],[3,1,10],[3,2,10],[-3,2,10]]
  const contour=[[-3.8,-2.8],[3.25,-2.8],[3.25,2.8],[-3.8,2.8]]
  const report={dieTaper:3}
  const cutter=grooveCutter(lib,own,profile,{width:0.5,gingival:0.5,top:0.5},false,contour,report,undefined,protectedRim)
  const cut=x=>cutter.rayCast([x,0,9],[x,0,11]).length
  assert.equal(cut(3.039),0)
  assert.equal(cut(3.06),2)
  assert.equal(cut(3.2),0)
  assert.equal(cut(-3.49),2)
  assert.ok(report.grooveWidths.max<=0.5)
})
