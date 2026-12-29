import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import Module from 'manifold-3d'
import init, { checked_print_part, open_mesh } from '../generated/wasm/aier_core.js'
import { honeycomb } from '../src/features/model-builder/geometry/honeycomb.ts'

const lib = await Module()
lib.setup()
await init({module_or_path:readFileSync(new URL('../generated/wasm/aier_core_bg.wasm',import.meta.url))})

function fixture(t) {
  const parts = []
  const own = part => { parts.push(part); return part }
  t.after(()=>parts.reverse().forEach(part=>part.delete()))
  const block = own(lib.Manifold.cube([55,50,14]))
  const gap = own(own(lib.Manifold.cube([25,40,18])).translate([15,14,-1]))
  const arch = own(block.subtract(gap))
  function build(wall=2.5,height=9.2,source=arch,variant='connected') {
    const report={baseProfile:'arch'}
    const result=honeycomb(lib,own,source,wall,report,height,variant)
    assert.equal(result.status(),'NoError')
    assert.ok(report.wall>=wall)
    assert.ok(report.cells>=2)
    assert.ok(result.volume()<source.volume())
    assert.equal(result.genus()-source.genus(),report.honeycomb.ports+report.honeycomb.links)
    const floor=own(result.slice(0.01))
    assert.equal(floor.numContour(),report.cells+1)
    const mesh=result.getMesh()
    const checked=checked_print_part(mesh.vertProperties,mesh.triVerts)
    try {
      const bytes=checked.stl()
      const loaded=open_mesh(bytes,'stl')
      try {
        const reload=own(new lib.Manifold(new lib.Mesh({numProp:3,
          vertProperties:loaded.positions(),triVerts:loaded.indices()})))
        assert.equal(reload.status(),'NoError')
        assert.equal(reload.genus(),result.genus())
        assert.ok(Math.abs(reload.volume()-result.volume())<0.01)
      } finally { loaded.free() }
    } finally { checked.free() }
    return { result, report }
  }
  return { own,arch,build }
}

test('大蜂窝保留马蹄开口和上表面，侧孔与连孔实际贯穿并保存在 STL 中', t=>{
  const { arch,build,own }=fixture(t)
  const { result,report }=build()
  const { across,ports,links,diameter }=report.honeycomb
  assert.ok(across>=6 && ports>0 && links>0 && diameter>=2)
  const floor=build(2.5,9.2,arch,'open')
  assert.equal(floor.report.cells,report.cells)
  assert.equal(floor.result.genus(),0)
  assert.ok(result.volume()<floor.result.volume())
  assert.equal(result.rayCast([26,32,-1],[26,32,15]).length,0)
  for (const z of [0.5,2.49,7,12]) {
    const first=own(result.slice(z)), second=own(floor.result.slice(z))
    assert.ok(Math.abs(first.area()-second.area())<1e-5)
    if(z>=7) assert.ok(Math.abs(first.area()-own(arch.slice(z)).area())<1e-5)
  }
  // Sweep the actual outer faces to find holes, excluding the top/bottom.
  let openings=0
  for (let i=1;i<500;i++) {
    const coord=i/10, z=2.6+diameter/2
    for (const [a,b] of [[[-1,coord,z],[0.2,coord,z]],[[56,coord,z],[54.8,coord,z]],
      [[coord,-1,z],[coord,0.2,z]]]) {
      if(floor.result.rayCast(a,b).length && !result.rayCast(a,b).length) openings++
    }
  }
  assert.ok(openings>20)
})

test('4 mm 壁厚及斜裁剪按当前实体校核，薄底座保留底孔且不强行横向打孔', t=>{
  const { arch,build,own }=fixture(t)
  const thick=build(4,12.2)
  assert.ok(thick.report.honeycomb.ports>0)
  const crop=own(arch.trimByPlane([Math.cos(0.13),0,Math.sin(0.13)],27))
  const partial=build(2.5,9.2,crop)
  assert.ok(partial.report.honeycomb.across>=5)
  const thin=build(2.5,6)
  assert.equal(thin.report.honeycomb.ports,0)
  assert.equal(thin.report.honeycomb.links,0)
  assert.throws(()=>build(0.9),/壁厚/)
  assert.throws(()=>build(4.1),/壁厚/)
})
