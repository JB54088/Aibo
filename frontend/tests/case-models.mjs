import test from 'node:test'
import assert from 'node:assert/strict'
import { Matrix4, Vector3 } from 'three'
import { defaults, calculationKey, validate } from '../src/lib/prescription.ts'
import { centerOfMargin, matchArches, printOptions } from '../src/modelBuilder/casePlan.ts'
import { registeredFinish } from '../src/modelBuilder/range.ts'

test('同一份双颌按几何定位，调换文件顺序、单颌和配准不明确', () => {
  const lower = [-32,-24,-10,32,28,2], upper = [-32,-25,-2,32,27,13]
  assert.deepEqual(matchArches([lower, upper], 'upper'), [{arch:'upper',index:1},{arch:'lower',index:0}])
  assert.equal(matchArches([upper, lower], 'lower')[0].index, 0)
  assert.deepEqual(matchArches([lower], 'lower'), [{arch:'lower',index:0}])
  assert.deepEqual(matchArches([lower, lower], 'upper'), [])
  assert.deepEqual(matchArches([lower, upper, upper], 'upper'), [])
})

test('设计单驱动打印参数，代型只加在预备颌，单冠不重算', () => {
  const inputs = (opts, active = true) => printOptions({...defaults, ...opts}, active, [15,2,3],[0,0,0])
  const base = inputs({})
  assert.equal(base.finish.mode,'honeycomb')
  assert.equal(base.finish.wall,2.5)
  assert.equal(base.finish.extra,true)
  assert.equal(inputs({},false).finish.extra,false)
  assert.equal(base.flush,true)
  const solid = {...defaults, model:'实心',base:'带底座模型',die:'可拆卸代型'}
  assert.equal(inputs(solid).flush,false)
  assert.equal(inputs(solid).finish.mode,'die')
  assert.equal(inputs(solid,false).finish.mode,'solid')
  assert.equal(calculationKey(solid),calculationKey(defaults))
  assert.equal(inputs({model:'空心',wall:'3.2'}).finish.wall,3.2)
  assert.match(validate({...defaults,die:'可拆卸代型'}),/实心/)
  assert.match(validate({...defaults,wall:'0.3'}),/壁厚/)
  assert.equal(validate({...solid,wall:''}),'')
})

test('独立牙模坐标系中定位同一边缘中心，半颌与局部共用扫描裁剪平面', () => {
  const origin = centerOfMargin(new Float32Array([10,1,6, 14,1,6, 12,4,6]))
  assert.deepEqual(origin, [12,2,6])
  for (const rot of [0.2, -2.96]) {
    const m = new Matrix4().makeRotationX(rot).setPosition(14,22,10)
    const toBed = p => new Vector3(...p).applyMatrix4(m.clone().invert())
    const finish = range => registeredFinish(printOptions({...defaults,range},true,origin,[0,0,0]).finish,m.toArray())
    const local = finish('局部'), half = finish('半颌')
    const center = toBed(origin)
    assert.ok(Math.hypot(center.x-local.center[0],center.y-local.center[1]) < 1e-8)
    const keep = (f, point) => f.planes.every(([a,b,c,d])=>toBed(point).dot(new Vector3(a,b,c)) >= d-1e-8)
    assert.equal(keep(local,[27,17,0]),true)
    assert.equal(keep(local,[27,17.1,0]),false)
    assert.equal(keep(half,[-2,17,0]),false)
    assert.equal(keep(half,[1,17,0]),true)
    assert.equal(finish('全颌').planes.length,0)
  }
})
