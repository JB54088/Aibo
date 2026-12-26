import assert from 'node:assert/strict'
import test from 'node:test'
import { checkScans, scanWarnings } from '../src/features/model-builder/scanPreflight.ts'

const lower = { bounds: [-32,-24,-10,32,28,2], issue: '检测到 15 个独立区域' }
const upper = { bounds: [-32,-25,-2,32,27,13], issue: '检测到 17 个独立区域' }
const files = [new File([], 'a.ply'), new File([], 'b.ply')]

test('导入预检按扫描坐标标记双颌，单颌按目标牙位，可直接重新选择牙位', () => {
  const issues = scanWarnings(files, [lower, upper], 16)
  assert.match(issues[0], /^下颌 · a\.ply.*15 个独立区域/)
  assert.match(issues[1], /^上颌 · b\.ply.*17 个独立区域/)
  assert.match(scanWarnings(files, [upper, lower], 46)[0], /^上颌 · a\.ply/)
  const single = files.slice(0, 1)
  assert.match(scanWarnings(single, [lower], 16)[0], /^上颌 · a\.ply/)
  assert.match(scanWarnings(single, [lower], 46)[0], /^下颌 · a\.ply/)
  assert.match(scanWarnings(single, [lower], 0)[0], /^a\.ply/)
})

test('双颌配准不足或文件损坏时不猜测牙颌，正常扫描不提示', () => {
  const a = { ...lower, issue: null }, b = { ...upper, issue: null }
  assert.deepEqual(scanWarnings(files, [a, b], 26), [])
  assert.match(scanWarnings(files, [a,{...b,peripheralOpening:true}], 26)[0],/上颌 · b.ply.*分层裁剪/)
  assert.match(scanWarnings(files, [a, a], 26)[0], /无法区分上下颌/)
  assert.deepEqual(scanWarnings(files, [{issue:'文件损坏'}, b], 26), ['a.ply　文件损坏'])
})

test('重选文件会停止旧预检并忽略迟到的结果，异常退出解除等待', t => {
  const workers = [], results = []
  const original = globalThis.Worker
  t.after(() => {
    if (original) globalThis.Worker = original
    else delete globalThis.Worker
  })
  globalThis.Worker = class {
    constructor() { workers.push(this) }
    postMessage(data) { this.files = data }
    terminate() { this.stopped = true }
  }
  const stop = checkScans(files, r => results.push(r))
  assert.equal(workers[0].files, files)
  stop()
  assert.equal(workers[0].stopped, true)
  checkScans(files.slice(1), r => results.push(r))
  workers[1].onmessage({data:[upper]})
  assert.equal(workers[1].stopped, true)
  workers[0].onmessage({data:[lower,upper]})
  assert.deepEqual(results, [[upper]])
  checkScans(files, r => results.push(r))
  workers[2].onerror()
  workers[2].onmessage({data:null})
  assert.equal(results.length, 2)
  assert.match(results[1], /预检未完成/)
  assert.equal(workers[2].stopped, true)
  let timeout
  t.mock.method(globalThis, 'setTimeout', fn => { timeout = fn })
  checkScans(files, r => results.push(r))
  timeout()
  workers[3].onmessage({data:[lower,upper]})
  assert.equal(workers[3].stopped, true)
  assert.equal(results.length, 3)
  assert.match(results[2], /预检未完成/)
})
