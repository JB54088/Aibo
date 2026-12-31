import assert from 'node:assert/strict'
import test from 'node:test'
import {crownGapMap} from '../src/features/inspection/occlusion.ts'

const scale={low:-0.10,high:0.23,proximal:true}

test('crown display takes the closest available sample, keeping each measured field intact',()=>{
  const opp=new Float32Array([NaN,0.3,0.01,-0.3,99])
  const mesial=new Float32Array([NaN,0.12,NaN,0.01,0.1])
  const distal=new Float32Array([99,0.01,-0.02,NaN,NaN])
  const original=[opp.slice(),mesial.slice(),distal.slice()]
  const {values,colors}=crownGapMap(opp,scale,mesial,distal)
  assert.deepEqual(values,new Float32Array([NaN,0.01,-0.02,-0.3,0.1]))
  assert.deepEqual([opp,mesial,distal],original)
  assert.deepEqual(colors.slice(0,3),new Float32Array([1,.95,.8]))
  assert.equal(colors[8],1)
  assert(colors[7]>colors[10])
  assert.deepEqual(crownGapMap(opp,{...scale,proximal:false},mesial,distal).values,opp)
  assert.deepEqual(crownGapMap(opp,scale,mesial.subarray(1)).values,opp)
})

test('range endpoints only change display colours and never hide negative interference',()=>{
  const data=new Float32Array([-0.9,-0.06,0,0.23,0.24,99,NaN])
  const {colors}=crownGapMap(data,scale)
  assert.equal(colors[2],1)
  assert.equal(colors[6],1)
  assert.equal(colors[7],0)
  assert.equal(colors[9],0)
  assert.deepEqual(colors.slice(12,15),colors.slice(15,18))
  const wider=crownGapMap(data,{...scale,low:-0.2,high:0.3})
  assert(wider.colors[4]>colors[4])
  assert(wider.colors[12]<colors[12])
  assert.deepEqual(wider.values,data)
})
