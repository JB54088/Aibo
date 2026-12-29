import assert from 'node:assert/strict'
import test from 'node:test'
import { defaults } from '../src/features/model-builder/types.ts'
import { partFilename, resolveBuild } from '../src/features/model-builder/builderRecovery.ts'
import { registeredFinish } from '../src/features/model-builder/geometry/range.ts'

// Protocol tests: only worker responses carrying a checked mesh may create
// an output. Geometry and actual STL validation live in verify-builder.mjs.
const mesh = { positions: new Float32Array(), indices: new Uint32Array() }
const built = (report = {}, die) => ({ id:1, action:'build', geometry:mesh, report, die })
const failed = error => ({ id:1, action:'error', error })
const reason = 'Error: 开沟后代型出现独立碎片'
function plan(mode, range = '局部') {
  const o = defaults()
  o.height = 8.5
  o.tilt = [3,-4,20]
  o.finish = { ...o.finish, mode, extra:mode !== 'die', wall:2.5, drains:[[1,2],null],
    target: { point:[12,3,7], range, mid:[0,0,0], axis:[1,0,0], margin:[10,1,6,14,1,5,12,4,7] },
    groove:{ width:0.5, gingival:0.5, top:0.5 } }
  return o
}

test('额外代型失败直接保留已通过检查的牙弓，单独导出不混用代型', () => {
  for (const mode of ['solid','honeycomb','hollow']) {
    const requested = plan(mode)
    const { output } = resolveBuild({ requested }, built({ dieError:reason, volume:35 }))
    assert.equal(output.geometry, mesh)
    assert.equal(output.requested, requested)
    assert.equal(output.settings.finish.extra, false)
    assert.equal(output.settings.finish.mode, mode)
    assert.equal(output.settings.finish.wall, 2.5)
    assert.deepEqual(output.settings.finish.drains, [[1,2],null])
    assert.equal(output.report.volume, 35)
    assert.match(output.report.dieError, /额外代型未生成。开沟后代型出现独立碎片/)
    assert.equal(partFilename('lower', output, true), undefined)
    assert.equal(partFilename('lower', output, false), 'Aibo-lower-'+mode+'-arch-only.stl')
    assert.equal(requested.finish.extra, true)
  }
})

test('可拆卸代型失败只重算一次无孔实心牙弓，保留定位与裁剪，不发布未验证的原牙模', () => {
  const m = [0,1,0,0,-1,0,0,0,0,0,1,0,3,-7,4,1]
  for (const range of ['全颌','半颌','局部']) {
    const requested = plan('die',range)
    const before = structuredClone(requested)
    const { retry, output } = resolveBuild({ requested }, failed(reason))
    assert.equal(output, undefined)
    const s = retry.recovery.settings
    assert.equal(s.finish.mode, 'solid')
    assert.equal(s.finish.extra, false)
    assert.equal(s.finish.groove, undefined)
    assert.equal(s.height, 8.5)
    assert.deepEqual(s.tilt, [3,-4,20])
    assert.deepEqual(registeredFinish(s.finish,m).planes, registeredFinish(requested.finish,m).planes)
    const base = resolveBuild(retry, built()).output
    assert.equal(base.requested, requested)
    assert.equal(base.settings, s)
    assert.match(base.report.dieError, /未开定位孔.*独立碎片/)
    assert.equal(partFilename('upper', base, false), 'Aibo-upper-solid-arch-only.stl')
    assert.equal(partFilename('upper', base, true), undefined)
    assert.deepEqual(requested, before)
    const bad = resolveBuild(retry, failed('底座自交'))
    assert.match(bad.error, /独立碎片.*底座自交/)
    assert.equal(bad.output, undefined)
    assert.equal(bad.retry, undefined)
  }
})

test('底座自身失败、内核中断和意外代型数据不能视作正常产物', () => {
  assert.deepEqual(resolveBuild({ requested:defaults() }, failed('未封闭')), {error:'未封闭'})
  const requested = plan('die')
  assert.deepEqual(resolveBuild({ requested }, failed('RuntimeError: trap')), {error:'RuntimeError: trap'})
  const { retry } = resolveBuild({ requested }, built({ dieTravel:12 }))
  assert.equal(resolveBuild(retry, built({dieTravel:12})).output, undefined)
  assert.equal(resolveBuild(retry, built({}, mesh)).output, undefined)
  assert.equal(resolveBuild({ requested }, built({dieError:reason}, mesh)).output, undefined)
})

test('新一轮完整代型结果恢复正确的配套文件名', () => {
  const requested = plan('die')
  const { output } = resolveBuild({ requested }, built({ dieTravel:7 }, mesh))
  assert.equal(output.settings, requested)
  assert.equal(output.report.dieError, undefined)
  assert.equal(partFilename('upper', output, true),'Aibo-upper-insert.stl')
  assert.equal(partFilename('upper', output, false),'Aibo-upper-socket.stl')
})

test('已核验原牙弓时，复杂结构失败先保留裁剪范围，裁剪失败再明确提供全颌实心备选', () => {
  for (const mode of ['hollow','honeycomb']) {
    const requested = plan(mode)
    requested.finish.extra = false
    const checked = { ...failed('可用高度不足'),baseReady:true }
    const { retry } = resolveBuild({requested},checked)
    assert.equal(retry.recovery.settings.finish.mode,'solid')
    assert.equal(retry.recovery.settings.finish.target.range,'局部')
    const partial = resolveBuild(retry,built()).output
    assert.match(partial.report.baseNotice,/原范围实心/)
    assert.equal(partial.report.dieError,undefined)
    assert.equal(partFilename('lower',partial,false),'Aibo-lower-solid-alternative.stl')
    const full = resolveBuild(retry,{...checked,error:'裁剪产生多个独立区域'}).retry
    assert.equal(full.recovery.settings.finish.target,undefined)
    assert.equal(full.recovery.settings.height,requested.height)
    const output = resolveBuild(full,built()).output
    assert.equal(partFilename('lower',output,false),'Aibo-lower-solid-full-alternative.stl')
    assert.equal(partFilename('lower',output,true),undefined)
    assert.match(output.report.baseNotice,/完整口扫范围.*裁剪产生多个独立区域/)
    assert.equal(resolveBuild(full,checked).retry,undefined)
    assert.equal(resolveBuild({requested},{...checked,baseReady:false}).retry,undefined)
    assert.equal(requested.finish.mode,mode)
    assert.equal(requested.finish.target.range,'局部')
  }
})
