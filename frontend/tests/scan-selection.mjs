import assert from 'node:assert/strict'
import test from 'node:test'
import { selectJawScans } from '../src/lib/scanSelection.ts'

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
