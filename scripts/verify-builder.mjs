// Production worker smoke test. Optional positional arguments are local jaw
// scans. Output stays in memory unless a verification directory is supplied.
import assert from 'node:assert/strict'
import { readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join, extname } from 'node:path'

const dist = new URL('../frontend/dist/assets/', import.meta.url)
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

function example() {
  const lines = []
  for (let j = 0; j < 17; j++) for (let i = 0; i < 21; i++) {
    lines.push('v ' + i + ' ' + j + ' ' + Math.sin(i / 3) * Math.sin(j / 5))
    const b = j * 21 + i + 1
    if (i && j) {
      lines.push('f ' + [b-22,b-21,b].join(' '))
      lines.push('f ' + [b-22,b,b-1].join(' '))
    }
  }
  return new TextEncoder().encode(lines.join('\n'))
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
    for (const mode of ['die','hollow']) {
      if (mode === 'die' && !base.center) continue
      const t0 = performance.now()
      let result
      try {
        globalThis.process = undefined
        result = await call('build',{ settings: { finish: { ...base, mode } } })
      } finally {
        globalThis.process = node
      }
      console.log(mode, Math.round(performance.now()-t0),'ms',result.report)
      if (mode === 'die') assert(result.die.indices.length > 12)
      else {
        assert(result.report.wall >= base.wall)
        assert.equal(result.report.outlets.length,base.drains.length)
      }
      for (const die of mode === 'die' ? [false,true] : [false]) {
        const { bytes } = await call('export',{ die })
        const g = die ? result.die : result.geometry
        assert.equal(bytes.length,84+50*g.indices.length/3)
        if (node.env.BUILDER_QA) writeFileSync(join(node.env.BUILDER_QA,(die?'insert':mode)+i+'.stl'),bytes)
      }
    }
  }
  if (!file) {
    const invalid = { mode: 'hollow', wall: 2, drains: [[1000,1000]], diameter: 3 }
    await call('build', { settings: { finish: invalid } }, 'error')
    await call('export', {}, 'error')
    await call('export', { die: true }, 'error')
  }
  await call('build', { settings: { height: -2 } }, 'error')
  await call('export', {}, 'error')
}
await call('open', { kind: 'stl', bytes: new ArrayBuffer(4) }, 'error')
await call('export', {}, 'error')
console.log('Model Builder worker passed')
