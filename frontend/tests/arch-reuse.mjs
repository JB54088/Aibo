import test from 'node:test'
import assert from 'node:assert/strict'
import { defaults } from '../src/features/cases/prescription.ts'
import { printOptions } from '../src/features/model-builder/casePlan.ts'
import { reconcileJob } from '../src/features/model-builder/archJob.ts'

const file = new File(['arch'], 'scan.ply')
const point = [10, 4, 1]
const mid = [0, 0, 0]
const margin = new Float32Array([10,1,1, 13,6,1, 7,5,1])
function job(target, changes = {}, ring = margin, center = point) {
  return { file, sample:false, tooth:26,
    initial:printOptions({ ...defaults, ...changes }, target, [...center], [...mid], ring) }
}

test('changing a die, groove or margin invalidates only the arch that consumes it', () => {
  const upper = job(true), lower = job(false)
  const adjusted = margin.slice()
  adjusted[0] += 0.001
  adjusted[3] -= 0.001
  for (const [plan, points] of [
    [{ groove:'否' }], [{ width:'0.3' }], [{ gingival:'0.65' }], [{ top:'0.75' }],
    [{ die:'一体代型' }], [{}, adjusted],
  ]) {
    const changed = job(true, plan, points)
    assert.equal(reconcileJob(upper, changed), changed)
    assert.equal(reconcileJob(lower, job(false, plan, points)), lower)
  }
  assert.equal(reconcileJob(upper, job(true, {}, margin.slice())), upper)
  const noGroove = job(true, { groove:'否' })
  assert.equal(reconcileJob(noGroove, job(true, { groove:'否', width:'0.9' })), noGroove)
})

test('shared changes and moving the local crop invalidate both arches', () => {
  for (const target of [true, false]) {
    const last = job(target)
    for (const plan of [{ model:'实心' }, { range:'半颌' }, { base:'带底座模型' }, { wall:'3.0' }]) {
      const current = job(target, plan)
      assert.equal(reconcileJob(last, current), current)
    }
    const crop = job(target, { range:'局部' })
    const moved = job(target, { range:'局部' }, margin, [11,4,1])
    assert.equal(reconcileJob(crop, moved), moved)
  }
})

test('new file, sample mode, tooth or missing job cannot reuse the previous request', () => {
  const last = job(false)
  assert.equal(reconcileJob(last, undefined), undefined)
  assert.equal(reconcileJob(undefined, last), last)
  for (const changes of [{file:new File(['arch'], file.name)}, {tooth:27}, {sample:true}]) {
    const next = { ...job(false), ...changes }
    assert.equal(reconcileJob(last, next), next)
  }
})

test('identical preparation reuses the loaded source, edits and undo invalidate it', () => {
  const prep = { source:0, vertexCount:30, triangleCount:40, ids:Uint32Array.of(9),
    before:Float32Array.of(1,2,3), after:Float32Array.of(1,2,3.2) }
  const last = { ...job(true), preparation:prep }
  assert.equal(reconcileJob(last, { ...job(true), preparation:structuredClone(prep) }), last)
  const next = { ...job(true, { width:'0.35' }), preparation:structuredClone(prep) }
  const changed = reconcileJob(last, next)
  assert.equal(changed.preparation, prep)
  assert.equal(changed.initial, next.initial)
  assert.equal(reconcileJob(changed, next), changed)
  for (const key of Object.keys(prep)) {
    const edit = structuredClone(prep)
    if (typeof edit[key] === 'number') edit[key]++
    else edit[key][0]++
    const current = { ...job(true), preparation:edit }
    assert.equal(reconcileJob(last, current), current)
  }
  const undo = job(true)
  assert.equal(reconcileJob(last, undo), undo)
  assert.equal(reconcileJob(undo, last), last)
})
