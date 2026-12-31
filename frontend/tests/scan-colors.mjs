import assert from 'node:assert/strict'
import test from 'node:test'
import { colorMapper, readAppearance } from '../src/features/cases/scanAppearance.ts'
import { scanBundle, scanTexture, selectPreparationScans } from '../src/features/cases/scanSelection.ts'
import { suggestScans } from '../src/features/model-builder/scanAssignment.ts'

function inFolder(path) {
  const file = new File([],path.split('/').pop())
  Object.defineProperty(file,'webkitRelativePath',{ value:path })
  return file
}

test('分隔符、颌骨名称与大小写不影响上下颌匹配，纹理严格按同目录文件配对', () => {
  for (const [upper,lower] of [['UPPER_JAW','Lower Jaw'],['Maxillary','Mandibular'],['上颌','下颌']]) {
    const top = inFolder('set/new-'+upper+'.ply'), bottom = inFolder('set/new-'+lower+'.ply')
    const texture = inFolder(top.webkitRelativePath+'.PNG')
    const other = inFolder('other/'+texture.name)
    const { images, models } = scanBundle([other,bottom,inFolder('set/new-Total_Jaw1.ply'),texture,top])
    const { scans, bites } = selectPreparationScans(models)
    assert.equal(bites.length,1)
    assert.deepEqual(suggestScans(scans,undefined,0),{ upper:1, lower:0 })
    assert.deepEqual(images,[texture])
    assert.equal(scanTexture(top,[other,texture]),texture)
    assert.equal(scanTexture(bottom,images),undefined)
    assert.equal(scanTexture(top,[other]),undefined)
    assert.equal(scanTexture(top,[texture,inFolder(texture.webkitRelativePath)]),undefined)
  }
})

const bytes = s=>new TextEncoder().encode(s)
const header = (format,props,n=2,faces='')=>bytes([
  'ply','format '+format+' 1.0','comment 口扫', 'element vertex '+n,
  ...props.map(p=>'property '+p),'element face 1','property list uchar int vertex_indices',
  ...(faces ? ['property '+faces] : []),'end_header','',
].join('\r\n'))

test('RGB 顶点色支持两种端序、额外属性和非标准列顺序，按 sRGB 转到线性空间', async () => {
  for (const le of [true,false]) {
    const h = header('binary_'+(le?'little':'big')+'_endian',
      ['double z','float x','uchar green','float y','uint8 red','uchar blue','uchar alpha'])
    const data = new Uint8Array(h.length+40)
    data.set(h)
    const v = new DataView(data.buffer)
    for (let i=0;i<2;i++) {
      const o=h.length+20*i
      v.setFloat64(o,2+i,le)
      v.setFloat32(o+8,0.5+i,le)
      v.setUint8(o+12,128)
      v.setFloat32(o+13,-1,le)
      data.set([i*255,255-i*255,255],o+17)
    }
    const { cloud }=await readAppearance(data)
    assert.equal(cloud.kind,'RGB')
    assert.deepEqual([...cloud.positions],[0.5,-1,2,1.5,-1,3])
    const [r,g,b] = cloud.colors
    assert.equal(r,0)
    assert.equal(b,1)
    assert.ok(Math.abs(g-0.21586)<1e-5)
    assert.equal(cloud.colors[3],1)
    assert.equal(cloud.colors[5],0)
    assert.ok((await readAppearance(data.subarray(0,data.length-2))).warning)
  }
})

const xyz = ['float x','float y','float z']
test('ASCII PLY 颜色随焊接重排、旋转和平移回到对应牙面，新增底座保持中性', async () => {
  const data = Buffer.concat([header('ascii',[...xyz,'uchar diffuse_red','uchar diffuse_green','uchar diffuse_blue']),
    bytes('0 0 0 255 0 0\n1 2 3 0 255 0\n3 0 1 0\n')])
  const { cloud }=await readAppearance(data)
  const map=colorMapper(cloud)
  const colors=map(cloud.positions)
  assert.deepEqual([...colors],[1,0,0,0,1,0])
  assert.notEqual(colors.buffer,cloud.colors.buffer)
  assert.deepEqual([...map(new Float32Array([1,2,3]))],[0,1,0])
  const toScan = [0,1,0,0, -1,0,0,0, 0,0,1,0, 1,2,3,1]
  const preview = new Float32Array([0,0,0, -2.00001,1,-3, 0,0,-10])
  const mapped = map(preview,toScan)
  assert.deepEqual([...mapped],[0,1,0,1,0,0,0.5,0.5,0.5])
  structuredClone(mapped,{transfer:[mapped.buffer]})
  assert.equal(map(preview,toScan)[1],1)
  assert.equal(map(new Float32Array([0,0,0.001])),undefined)
})

test('无色 PLY 不伪造颜色，缺失纹理或损坏坐标独立提示', async () => {
  const plain = header('binary_little_endian',xyz)
  assert.deepEqual(await readAppearance(plain),{})
  const uv = header('binary_little_endian',xyz,3,'list uchar float texcoord')
  assert.match((await readAppearance(uv)).warning,/\.ply\.png/)
  assert.ok((await readAppearance(uv,new Blob())).warning)
  const rgb = header('ascii',[...xyz,'uchar r','uchar g','uchar b'])
  const data = Buffer.concat([rgb,bytes('NaN 1 1 255 0 128\n0 1 1 255 0 128\n')])
  assert.ok((await readAppearance(data)).warning)
})
