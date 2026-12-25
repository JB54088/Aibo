import assert from 'node:assert/strict'
import test from 'node:test'
import { seatingPath } from '../src/features/model-builder/geometry/seatingPath.ts'

function box(lo, hi) {
  const positions = []
  for (let i=0; i<8; i++) for (let k=0; k<3; k++) positions.push(i & (1<<k) ? hi[k] : lo[k])
  const indices = [0,2,1,1,2,3, 4,5,6,6,5,7, 0,1,4,4,1,5, 2,6,3,3,6,7,
    0,4,2,2,4,6, 1,3,5,5,3,7]
  return { positions:Float32Array.from(positions), indices:Uint32Array.from(indices) }
}

const triangle = (a,b,c) => ({ positions:Float32Array.from([...a,...b,...c]), indices:Uint32Array.of(0,1,2) })
const z = [0,0,1]
const near = (a,b) => assert(Math.abs(a-b) < 1e-8, 'expected '+b+', got '+a)

test('从远处就位，短于 0.002 mm 的途中接触在终点已消失', () => {
  const crown = box([-1,-1,0],[1,1,0.0007])
  const target = box([-0.5,-0.5,2.025],[0.5,0.5,2.0258])
  const path = seatingPath(crown,target,[0,0,7])
  assert.equal(path.stage,'path')
  near(path.first,Math.fround(2.0258))
  near(path.travel,path.first+1)
  near(path.point[2],path.first)
  assert(path.point.slice(0,2).every(t=>Math.abs(t)<=0.5))
  assert.equal(seatingPath(crown,target,[0,0,-1]).first,undefined)
})

test('区分无接触、仅终点贴合、途中先接触再继续重叠', () => {
  const crown = box([0,0,0],[1,1,1])
  const free = seatingPath(crown,box([1.01,0,0],[2,1,9]),z)
  assert.equal(free.first,undefined)
  assert.equal(free.point,undefined)
  const seated = seatingPath(crown,box([-1,-1,-1],[2,2,0]),z)
  assert.equal(seated.stage,'endpoint')
  assert.equal(seated.first,0)
  near(seated.point[2],0)
  const overlap = seatingPath(crown,box([0,0,-1],[1,1,0.25]),z)
  assert.equal(overlap.stage,'path')
  near(overlap.first,0.25)
})

test('三角形投影没有互含顶点时，边对边交叉仍给出首触位置', () => {
  const crown = triangle([-3,-1,0],[3,-1,0],[0,2,0])
  const target = triangle([-3,1,1],[3,1,7],[0,-2,4])
  // Target z=x+4. The rightmost overlap is (2,0) on both sloped edges.
  const path = seatingPath(crown,target,z)
  near(path.first,6)
  assert.deepEqual(path.point,[2,0,6])
})

test('与轴平行的三角形处理共线、平行掠碰、垂直边和投影分离', () => {
  const crown = triangle([0,0,0],[1,0,0],[1,0,1])
  const wall = triangle([0.25,0,1],[0.25,0,2],[0.75,0,1])
  const path = seatingPath(crown,wall,z)
  near(path.first,2)
  assert.deepEqual(path.point,[0.25,0,2])
  const across = triangle([0.5,-1,0],[0.5,1,4],[0.5,1,2])
  near(seatingPath(crown,across,z).first,2)
  const apart = triangle([0.25,1e-6,1],[0.25,1e-6,2],[0.75,1e-6,1])
  assert.equal(seatingPath(crown,apart,z).first,undefined)
})

test('斜轴刚体平移与独立的三轴包围盒连续求交结果一致', () => {
  let seed = 121
  const rand = () => (seed = Math.imul(1664525,seed)+1013904223>>>0)/2**32
  const crown = box([-1,-2,-1],[1,2,1])
  const original = crown.positions.slice()
  let hits = 0, misses = 0
  for (let n=0; n<400; n++) {
    const axis = z.map(()=>rand()-0.5), length = Math.hypot(...axis)
    const lo = z.map(()=>Math.fround(rand()*8-4))
    const hi = lo.map(x=>Math.fround(x+rand()*2+0.01))
    let start = 0, end = Infinity
    for (let k=0; k<3; k++) {
      const t0 = (lo[k]-crown.positions[21+k])*length/axis[k]
      const t1 = (hi[k]-crown.positions[k])*length/axis[k]
      start = Math.max(start,Math.min(t0,t1))
      end = Math.min(end,Math.max(t0,t1))
    }
    const path = seatingPath(crown,box(lo,hi),axis)
    if (start>end) {
      assert.equal(path.first,undefined)
      misses++
    } else {
      near(path.first,end)
      assert(path.travel>path.first)
      for (let k=0; k<3; k++) {
        const p = path.point[k], c = p-end*axis[k]/length
        assert(p>=lo[k]-1e-8 && p<=hi[k]+1e-8)
        assert(c>=crown.positions[k]-1e-8 && c<=crown.positions[21+k]+1e-8)
      }
      hits++
    }
  }
  assert(hits>20 && misses>20)
  assert.deepEqual(crown.positions,original)
})

test('连续三角形首触与独立的三维动态分离轴检测一致', () => {
  const dot = (a,b) => a[0]*b[0]+a[1]*b[1]+a[2]*b[2]
  const cross = (a,b) => [a[1]*b[2]-a[2]*b[1],a[2]*b[0]-a[0]*b[2],a[0]*b[1]-a[1]*b[0]]
  const edges = tri => tri.map((v,i)=>v.map((x,k)=>x-tri[(i+1)%3][k]))
  let seed = 154
  const rand = () => (seed = Math.imul(1664525,seed)+1013904223>>>0)/2**32
  const randomPoint = () => z.map(()=>Math.fround(rand()*10-5))
  let hits = 0
  for (let n=0; n<500; n++) {
    const a = z.map(randomPoint), b = z.map(randomPoint), axis = randomPoint()
    // Two face normals plus the nine edge cross products for skew triangles.
    const u = edges(a), v = edges(b)
    const axes = [cross(u[0],u[1]),cross(v[0],v[1]),...u.flatMap(e=>v.map(f=>cross(e,f)))]
    let start = 0, end = Infinity
    for (const dir of axes) {
      const p = a.map(x=>dot(x,dir)), q = b.map(x=>dot(x,dir))
      const speed = dot(axis,dir)/Math.hypot(...axis)
      const t0 = (Math.min(...q)-Math.max(...p))/speed
      const t1 = (Math.max(...q)-Math.min(...p))/speed
      start = Math.max(start,Math.min(t0,t1))
      end = Math.min(end,Math.max(t0,t1))
    }
    const path = seatingPath(triangle(...a),triangle(...b),axis)
    if (start>end) assert.equal(path.first,undefined)
    else {
      near(path.first,end)
      hits++
    }
  }
  assert(hits>100 && hits<400)
})

test('错误轴、失效坐标或越界顶点不能返回路径畅通', () => {
  const a = box([0,0,0],[1,1,1])
  assert.throws(()=>seatingPath(a,a,[1,0]),/方向/)
  assert.throws(()=>seatingPath(a,a,[0,0,0]),/方向/)
  assert.throws(()=>seatingPath(a,a,[1,NaN,0]),/方向/)
  assert.throws(()=>seatingPath(a,{...a,indices:Uint32Array.of(0,1,8)},z),/索引/)
  a.positions[0] = NaN
  assert.throws(()=>seatingPath(a,a,z),/坐标/)
})
