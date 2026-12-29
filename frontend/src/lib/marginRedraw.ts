import { Vector2, Vector3 } from 'three'
import { marginHandles, moveMarginAt } from './margin.ts'

type Point = [number,number,number]

function frame(source: Float32Array, axis: number[]) {
  if (source.length < 9 || source.length%3 || !source.every(Number.isFinite) ||
      axis.length !== 3 || !axis.every(Number.isFinite) || Math.hypot(...axis)<1e-8)
    throw Error('无法读取边缘线或就位方向，请重新定位。')
  return Array.from({length:source.length/3},(_,i)=>new Vector3().fromArray(source,3*i))
}

function lengths(points: Vector3[]) {
  const d = [0]
  for (let i=1;i<points.length;i++) d.push(d[i-1]+points[i].distanceTo(points[i-1]))
  return d
}

// Equal arc length along a *polyline*, in scanner millimetres. Repeating an
// event or subdividing a straight mouse segment must not give it more weight.
function resample(points: Vector3[], intervals: number) {
  const d = lengths(points)
  const out = [points[0]]
  for (let i=1,j=1;i<intervals;i++) {
    const target = i*d[d.length-1]/intervals
    while (j<d.length-1 && target>d[j]) j++
    out.push(points[j-1].clone().lerp(points[j],(target-d[j-1])/(d[j]-d[j-1] || 1)))
  }
  out.push(points[points.length-1])
  return out
}

function smoothstep(x:number) {
  const t=Math.min(1,Math.max(0,x))
  return t*t*(3-2*t)
}

// Follow the pencil on the circular arclength coordinate of the original
// loop. Endpoints alone cannot distinguish a short correction, a major arc
// or a complete lap. Crossings with the OLD loop do not end the stroke.
function followRing(ring:Vector3[], d:number[], start:number, stroke:Vector3[], endSample?:number) {
  const n=ring.length, circumference=d[n]
  let last=start, progress=0
  for (let j=1;j<stroke.length;j++) {
    const p=stroke[j]
    let next=last, best=p.distanceToSquared(ring[last])
    for (let i=0;i<n;i++) {
      const r=p.distanceToSquared(ring[i])
      if (r<best) { next=i; best=r }
    }
    if (j===stroke.length-1 && endSample!==undefined &&
        p.distanceTo(ring[endSample])<=0.35) next=endSample
    const delta=d[next]-d[last]
    progress+=delta-Math.round(delta/circumference)*circumference
    last=next
    if (Math.abs(progress)>circumference+0.35)
      throw Error('这一笔超过一整圈，请在回到起笔处时松开。')
  }
  const direction=progress<0?-1:1
  let span=Math.abs(progress)
  // Close at the start if the pointer returns there within the pick radius.
  const closed=span>circumference/2 && (last===start ||
    (Math.abs(span-circumference)<=0.35 && stroke.at(-1)!.distanceTo(ring[start])<=0.22))
  if (closed) { last=start; span=circumference }
  const count=closed?n:((last-start)*direction+n)%n
  if (span>circumference+1e-6) throw Error('请回到起笔处收线，避免重复描画。')
  return {target:last,direction,span,count}
}

/** Splice the open pencil stroke only on release. Keep the sample count for
 * project_margin_edit and keep the untouched complement byte-identical. */
export function redrawMargin(source: Float32Array, start: number, path: readonly Point[], axis: number[],
  endSample?:number): Float32Array {
  if (!path.length) return source
  const ring = frame(source,axis), n=ring.length
  if (!Number.isInteger(start) || start<0 || start>=n) throw Error('边缘线起点已变化，请重新描画。')
  if (endSample!==undefined && (!Number.isInteger(endSample) || endSample<0 || endSample>=n))
    throw Error('边缘线落点已变化，请重新描画。')
  const stroke = [ring[start]]
  let travel = 0
  for (const p of path) {
    if (p.length!==3 || !p.every(Number.isFinite)) throw Error('描画离开了可见牙面，请重新描画。')
    const q = new Vector3(...p)
    const step = q.distanceTo(stroke[stroke.length-1])
    if (step>2.5) throw Error('描画跨越牙面，请沿牙颈连续描画。')
    if (step<1e-6) continue
    travel += step
    stroke.push(q)
  }
  if (travel<1e-5) return source
  const end = stroke[stroke.length-1]
  const d = lengths([...ring,ring[0]])
  const circumference = d[n]
  if (circumference<1e-5) throw Error('边缘线长度无效。')
  const pitch = circumference/n
  const {target,span,direction,count}=followRing(ring,d,start,stroke,endSample)
  const offset = end.clone().sub(ring[target])
  if (offset.length()>2.5) throw Error('落点离原边缘线过远，请接回蓝线后松开。')
  if (travel>2*span+2*offset.length()+0.75) throw Error('描画轨迹折返过多，请沿同一方向重描。')

  // A short drag normal to the margin remains a push/pull. As the user
  // follows the line, replace the actual traced arc, including any bends.
  if (count<3 || span<Math.max(0.28,0.6*offset.length()))
    return moveMarginAt(source,marginHandles(n),start,end.toArray(),'line')

  const reconnect = offset.length()<=Math.max(pitch,0.10) ||
    ((target===endSample || count===n) && offset.length()<=0.35)
  if (!reconnect && circumference-span<=Math.max(0.5,1.6*offset.length())+pitch)
    throw Error('请将细线接回蓝色边缘线，画整圈时在起点松开。')
  if (reconnect) stroke[stroke.length-1]=ring[target]
  const index = (i:number)=>(start+direction*i+n)%n
  const step = Math.min(0.1,Math.max(0.035,pitch*0.75))
  const samples = resample(stroke, Math.max(3,Math.ceil(travel/step)))
  // Smooth the small steps that occur when the section snaps to a neighbouring
  // ridge. Work in millimetres, cap the correction, and keep both endpoints.
  const spacing = travel/(samples.length-1)
  const radius = Math.ceil(0.20/spacing)
  const kernel = Array.from({length:radius+1},(_,i)=>Math.exp(-0.5*(spacing*i/0.09)**2))
  const filtered = samples.map((p,i)=>{
    const extent = Math.min(i,samples.length-i-1,radius)
    if (!extent) return p
    const center = p.clone()
    let sum = 1
    for(let k=1;k<=extent;k++){
      center.addScaledVector(samples[i-k],kernel[k]).addScaledVector(samples[i+k],kernel[k])
      sum += 2*kernel[k]
    }
    const delta = center.divideScalar(sum).sub(p).clampLength(0,0.05)
    return delta.add(p)
  })
  const curve = resample(filtered,count)
  const join = Math.min(0.4,span/3)
  for (let i=1;i<=count;i++) {
    const s=span*i/count
    const weight=smoothstep(s/join)*(reconnect ? smoothstep((span-s)/join) : 1)
    curve[i]=ring[index(i)].clone().lerp(curve[i],weight)
  }
  // Releasing off the old margin keeps the final cursor hit. Ease its
  // displacement back to zero over a short continuation of the original rim.
  if (!reconnect) {
    const reach = Math.max(0.5,1.6*offset.length())
    let s=0
    for (let i=count+1;i<n;i++) {
      const p=ring[index(i)]
      s+=p.distanceTo(ring[index(i-1)])
      curve.push(p.clone().addScaledVector(offset,1-smoothstep(s/reach)))
      if (s>=reach) break
    }
  }
  const next=source.slice()
  const stitched=resample(curve,curve.length-1)
  for (let i=1;i<stitched.length-1;i++) stitched[i].toArray(next,3*index(i))
  return next
}

function intersects(a:Vector2,b:Vector2,c:Vector2,d:Vector2) {
  if (Math.max(a.x,b.x)<Math.min(c.x,d.x) || Math.max(a.y,b.y)<Math.min(c.y,d.y) ||
      Math.max(c.x,d.x)<Math.min(a.x,b.x) || Math.max(c.y,d.y)<Math.min(a.y,b.y)) return false
  const side=(p:Vector2,q:Vector2,r:Vector2)=>(q.x-p.x)*(r.y-p.y)-(q.y-p.y)*(r.x-p.x)
  return side(a,b,c)*side(a,b,d)<=0 && side(c,d,a)*side(c,d,b)<=0
}

// Several displaced samples can fall in the Voronoi region of a single
// scan vertex. Redistribute only those duplicates between their two nearest
// distinct neighbours. Never repair jumps or crossings.
function respreadRedraw(source:Float32Array, projected:Float32Array): Float32Array | null {
  if (source.length!==projected.length || !projected.every(Number.isFinite) || projected.length%3 || projected.length<9) return null
  const n=source.length/3
  const duplicate=new Uint8Array(n)
  const changed=(i:number)=>source[i*3]!==projected[i*3] || source[i*3+1]!==projected[i*3+1] ||
    source[i*3+2]!==projected[i*3+2]
  for (let i=0;i<n;i++) {
    const j=(i+1)%n
    if (Math.hypot(projected[3*i]-projected[3*j],projected[3*i+1]-projected[3*j+1],
      projected[3*i+2]-projected[3*j+2])>=1e-5) continue
    if (changed(i)) duplicate[i]=1
    if (changed(j)) duplicate[j]=1
  }
  if (!duplicate.includes(1)) return null
  const first=duplicate.indexOf(0)
  if (first<0) return null
  const out=projected.slice()
  const get=(i:number)=>new Vector3().fromArray(projected,3*(i%n))
  for (let i=first+1;i<first+n;i++) {
    if (!duplicate[i%n]) continue
    const start=i-1
    const arc=[get(start)]
    while (duplicate[i%n]) arc.push(get(i++))
    // A collapsed stretch is ambiguous. Only isolated groups can be repaired.
    if (arc.length>7) return null
    arc.push(get(i))
    const points=resample(arc,arc.length-1)
    for (let k=1;k<points.length-1;k++) points[k].toArray(out,3*((start+k)%n))
  }
  return out
}

export async function finalizeRedraw(source:Float32Array, projected:Float32Array, axis:number[],
  project:(next:Float32Array)=>Promise<Float32Array>):Promise<Float32Array> {
  const spread=respreadRedraw(source,projected)
  const result=spread ? await project(spread) : projected
  validateRedraw(source,result,axis)
  return result
}

/** Audit only changed spans and their joins after surface projection. Existing
 * irregularities elsewhere must not prevent a correction on this side. */
export function validateRedraw(source: Float32Array, next: Float32Array, axis: number[]): void {
  if (source.length!==next.length) throw Error('边缘线采样点已改变，请重新描画。')
  const before=frame(source,axis), after=frame(next,axis), n=before.length
  const normal=new Vector3().fromArray(axis).normalize()
  const basis=Math.abs(normal.x)<0.8 ? new Vector3(1,0,0) : new Vector3(0,1,0)
  const u=basis.cross(normal).normalize()
  const v=normal.clone().cross(u)
  const plane=(p:Vector3)=>new Vector2(p.dot(u),p.dot(v))
  const old=before.map(plane), edited=after.map(plane)
  const changed=after.map((p,i)=>!p.equals(before[i]))
  const turn=(points:Vector3[],i:number)=>{
    const left=points[i].clone().sub(points[(i+n-1)%n])
    const right=points[(i+1)%n].clone().sub(points[i])
    return left.normalize().dot(right.normalize())
  }
  for (let i=0;i<n;i++) {
    const j=(i+1)%n
    if (!changed[i] && !changed[j]) continue
    const previous=before[i].distanceTo(before[j])
    const length=after[i].distanceTo(after[j])
    if ((length<1e-5 && previous>=1e-5) || length>Math.max(0.45,previous*4))
      throw Error('重描后边缘线出现重合点或跳跃，请缩短本次描画。')
    for (const k of [i,j]) {
      if (turn(after,k)<Math.min(-0.45,turn(before,k)-0.05))
        throw Error('边缘线在贴合牙面后出现尖角或折返，请平滑重描。')
    }
  }
  for (let i=0;i<n;i++) {
    const j=(i+1)%n
    if (!changed[i] && !changed[j]) continue
    for (let k=0;k<n;k++) {
      const l=(k+1)%n
      if (k===i || k===j || l===i) continue
      if (intersects(edited[i],edited[j],edited[k],edited[l]) && !intersects(old[i],old[j],old[k],old[l]))
        throw Error('沿就位方向检查到边缘线交叉，请重新描画。')
    }
  }
}
