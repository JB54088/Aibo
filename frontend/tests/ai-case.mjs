import test from 'node:test'
import assert from 'node:assert/strict'
import {readAiCase} from '../src/features/cases/aiCase.ts'

const file = (name, data='mesh', dir='folder/') => {
  const entry = new File([data], name)
  if (dir) Object.defineProperty(entry,'webkitRelativePath',{value:dir+name})
  return entry
}
const basic = () => [file('tooth_crown.stl'), file('lower.ply'), file('upper.ply')]
const box = n => file('label_'+n+'_oriented_bbox.ply')
const segment = n => file('label_'+n+'.ply', 'ply', 'folder/segments/')
const header = (format, n, count) => [
  'ply','format '+format+' 1.0','comment 含颜色的边缘线','element vertex '+n,
  'property double y','property float x','property uchar red','property double z',
  'element edge '+count,'property int vertex1','property int vertex2','end_header','',
].join('\r\n')
const coordinates = ['0 0 0 1','2 2 0 1','2 0 0 1','0 2 0 1']
const edges = ['1 3','3 0','2 1','0 2']
const loop = (p=coordinates, e=edges) => file('ex_line.ply',
  header('ascii',p.length,e.length) + p.concat(e).join('\n'))
const expected = new Float32Array([0,0,1,0,2,1,2,2,1,2,0,1])
const axis = data => file('direction.txt',data)

test('识别同目录最终冠、FDI、双颌、贴图与分牙，按边恢复乱序边缘环', async () => {
  const [crown,lower,upper] = basic()
  const die=file('DieMesh.ply'), texture=file('upper.ply.png'), a=segment(15), b=segment(17)
  const result=await readAiCase([
    file('crown.ply'),lower,texture,b,file('prepared.ply'),box(16),upper,loop(),
    axis('axis_i:[0,3,-4]\r\naxis_buccal:[1,0,0]'),a,die,crown,file('arch_line.ply'),
  ])
  assert.equal(result.crown,crown)
  assert.equal(result.scans[0],upper)
  assert.equal(result.scans[1],lower)
  assert.equal(result.preparation,die)
  assert.equal(result.tooth,16)
  assert.equal(result.images[0],texture)
  assert.deepEqual(result.axis,[0,.6,-.8])
  assert.deepEqual(result.margin,expected)
  assert.deepEqual(result.segments.map(s=>s.tooth),[15,17])
  assert.equal(result.segments[1].file,b)
  assert.equal(result.skipped,3)
})

test('非编号病例不从分牙或上次选择推测目标；编号的下颌最终冠可用 prepared.ply', async () => {
  const prep=file('prepared.ply')
  const unnamed=await readAiCase([...basic(),segment(35)])
  assert.equal(unnamed.tooth,undefined)
  assert.equal(unnamed.margin,undefined)
  const named=await readAiCase([file('47_TOOTH_CROWN.STL'),file('UpperJaw.ply'),file('LowerJaw.ply'),prep])
  assert.equal(named.tooth,47)
  assert.equal(named.preparation,prep)
})

test('保留普通三文件、单颗牙冠和双颌导入路径，初始 PLY 不作为 AI 最终冠', async () => {
  const ordinary = name => file(name,'mesh','')
  for(const files of [
    [ordinary('crown.ply')], [ordinary('tooth_crown.stl')], [file('tooth_crown.stl')],
    [file('prepared.ply'),file('upper.ply'),file('lower.ply')],
    ['upper.ply','lower.ply','tooth_crown.stl'].map(ordinary),
    ['upper.ply','lower.ply','crown.stl'].map(ordinary),basic().slice(1),
  ]) assert.equal(await readAiCase(files),undefined)
  await assert.rejects(readAiCase([...basic().slice(1),file('crown.ply'),box(16)]),/未找到最终牙冠/)
})

test('多病例、重复输入、错配牙位、不同扫描组与残缺输入均须拒绝', async () => {
  for(const files of [
    [...basic(),box(16),box(26)], [...basic(),box(19)],
    [...basic(),axis('axis_i:[1,0,0]'),axis('axis_i:[1,0,0]')],
    [...basic(),segment(16),segment(16)], [...basic(),file('upper.ply')],
    [...basic(),file('tooth_crown.stl','mesh','second/')],
    [...basic(),file('other.stl')], [...basic(),file('direction.txt','axis_i:[0,0,1]','other/')],
    [...basic(),file('label_17.ply','mesh','other/segments/')],
    [file('tooth_crown_16.stl'),...basic().slice(1),box(26)],
    [file('tooth_crown.stl'),file('a_upper.ply'),file('b_lower.ply')],
    basic().slice(0,2), [...basic(),file('DieMesh.ply','')],
  ]) await assert.rejects(readAiCase(files))
})

test('拒绝断线、多个独立环、退化边、分叉、非法坐标或就位方向', async () => {
  const check = f => assert.rejects(readAiCase([...basic(),f]))
  await check(loop(coordinates,edges.slice(1)))
  await check(loop([...coordinates,'3 3 0 1','2 3 0 1'],['0 1','1 2','2 0','3 4','4 5','5 3']))
  for(const bad of ['0 0','2 3','5 2','0 3','x 3','-1 2','1.2 2']) await check(loop(coordinates,[...edges.slice(0,3),bad]))
  await check(loop(['NaN 0 0 0',...coordinates.slice(1)]))
  await check(loop(['0 0 0 0','1 0 0 0','2 0 0 0','3 0 0 0']))
  await check(loop(['1e60 1 0 0',...coordinates.slice(1)]))
  await check(loop(coordinates,['0 1','1 2','2 3','3 0']))
  await check(loop([...coordinates.slice(0,3),coordinates[0]]))
  for(const txt of ['axis_buccal:[0,1,0]','axis_i:[0,0,0]','axis_i:[1,,1]','axis_i:[0,1,NaN]','axis_i:[0,1,2]\naxis_i:[0,1,2]'])
    await check(axis(txt))
})

test('二进制大小端 PLY 都按字节偏移解析，截断时不得继续导入', async () => {
  for(const le of [true,false]){
    const head=new TextEncoder().encode(header(le?'binary_little_endian':'binary_big_endian',4,4))
    const bytes=new Uint8Array(head.length+4*(21+8))
    bytes.set(head)
    const dv=new DataView(bytes.buffer)
    let k=head.length
    for(const row of coordinates){
      const [y,x,r,z]=row.split(' ').map(Number)
      dv.setFloat64(k,y,le);dv.setFloat32(k+8,x,le);dv.setUint8(k+12,r);dv.setFloat64(k+13,z,le)
      k+=21
    }
    for(const row of edges){
      const [a,b]=row.split(' ').map(Number)
      dv.setInt32(k,a,le);dv.setInt32(k+4,b,le);k+=8
    }
    const result=await readAiCase([...basic(),file('ex_line.ply',bytes)])
    assert.deepEqual(result.margin,expected)
    await assert.rejects(readAiCase([...basic(),file('ex_line.ply',bytes.slice(0,-1))]),/边缘线数据/)
  }
})
