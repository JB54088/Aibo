import assert from 'node:assert/strict'
import test from 'node:test'
import { preparePrintPreview } from '../src/features/model-builder/geometry/printPreview.ts'
import { printStructure } from '../src/features/model-builder/format.ts'

test('print creases preserve exact STL corners, normals and the reversible fit mapping',()=>{
  // A floor, two perpendicular walls and an inset horizontal ceiling.
  const positions=new Float32Array([
    0,0,0, 2,0,0, 2,2,0, 0,2,0,
    0,0,4, 2,0,4, 2,2,4, 0,2,4,
  ])
  const indices=new Uint32Array([0,2,1, 0,3,2, 0,1,5, 0,5,4, 1,2,6, 1,6,5, 4,6,5, 4,7,6])
  const geometry={positions,indices:indices.slice()}
  preparePrintPreview(geometry,9.2,true)
  const {normals,tones,floorSources}=geometry
  assert.equal(geometry.positions.length,positions.length+3*floorSources.length)
  assert.equal(geometry.indices.length,indices.length)
  for (let i=0;i<indices.length;i++) {
    const k=geometry.indices[i]
    assert.equal(k>=8 ? floorSources[k-8] : k,indices[i])
    assert.deepEqual(geometry.positions.subarray(3*k,3*k+3),positions.subarray(3*indices[i],3*indices[i]+3))
    assert.deepEqual(Array.from(normals.subarray(3*k,3*k+3)),i<6 || i>=18 ? [0,0,-1] : i<12 ? [0,-1,0] : [1,0,0])
    assert.equal(tones[3*k]<1,i>=18)
  }
  const solid={positions,indices:indices.slice()}
  preparePrintPreview(solid,6)
  assert(!solid.tones)
})

test('show actual port counts, including an undrilled compact pattern',()=>{
  const report={baseProfile:'arch',cells:12,honeycomb:{across:7.2,ports:8,links:5,diameter:2.2}}
  assert.equal(printStructure(report),'马蹄形直壁 · 12 个蜂窝孔 · 8 个侧孔 · 5 处孔间连通')
  assert.match(printStructure({...report,honeycomb:{ports:0,links:0}}),/未开侧孔/)
  assert.doesNotMatch(printStructure({baseProfile:'direct'}),/蜂窝|侧孔/)
})
