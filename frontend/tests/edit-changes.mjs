import {test} from 'node:test'
import assert from 'node:assert/strict'
import {keepMesh,sameMesh,sameMask,sameValues} from '../src/features/cases/editChanges.ts'

test('a streamed dab cannot mutate the exit checkpoint, exact undo is clean',()=>{
  const mesh={
    positions:Float32Array.of(0,0,0, 1,0,0, 0,1,0),
    indices:Uint32Array.of(0,1,2),
    normals:Float32Array.of(0,0,1, 0,0,1, 0,0,1),
  }
  const start=keepMesh(mesh)
  mesh.positions[2]=0.001
  mesh.normals[0]=0.01
  assert.equal(start.positions[2],0)
  assert.equal(start.normals[0],0)
  assert.equal(sameMesh(mesh,start),false)
  mesh.positions[2]=0
  assert.equal(sameMesh(mesh,start),true)
  assert.equal(sameMesh({...mesh,indices:Uint32Array.of(0,2,1)},start),false)
  assert.equal(sameMesh(null,start),false)
})

test('ignore loading of an empty mask and axis roundoff, detect actual edits',()=>{
  assert(sameMask(null,new Float32Array(10)))
  assert(!sameMask(null,Float32Array.of(0,0.1)))
  assert(!sameMask(Float32Array.of(1,0),Float32Array.of(0,1)))
  assert(sameValues([0,0,1],[1e-9,0,1],1e-7))
  assert(!sameValues([0,0,1],[0.01,0,1],1e-7))
  assert(!sameValues([0,0,1],[NaN,0,1],1e-7))
})
