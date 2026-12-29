import type { CrossSection, Manifold, ManifoldToplevel, Vec3 } from 'manifold-3d'
import { Matrix4, Quaternion, Vector3 } from 'three'
import type { Geometry, XY } from '../types'
import { dieProfile, heightAt } from './dieProfile.ts'

type Profile = ReturnType<typeof dieProfile>

// A cutter is allowed to follow the removal vector only on a separate copy.
// All rotations share the rim centre. Nothing changes the bed or scan frame.
export function dieFrame(axis: number[], m: number[], rim: Vec3[]) {
  if (axis.length !== 3 || !axis.every(Number.isFinite) || !(Math.hypot(...axis)>1e-8))
    throw Error('代型就位方向无效，请重新确认就位道')
  const normal = new Vector3(...axis).transformDirection(new Matrix4().fromArray(m).invert())
  if (!(normal.z>0.5)) throw Error('就位道与打印方向不兼容，请复核模型方向')
  const pivot = new Vector3()
  for (const [x,y,z] of rim) pivot.add(new Vector3(x,y,z))
  pivot.multiplyScalar(1/rim.length)
  const to = new Matrix4().makeTranslation(pivot)
    .multiply(new Matrix4().makeRotationFromQuaternion(new Quaternion().setFromUnitVectors(normal,new Vector3(0,0,1))))
    .multiply(new Matrix4().makeTranslation(pivot.clone().negate()))
  const back = to.clone().invert()
  const apply = (p: Vec3,m: Matrix4): Vec3 => new Vector3(...p).applyMatrix4(m).toArray()
  return { to:to.toArray(), back:back.toArray(), point:(p:Vec3)=>apply(p,to), bed:(p:Vec3)=>apply(p,back) }
}

// Mark a closed strip on the original triangulation, then flood the connected
// preparation from the occlusal centre. Never grow across the strip to a
// neighbouring tooth. Fail closed if the strip leaks or is ambiguous.
export function protectPreparation(lib:ManifoldToplevel, source:Geometry, scanFaces:number,
  frame:ReturnType<typeof dieFrame>, profile:Profile) {
  const {positions:p,indices:f} = source
  const {rim,center:[cx,cy],minZ} = profile
  const radius = Math.max(...rim.map(([x,y])=>Math.hypot(x-cx,y-cy)))
  const vertices = new Map<number,Vec3>()
  const marked = new Uint8Array(p.length/3)
  let seed=-1, nearest=Infinity
  const mat = frame.to
  for (let i=0;i<p.length;i+=3) {
    const x = mat[0]*p[i]+mat[4]*p[i+1]+mat[8]*p[i+2]+mat[12]
    if (Math.abs(x-cx)>radius+1) continue
    const y = mat[1]*p[i]+mat[5]*p[i+1]+mat[9]*p[i+2]+mat[13]
    const d = Math.hypot(x-cx,y-cy)
    if (d>radius+1) continue
    const z = mat[2]*p[i]+mat[6]*p[i+1]+mat[10]*p[i+2]+mat[14]
    if (z<minZ-0.5) continue
    vertices.set(i/3,[x,y,z])
    if (rim.some(([a,b,c],j)=>{
      const [u,v,w] = rim[(j+1)%rim.length]
      const dx=u-a,dy=v-b,dz=w-c
      const t=Math.max(0,Math.min(1,((x-a)*dx+(y-b)*dy+(z-c)*dz)/(dx*dx+dy*dy+dz*dz)))
      return (x-a-t*dx)**2+(y-b-t*dy)**2+(z-c-t*dz)**2<0.22**2
    })) marked[i/3]=1
    else if (z>minZ && d<nearest) {nearest=d;seed=i/3}
  }
  const fail='代型预备体边界无法可靠分离，请复核边缘线与就位方向'
  if (seed<0 || nearest>radius/3) throw Error(fail)
  const links=new Map<number,number[]>()
  for (let i=0;i<3*scanFaces;i+=3) for(let k=0;k<3;k++) {
    const id=f[i+k]
    if (!vertices.has(id)) continue
    const a=f[i+(k+1)%3],b=f[i+(k+2)%3]
    const list=links.get(id)
    if(list) list.push(a,b)
    else links.set(id,[a,b])
  }
  const queue=[seed]
  marked[seed]=2
  for (const i of queue) for(const j of links.get(i) ?? []) {
    if (marked[j]) continue
    if (!vertices.has(j)) throw Error(fail)
    marked[j]=2
    queue.push(j)
  }
  if(queue.length<8) throw Error(fail)
  // Form the protected silhouette by projecting each triangle, including the
  // one-ring contact strip, with positive winding. Nonconvex margins and
  // nonuniformly sampled shoulders must not be filled with a convex hull.
  const projected:XY[][]=[]
  for(let i=0;i<3*scanFaces;i+=3) {
    const a=f[i],b=f[i+1],c=f[i+2]
    if(marked[a]!==2 && marked[b]!==2 && marked[c]!==2)continue
    const [x,y]=vertices.get(a)!,[u,v]=vertices.get(b)!,[s,t]=vertices.get(c)!
    const cross=(u-x)*(t-y)-(v-y)*(s-x)
    if(cross!==0) projected.push(cross>0?[[x,y],[u,v],[s,t]]:[[x,y],[s,t],[u,v]])
  }
  const sections:CrossSection[]=[]
  const keep=(s:CrossSection)=>{sections.push(s);return s}
  try {
    const base=keep(new lib.CrossSection(rim.map(([x,y]):XY=>[x,y])))
    const cap=keep(new lib.CrossSection(projected))
    const envelope=keep(cap.add(base))
    const beyond=keep(envelope.subtract(base))
    let safe=profile, projection=0
    if(!beyond.isEmpty()) {
      // Preserve a small numerical reserve on protrusions ONLY. Bound the
      // protected contour rather than allowing a leaked flood to trim stock.
      const padded=keep(cap.offset(0.002,'Round',2,48))
      const disk=keep(padded.add(base))
      const loops=disk.toPolygons()
      if (loops.length!==1 || !keep(disk.subtract(keep(base.offset(0.06,'Round',2,96)))).isEmpty())throw Error(fail)
      const points=loops[0].flatMap(([x,y])=>[x,y,heightAt(rim,[x,y])])
      safe=dieProfile(lib,points)
      projection=beyond.area()
    }
    return {safe,projection,vertices:queue.map(i=>vertices.get(i)!)}
  } finally {for(const s of sections.reverse())s.delete()}
}

// Require every identified preparation vertex in the final CSG result.
// The stock may change outside this patch only.
export function verifyPreparation(part:Manifold, points:Vec3[]) {
  const p=part.getMesh().vertProperties
  const bins=new Map<number,number[]>()
  for(let i=0;i<p.length;i+=3) {
    const k=Math.floor(p[i]*100)
    const row=bins.get(k)
    if(row)row.push(i)
    else bins.set(k,[i])
  }
  for(const [x,y,z] of points){
    let ok=false
    const k=Math.floor(x*100)
    for(let j=k-1;j<=k+1 && !ok;j++)
      ok=!!bins.get(j)?.some(i=>Math.hypot(x-p[i],y-p[i+1],z-p[i+2])<=0.00001)
    if(!ok)throw Error('代型切削会改变预备体牙面，已停止切削，请复核边缘线及分割方向')
  }
}
