import assert from 'node:assert/strict'
import test from 'node:test'
import { selectJawScans, scanBundle } from '../src/lib/scanSelection.ts'
import { assignScan, suggestScans } from '../src/features/model-builder/scanAssignment.ts'

const file = name => new File([],name+'.ply')
const pair = [file('A-LowerJaw'),file('A-UpperJaw')]
const bites = [file('A-TotalJaw0'),file('A-TotalJaw1')]
test('同一病例选择全部 PLY 时从牙模中分离咬合记录，保留原始文件和牙颌顺序', () => {
  assert.deepEqual(selectJawScans([pair[0],...bites,pair[1]]), {scans:pair, bites})
  assert.deepEqual(selectJawScans([bites[0],...pair]), {scans:pair,bites:[bites[0]]})
})
test('不隐式丢弃其他病例、重复牙颌、缺颌或不明来源的扫描', () => {
  for (const files of [pair, bites, [pair[0],...bites], [...pair,file('B-TotalJaw0')],
    [...pair,...bites,file('A-Other')], [...pair,...bites,pair[0]]]) {
    assert.deepEqual(selectJawScans(files), {scans:files, bites:[]})
  }
})

test('混合导入只读取网格、同名纹理和病例记录，略过截图和扫描仪工程文件', () => {
  const texture = new File([], 'A-UpperJaw.ply.png')
  const record = new File([], 'A.scanInfo')
  const extras = ['A-UpperJawView.png','x.png','B.ply.png','x.dentalProject','x.dpro'].map(n=>new File([],n))
  const {models,images,xml,skipped} = scanBundle([...pair,...bites,texture,record,...extras])
  assert.deepEqual(models,[...pair,...bites])
  assert.deepEqual(images,[texture])
  assert.deepEqual(xml,[record])
  assert.equal(skipped,extras.length)
  assert.throws(()=>scanBundle(extras),/没有找到/)
  assert.throws(()=>scanBundle([...pair,record,new File([],'B.scanInfo')]),/多份病例/)
})

test('新文件名与扩展名无需病例名单，跨目录的同名口扫不合并', () => {
  for (const names of [['321_upper.STL','321_lower.STL','321_bite01.STL'],
    ['new-上颌.obj','new-下颌.obj','new-咬合.obj'],['UpperJaw.ply','LowerJaw.ply','TotalJaw0.ply']]) {
    const scans=names.map(n=>new File([],n))
    assert.deepEqual(selectJawScans(scans).scans,scans.slice(0,2))
    assert.deepEqual(suggestScans(scans,undefined,0),{upper:0,lower:1})
    Object.defineProperty(scans[2],'webkitRelativePath',{value:'B/'+scans[2].name})
    assert.equal(selectJawScans(scans).bites.length,0)
  }
})

test('不同病例前缀或目录的两份扫描即使高度不同也需手动指定', () => {
  const checks = [0,8].map(z => ({bounds:[0,0,z,18,14,z+3],issue:null}))
  const none = {upper:-1,lower:-1}
  assert.deepEqual(suggestScans([file('A_upper'),file('B_lower')],checks,0),none)
  for (const scans of [[file('lower'),file('upper')], [file('new1'),file('new2')]]) {
    scans.forEach((f,i)=>Object.defineProperty(f,'webkitRelativePath',{value:'root/'+i+'/'+f.name}))
    assert.deepEqual(suggestScans(scans,checks,0),none)
  }
})

test('独立牙模允许无牙号、未配准及多来源的口扫，手动映射不能重复分配', () => {
  const unknown = [file('new1'),file('new2')]
  const bounds = {bounds:[0,0,0,18,14,2],issue:null}
  const none = {upper:-1,lower:-1}
  assert.deepEqual(suggestScans(unknown,[bounds,bounds],0),none)
  assert.deepEqual(suggestScans(unknown,[bounds,{...bounds,bounds:[0,0,8,18,14,13]}],0),{upper:1,lower:0})
  assert.deepEqual(suggestScans([pair[0]],undefined,0),{upper:-1,lower:0})
  assert.deepEqual(suggestScans(bites,undefined,26),none)
  assert.deepEqual(suggestScans([...unknown,file('unknown')],undefined,0),none)
  const both = assignScan(assignScan(none,'upper',0),'lower',1)
  assert.deepEqual(assignScan(both,'upper',1),{upper:1,lower:0})
  assert.deepEqual(assignScan(both,'upper',-1),{upper:-1,lower:1})
})
