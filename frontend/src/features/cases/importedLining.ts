type Surface = { surface_distances(xyz: Float64Array): Float64Array }
type Mesh = { positions: Float32Array; indices: Uint32Array }
type Axis = ArrayLike<number>

// Same coordinate-frame tolerance as core/api/tools/survey.rs. The 1 mm
// cervical band mirrors SCULPT_LOCK_DISTANCE_MM in the brush kernel.
const ALIGNMENT = 0.35
const LOCK = 1
const MAX_GAP = 0.5 // combined internal clearance limit in prescription.ts

function projectedArea(points: Float32Array, a: number, b: number, c: number, axis: Axis) {
  const x = points[b]-points[a], y = points[b+1]-points[a+1], z = points[b+2]-points[a+2]
  const u = points[c]-points[a], v = points[c+1]-points[a+1], w = points[c+2]-points[a+2]
  return ((y*w-z*v)*axis[0]+(z*u-x*w)*axis[1]+(x*v-y*u)*axis[2])/2
}

// Check the full closed line in 3D, including intermediate points along
// long chords. A misplaced loop must not be "fixed" by widening the cut.
function checkLine(line: Float32Array, axis: Axis, source: Surface) {
  if (line.length < 9 || line.length%3 || line.length > 30000 ||
      !line.every(x=>Number.isFinite(x) && Math.abs(x)<Number.MAX_SAFE_INTEGER/2))
    throw Error('内冠保护需要有效的闭合边缘线')
  const samples: number[] = []
  const visited=new Set<string>()
  let area = 0, length = 0
  for (let i=0; i<line.length; i+=3) {
    const key=line[i]+','+line[i+1]+','+line[i+2]
    if (visited.has(key)) throw Error('边缘线存在重复点，无法确认单一闭合环')
    visited.add(key)
    const j = (i+3)%line.length
    const x = line[j]-line[i], y = line[j+1]-line[i+1], z = line[j+2]-line[i+2]
    const d = Math.hypot(x,y,z)
    const steps = Math.ceil(d/0.1)
    if (d < 1e-7 || steps + samples.length/3 > 65536) throw Error('边缘线存在重复点或异常长的线段')
    area += projectedArea(line,0,i,j,axis)
    length += d
    for (let k=0; k<steps; k++) {
      const t = k/steps
      samples.push(line[i]+x*t,line[i+1]+y*t,line[i+2]+z*t)
    }
  }
  // A collapsed projection cannot reliably tell the inner and outer sheets apart.
  if (Math.abs(area) <= ALIGNMENT*length) throw Error('边缘线沿就位方向的投影过窄，请检查就位方向')
  const deviations = source.surface_distances(new Float64Array(samples))
  if (deviations.length*3 !== samples.length || !deviations.every(Number.isFinite))
    throw Error('无法核对牙冠与边缘线的配准')
  const marginError = deviations.reduce((a,b)=>Math.max(a,b),0)
  if (marginError > ALIGNMENT)
    throw Error(`边缘线到牙冠最大偏离 ${marginError.toFixed(3)} mm，超过 0.35 mm，请核对配准`)
  return {marginError,area:Math.abs(area),samples}
}

// Spatially bin vertices once. Only chords intersecting a cell expanded by
// the lock radius can affect it. The test inside the cell is point/segment
// distance, not distance to the nearest control point.
function lineDistances(p: Float32Array, line: number[]) {
  const grid = new Map<string,number[]>()
  const cell = (x:number)=>Math.floor(x/LOCK)
  const key = (x:number,y:number,z:number)=>x+','+y+','+z
  const dist = new Float64Array(p.length/3).fill(LOCK*LOCK)
  for (let i=0; i<p.length; i+=3) {
    const id = key(cell(p[i]),cell(p[i+1]),cell(p[i+2]))
    const bucket = grid.get(id)
    if (bucket) bucket.push(i)
    else grid.set(id,[i])
  }
  for (let i=0; i<line.length; i+=3) {
    const j = (i+3)%line.length
    const ax=line[i], ay=line[i+1], az=line[i+2]
    const dx=line[j]-ax, dy=line[j+1]-ay, dz=line[j+2]-az
    const dd=dx*dx+dy*dy+dz*dz
    const x1=cell(Math.max(ax,line[j]))+1, y1=cell(Math.max(ay,line[j+1]))+1, z1=cell(Math.max(az,line[j+2]))+1
    for (let x=cell(Math.min(ax,line[j]))-1; x<=x1; x++)
    for (let y=cell(Math.min(ay,line[j+1]))-1; y<=y1; y++)
    for (let z=cell(Math.min(az,line[j+2]))-1; z<=z1; z++) {
      const bucket=grid.get(key(x,y,z))
      if (!bucket) continue
      for (const k of bucket) {
        const u=p[k]-ax, v=p[k+1]-ay, w=p[k+2]-az
        const t=Math.max(0,Math.min(1,(u*dx+v*dy+w*dz)/dd))
        const d=(u-t*dx)**2+(v-t*dy)**2+(w-t*dz)**2
        if (d < dist[k/3]) dist[k/3]=d
      }
    }
  }
  return dist
}

// The intaglio of a single unperforated restoration must be a disk. Check
// its Euler relation, reject stray vertices, and follow the seam once. This
// rules out accidental extra cuts across folds near the measured rim.
function singleRim(f: Uint32Array, inner: Uint8Array, count: number) {
  const used=new Uint8Array(inner.length), next=new Int32Array(inner.length).fill(-1)
  let faces=0, edges=0, start=-1
  for (let i=0; i<f.length; i+=3) {
    const a=f[i], b=f[i+1], c=f[i+2]
    const n=inner[a]+inner[b]+inner[c]
    if (n===3) {
      used[a]=used[b]=used[c]=1
      faces++
    } else if (n===2) {
      // Mixed face, keep the directed edge shared with an inner face.
      const u=!inner[a] ? b : !inner[b] ? c : a
      if (next[u]!==-1) return false
      next[u]=u===a ? b : u===b ? c : a
      start=u
      edges++
    }
  }
  if (edges<3 || faces+edges!==2*count-2 || used.some((v,i)=>v!==inner[i])) return false
  let v=start
  do {
    if (next[v]===-1 || --edges<0) return false
    v=next[v]
  } while (v!==start)
  return edges===0
}

// Cutting only by vertex normals would mislabel steep axial walls and pits.
// Cut vertex adjacency at the measured rim and require exactly two sheets
// with opposite projected orientations. The seam itself stays fixed.
function partition({positions:p,indices:f}: Mesh, axis:Axis, area:number, dist:Float64Array) {
  const n = dist.length, head = new Uint32Array(n+1), adjacent = new Uint32Array(f.length)
  // Closed, consistently wound mesh: each oriented half-edge has its reverse.
  for (const i of f) {
    if (i>=n) throw Error('牙冠三角面索引越界')
    head[i+1]++
  }
  for (let i=1; i<=n; i++) head[i]+=head[i-1]
  const cursor=head.slice()
  for (let i=0; i<f.length; i+=3) {
    const a=f[i], b=f[i+1], c=f[i+2]
    adjacent[cursor[a]++]=b
    adjacent[cursor[b]++]=c
    adjacent[cursor[c]++]=a
  }
  const tag=new Uint8Array(n), queue=new Uint32Array(n)
  // Choose the narrowest discrete cut resolved by this tessellation. No
  // vertex further than the alignment tolerance can become a seam vertex.
  for (const r of [0.05,0.075,0.1,0.15,0.2,0.25,0.3,ALIGNMENT]) {
    tag.fill(0)
    let groups=0
    for (let seed=0; seed<n; seed++) {
      if (tag[seed] || dist[seed]<=r*r) continue
      if (++groups>2) break
      let end=1
      tag[seed]=groups
      queue[0]=seed
      for (let k=0; k<end; k++) {
        const i=queue[k]
        for (let u=head[i]; u<head[i+1]; u++) {
          const j=adjacent[u]
          if (!tag[j] && dist[j]>r*r) {
            tag[j]=groups
            queue[end++]=j
          }
        }
      }
    }
    if (groups!==2) continue
    const oriented = [0,0,0]
    for (let i=0; i<f.length; i+=3) {
      const a=f[i], b=f[i+1], c=f[i+2]
      if (tag[a] && tag[a]===tag[b] && tag[b]===tag[c])
        oriented[tag[a]]+=projectedArea(p,3*a,3*b,3*c,axis)
    }
    const innerGroup = oriented[1]<0 ? 1 : 2
    if (-oriented[innerGroup]<area/2 || oriented[3-innerGroup]<area/2) continue
    const inner=new Uint8Array(n), rim=new Uint8Array(n)
    let innerCount=0, rimCount=0
    for (let i=0; i<n; i++) {
      if (tag[i]===innerGroup || tag[i]===0) {
        inner[i]=1
        innerCount++
      } else {
        if (dist[i]<LOCK*LOCK) rim[i]=1
        else for (let u=head[i]; u<head[i+1]; u++) {
          if (!tag[adjacent[u]]) { rim[i]=1; break }
        }
        rimCount+=rim[i]
      }
    }
    if (singleRim(f,inner,innerCount)) return {inner,rim,innerCount,rimCount}
  }
  throw Error('边缘线未将牙冠可靠分成内外两面，请检查边缘线、就位方向及网格分辨率')
}

// Verify both labels against the registered die. Use every vertex to keep
// the result independent of STL vertex order. Allow localized relief, but
// the bulk of the lining must fit the clearance envelope. Comparing the two
// medians also rejects a reversed insertion axis or inverted shell.
function checkPreparation(p: Float32Array, inner: Uint8Array, rim: Uint8Array, preparation: Surface) {
  const d=preparation.surface_distances(Float64Array.from(p))
  if (d.length!==inner.length || !d.every(Number.isFinite))
    throw Error('无法核对预备体与牙冠间距')
  const inside=d.filter((_,i)=>inner[i]).sort()
  const outside=d.filter((_,i)=>!inner[i] && !rim[i]).sort()
  if (!inside.length || !outside.length || inside[Math.floor(0.9*inside.length)]>MAX_GAP ||
      inside[Math.floor(inside.length/2)]>=outside[Math.floor(outside.length/2)])
    throw Error('牙冠内壁与预备体位置不符，请核对配准、就位方向及预备体文件')
}

export function importedLining(crown:Mesh, preparation:Surface, margin:Float32Array, axis:Axis, source:Surface) {
  const p=crown.positions, f=crown.indices
  if (!p.length || p.length%3 || !p.every(Number.isFinite) || !f.length || f.length%3)
    throw Error('牙冠网格数据无效')
  const length=Math.hypot(axis[0],axis[1],axis[2])
  if (axis.length!==3 || !Number.isFinite(length) || length<1e-8) throw Error('缺少有效的就位方向')
  const unit=[axis[0]/length,axis[1]/length,axis[2]/length]
  const {marginError,area,samples}=checkLine(margin,unit,source)
  const result=partition(crown,unit,area,lineDistances(p,samples))
  checkPreparation(p,result.inner,result.rim,preparation)
  return {...result,marginError}
}
