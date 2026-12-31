// Production worker smoke test. Optional positional arguments are local jaw
// scans. Output stays in memory unless a verification directory is supplied.
import assert from 'node:assert/strict'
import { readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join, extname } from 'node:path'
import { resolveBuild } from '../../frontend/src/features/model-builder/builderRecovery.ts'
import { defaults } from '../../frontend/src/features/model-builder/types.ts'
import { printOptions } from '../../frontend/src/features/model-builder/casePlan.ts'
import { defaults as plan } from '../../frontend/src/features/cases/prescription.ts'
import { checkPattern, readPrint } from './print-topology.mjs'

const dist = new URL('../../frontend/dist/assets/', import.meta.url)
const workers = readdirSync(dist).filter(name => /^builderWorker-.*\.js$/.test(name))
assert.equal(workers.length, 1, 'Run npm run build first')
let reply, id = 0
globalThis.self = {
  postMessage(value, options) { reply = structuredClone(value, options) },
}
globalThis.fetch = async url => {
  assert.equal(new URL(url).protocol, 'file:')
  return new Response(readFileSync(new URL(url)), { headers: { 'Content-Type': 'application/wasm' } })
}
await import(new URL(workers[0], dist))
async function call(action, input = {}, expected = action) {
  await self.onmessage({ data: { action, id: ++id, ...input } })
  assert.equal(reply.id, id)
  assert.equal(reply.action, expected, reply.error)
  return reply
}

function example(preparation = false) {
  const lines = []
  for (let j = 0; j < 17; j++) for (let i = 0; i < 21; i++) {
    const z = preparation ? Math.max(0, 2-Math.hypot(i-10,j-8)) : Math.sin(i / 3) * Math.sin(j / 5)
    lines.push('v ' + i + ' ' + j + ' ' + z)
    const b = j * 21 + i + 1
    if (i && j) {
      lines.push('f ' + [b-22,b-21,b].join(' '))
      lines.push('f ' + [b-22,b,b-1].join(' '))
    }
  }
  return new TextEncoder().encode(lines.join('\n'))
}

// Count boundary loops of the actual planar floor. A reported honeycomb
// cell must remove material and create one additional bottom opening.
function floorLoops({ positions, indices }) {
  const edges = new Map()
  for (let i=0; i<indices.length; i+=3) {
    const tri = indices.subarray(i,i+3)
    if (!tri.every(j => positions[3*j+2] === 0)) continue
    for (let k=0; k<3; k++) {
      const a = tri[k], b = tri[(k+1)%3]
      if (!edges.delete(b+','+a)) edges.set(a+','+b,[a,b])
    }
  }
  const next = new Map(edges.values())
  assert.equal(next.size, edges.size)
  let count = 0
  while (next.size) {
    const start = next.keys().next().value
    let p = start
    do {
      const q = next.get(p)
      assert(next.delete(p), 'broken floor boundary')
      p = q
    } while (p !== start)
    count++
  }
  return count
}

const scans = process.argv.slice(2)
for (const [i, file] of (scans.length ? scans : [null]).entries()) {
  const start = performance.now()
  const src = file ? new Uint8Array(readFileSync(file)) : example()
  const kind = file ? extname(file).toLowerCase().slice(1) : 'obj'
  const { info, geometry } = await call('open', { kind, bytes: src.buffer })
  console.log('scan', i, 'import ms', Math.round(performance.now()-start), info)
  assert(geometry.indices.length)
  await call('export', {}, 'error')
  for (const plate of [false, true]) {
    const settings = plate ? { plate, height: 8, thickness: 2.5, outset: 2, tilt: [1,1,1] } : {}
    const before = performance.now()
    const { report, geometry: g } = await call('build', { settings })
    const { bytes } = await call('export')
    const view = new DataView(bytes.buffer)
    assert.equal(view.getUint32(80,true), report.faces)
    assert.equal(bytes.length, 84+50*report.faces)
    assert.equal(g.indices.length, report.faces*3)
    assert(report.volume > 0 && report.scanFaces < report.faces)
    let bottom = 0
    // Compare every STL corner against the actual preview.
    for (let k=0; k<g.indices.length; ++k) {
      const offset=84+50*Math.floor(k/3)+12+12*(k%3)
      for (let j=0; j<3; ++j) assert.equal(view.getFloat32(offset+j*4,true),g.positions[3*g.indices[k]+j])
      if (view.getFloat32(offset+8,true) === 0) ++bottom
    }
    assert(bottom > 3)
    console.log(plate ? 'plate' : 'horseshoe', Math.round(performance.now()-before), 'ms', report.faces, report.size)
    if (process.env.BUILDER_QA) writeFileSync(join(process.env.BUILDER_QA,(plate?'flat':'arch')+i+'.stl'),bytes)
  }
  if (!file || process.env.BUILDER_ADVANCED) {
    // Match the dedicated worker environment when loading Emscripten.
    globalThis.WorkerGlobalScope = class {}
    // Emscripten uses a sync XHR for file: URLs, fetch for http(s).
    globalThis.XMLHttpRequest = class {
      open(method, url) {
        assert.equal(method, 'GET')
        this.file = new URL(url)
        assert.equal(this.file.protocol, 'file:')
        assert(this.file.pathname.endsWith('.wasm'))
      }
      send() {
        this.response = new Uint8Array(readFileSync(this.file)).buffer
        this.status = 200
        this.onload?.()
      }
    }
    const node = globalThis.process
    const base = { wall: 2, drains: [null,null], diameter: 3, width: 9, depth: 11,
      angle: 0, clearance: 0.12, center: file ? JSON.parse(node.env.BUILDER_CENTERS ?? '[]')[i] : [0,0] }
    async function advanced(finish, params = {}, expected = 'build') {
      try {
        globalThis.process = undefined
        return await call('build',{ settings: { ...params, finish } },expected)
      } finally {
        globalThis.process = node
      }
    }
    for (const mode of ['die','hollow']) {
      if (mode === 'die' && !base.center) continue
      const t0 = performance.now()
      const result = await advanced({ ...base, mode, extra: !file && mode === 'hollow' })
      console.log(mode, Math.round(performance.now()-t0),'ms',result.report)
      if (mode === 'die') assert(result.die.indices.length > 12)
      else {
        assert(result.report.wall >= base.wall)
        assert.equal(result.report.outlets.length,base.drains.length)
        if (!file) assert(result.die.indices.length > 12)
      }
      for (const die of mode === 'die' ? [false,true] : [false]) {
        const { bytes } = await call('export',{ die })
        const g = die ? result.die : result.geometry
        assert.equal(bytes.length,84+50*g.indices.length/3)
        if (node.env.BUILDER_QA) writeFileSync(join(node.env.BUILDER_QA,(die?'insert':mode)+i+'.stl'),bytes)
      }
    }
    const solid = { ...base, mode: 'solid', extra: !!base.center }
    const full = await advanced(solid, { flush: true })
    const slots = floorLoops(full.geometry)
    const honey = { ...solid, mode: 'honeycomb', wall: 2.5 }
    const result = await advanced(honey, { flush: true })
    assert(result.report.cells >= 2 && result.report.wall >= honey.wall)
    assert.equal(floorLoops(result.geometry), slots + result.report.cells)
    assert(result.report.volume < full.report.volume)
    assert.equal((await call('export')).bytes.length,84+50*result.report.faces)
    if (solid.extra) {
      assert(result.die && full.die, result.report.dieError || full.report.dieError)
      assert.equal(result.report.dieVolume,full.report.dieVolume)
      assert.equal((await call('export',{ die:true })).bytes.length,84+50*result.report.dieFaces)
    }
    console.log('Honeycomb openings',result.report.cells,'wall',result.report.wall,
      'extra die faces',result.report.dieFaces)
    // Run the same plan used by the combined workbench. Compare the two
    // manufacturing files at one height so that only the cutouts differ.
    const {finish, ...bed}=printOptions({...plan,die:'一体代型'},false,undefined,[])
    await advanced({...finish,mode:'solid'},bed)
    const intact=readPrint((await call('export')).bytes)
    const patterned=await advanced(finish,bed)
    const saved=readPrint((await call('export')).bytes)
    checkPattern(intact,saved,patterned.report)
    assert(patterned.report.wall>=finish.wall)
    if (!file) assert(patterned.report.honeycomb.ports>0)
    console.log('STL topology',patterned.report.baseProfile,patterned.report.honeycomb,'genus',saved.genus)
    if (!file) {
      // The boundary between regions is oblique to a PCA-aligned arch.
      // Its new cap also limits the inner cavity and the open cells.
      const plane = [Math.cos(.1),0,Math.sin(.1),-4]
      for (const mode of ['solid','honeycomb','hollow']) {
        const crop = await advanced({ ...solid, mode, planes:[plane], drains:[null], wall:1.75 }, { flush:true })
        assert(crop.report.volume < full.report.volume && crop.die)
        if (mode !== 'solid') assert(crop.report.wall >= 1.75)
        if (mode === 'honeycomb') assert(crop.report.cells >= 2)
        const p = crop.geometry.positions
        for (let k=0; k<p.length; k+=3)
          assert(plane[0]*p[k] + plane[2]*p[k+2] >= plane[3] - 1e-5)
      }
      const noCopy = await advanced({ ...honey, center: [1000,1000] }, { flush: true })
      assert(noCopy.report.dieError && !noCopy.die)
      assert.equal(noCopy.report.volume,result.report.volume)
      await call('export')
      await call('export',{ die:true },'error')
      await advanced({ ...honey, wall: 0.1 }, { flush: true }, 'error')
      await call('export', {}, 'error')
    }
    if (!file) {
      // A symmetric preparation on a flat collar. Both loops have the same
      // centroid. Only the full outline distinguishes their STL footprints.
      await call('open', { kind:'obj', bytes: example(true).buffer })
      // The uncut worker path exports directly from Rust. A separate die
      // passes the arch through Manifold which can reorder STL triangles.
      await call('build',{settings:{}})
      const intact = Buffer.from((await call('export')).bytes)
      const ellipse = (a,b) => Array.from({length:64},(_,i) => {
        const t = 2*Math.PI*i/64
        return [10+a*Math.cos(t),8+b*Math.sin(t),0]
      }).flat()
      const margin = ellipse(4.1,3.2)
      const target = { point:[10,8,0], mid:[10,8,0], axis:[1,0,0], range:'全颌', margin }
      const opts = { ...solid, center:null, target, taper:3, offset:0.8 }
      const groove = { width:0.5, gingival:0.5, top:0.5 }
      async function replica(f) {
        const { report, die } = await advanced(f)
        assert(die,report.dieError)
        assert.equal(report.dieMethod,'margin')
        assert.equal(die.boundary.length,margin.length)
        const jaw = Buffer.from((await call('export')).bytes)
        const insert = Buffer.from((await call('export',{die:true})).bytes)
        assert.equal(insert.length,84+50*report.dieFaces)
        // The prepared summit must still occur at its exact scan coordinate.
        const m = report.toScan
        let peak = Infinity
        for (let k=84; k<insert.length; k+=50) for (let j=k+12; j<k+48; j+=12) {
          const point = [0,1,2].map(i => m[i]*insert.readFloatLE(j) + m[i+4]*insert.readFloatLE(j+4) +
            m[i+8]*insert.readFloatLE(j+8) + m[i+12])
          peak = Math.min(peak,Math.hypot(point[0]-10, point[1]-8, point[2]-2))
        }
        assert(peak < 1e-5, 'the preparation summit changed')
        return { jaw, insert, report }
      }
      const first = await replica(opts)
      const variants = [
        await replica({...opts,target:{...target,margin:ellipse(3.2,4.1)}}),
        await replica({...opts,taper:0}), await replica({...opts,offset:1.0}),
        await replica({...opts,groove}),
        await replica({...opts,groove:{...groove,width:0.25}}),
        await replica({...opts,groove:{...groove,gingival:0.25}}),
      ]
      for (const { jaw, insert } of variants) {
        assert(first.jaw.equals(jaw),'copy changed the original arch')
        assert(!first.insert.equals(insert),'die parameter had no effect on STL')
      }
      const [,,,ditched,narrow,shallow] = variants
      assert(ditched.report.grooveVolume > narrow.report.grooveVolume)
      assert(ditched.report.grooveVolume > shallow.report.grooveVolume)
      assert(Math.abs(first.report.dieVolume-ditched.report.dieVolume-ditched.report.grooveVolume) < 0.001)
      const adaptive = { ...opts, groove, offset:0.35, adaptive:true, variableGroove:true }
      const reduced = await replica(adaptive)
      assert(reduced.jaw.equals(first.jaw))
      const fixed = await replica({...adaptive,variableGroove:false})
      assert(!reduced.insert.equals(fixed.insert))
      assert(reduced.report.grooveVolume < fixed.report.grooveVolume)
      assert(reduced.report.contour.path.length > 3 && !reduced.report.contour.adjusted)
      assert(reduced.report.grooveWidths.max < 0.25 && reduced.report.grooveWidths.min > 0)
      assert(reduced.report.grooveWidths.limited > 0)
      assert.equal(reduced.report.grooveAudit.residual,0)
      assert(reduced.report.grooveAudit.cutSamples > 0)
      const split = { ...opts, extra:false, mode:'die', groove }
      for (const clearance of [0.12,0.2]) {
        const { report } = await replica({...split,clearance})
        assert(report.dieTravel > 0 && Math.abs(report.dieGap-clearance) < 0.00001)
      }
      const bad = { ...target, margin:[6,5,0, 14,11,0, 6,11,0, 14,5,0] }
      const rejected = await advanced({...opts,target:bad})
      assert(!rejected.die && /自交/.test(rejected.report.dieError))
      await call('export',{die:true},'error')
      assert(first.jaw.equals(Buffer.from((await call('export')).bytes)))
      const failed = await advanced({...split,target:bad},{},'error')
      await call('export',{},'error')
      await call('export',{die:true},'error')
      const { retry } = resolveBuild({ requested:{ ...defaults(),finish:{...split,target:bad} } },failed)
      const recovered = resolveBuild(retry,await advanced(retry.recovery.settings.finish))
      assert.match(recovered.output.report.dieError,/未开定位孔/)
      await call('export',{die:true},'error')
      assert(intact.equals(Buffer.from((await call('export')).bytes)))
      console.log('Margin profiles, draft, ditch volume, intact summit, socket and stale export checks passed')
    }
  }
  if (!file) {
    const invalid = { mode: 'hollow', wall: 2, drains: [[1000,1000]], diameter: 3 }
    const failed = await call('build', { settings: { finish: invalid } }, 'error')
    await call('export', {}, 'error')
    await call('export', { die: true }, 'error')
    const { retry } = resolveBuild({requested:{...defaults(),finish:invalid}},failed)
    const checked = await call('build',{settings:retry.recovery.settings})
    const actual = resolveBuild(retry,checked).output
    assert.match(actual.report.baseNotice,/实心牙模/)
    assert.equal(actual.settings.finish.mode,'solid')
    assert.equal((await call('export')).bytes.length,84+50*actual.report.faces)
    await call('export',{die:true},'error')
  }
  const invalidBase = await call('build', { settings: { height: -2 } }, 'error')
  assert.equal(invalidBase.baseReady,false)
  await call('export', {}, 'error')
}
await call('open', { kind: 'stl', bytes: new ArrayBuffer(4) }, 'error')
await call('export', {}, 'error')
console.log('Model Builder worker passed')
