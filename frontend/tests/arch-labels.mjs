import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import init, { ModelBuilder, checked_print_part, open_mesh } from '../generated/wasm/aier_core.js'
import { archTeeth, bindTeeth } from '../src/features/model-builder/teeth.ts'

await init({module_or_path:readFileSync(new URL('../generated/wasm/aier_core_bg.wasm', import.meta.url))})

function pack(parts) {
  const points = new Float32Array(parts.reduce((n, p) => n + p.length, 0))
  let offset = 0
  const ends = Uint32Array.from(parts, part => {
    points.set(part, offset)
    offset += part.length
    return offset / 3
  })
  return {points, ends}
}

// A continuous saddle with twelve individually labelled crests. The face
// indices join adjacent crests, so the labels cannot come from components.
function fixture() {
  const rows = [], parts = Array.from({length:12}, () => [])
  const width = 73
  for (let y = 0; y <= 24; y++) for (let x = 0; x < width; x++) {
    const r = Math.hypot(x % 6 - 3, y - 12)
    // OBJ retains doubles, while WASM receives Float32 labels. These
    // coordinates straddle 0.001 mm hash buckets after rounding.
    const p = [x - 30 + 0.00050001, y - 8, 12 + Math.max(0, 4 - r)]
    rows.push('v ' + p.join(' '))
    if (r < 3) parts[Math.floor(x / 6)].push(...p)
    if (!x || !y) continue
    const v = y * width + x + 1
    rows.push('f ' + [v-width-1,v-width,v].join(' '), 'f ' + [v-width-1,v,v-1].join(' '))
  }
  return {bytes:new TextEncoder().encode(rows.join('\n')), ...pack(parts)}
}

test('分牙按分段累计顶点数绑定真实口扫坐标，拒绝缺段、错位和非法点', t => {
  const {bytes, points, ends} = fixture()
  const jaw = new ModelBuilder(bytes, 'obj')
  t.after(() => jaw.free())
  const original = jaw.positions()
  const bind = (p, e) => jaw.bind_teeth(p, e)
  const malformed = [
    [points.subarray(0, -1), ends],
    [points, ends.map((n,i) => i === 0 ? 11 : n)],
    [points, ends.map((n,i) => i === 5 ? ends[4] : n)],
    [points, ends.map((n,i) => i === ends.length - 1 ? n + 1 : n)],
    [points.subarray(0, 3*ends[10]), ends.subarray(0, 11)],
    [points.map((n,i) => i === 5 ? NaN : n), ends],
    [points.map(n => n + 100), ends],
    [points.map((_,i) => points[i % (3*ends[0])]), ends],
  ]
  for (const [p,e] of malformed) assert.throws(() => bind(p,e), /分牙/)
  bind(points, ends)
  assert.deepEqual(jaw.positions(), original)
})

async function bindArch(jaw, path, side) {
  const dir = join(path, 'segments')
  const labels = readdirSync(dir).filter(n => /^label_[1-4][1-8]\.ply$/i.test(n))
  const teeth = archTeeth(side,16,labels.map(name => ({
    tooth:Number(name.slice(6,8)), file:new File([readFileSync(join(dir,name))],name),
  })))
  let bound
  const notice = await bindTeeth({
    bind_teeth(points, ends) {
      jaw.bind_teeth(points,ends)
      bound = {points,ends}
    },
  }, teeth, open_mesh)
  assert.equal(notice,undefined)
  return bound
}

// Reconstruct both sets of points independently in the input frame. Search
// by sorted X first so all labels can be checked, including distal molars.
function scanLookup(vertices, m) {
  const points = []
  for (let i=0; i<vertices.length; i+=3) {
    const x=vertices[i], y=vertices[i+1], z=vertices[i+2]
    points.push([0,1,2].map(k => m[k]*x + m[k+4]*y + m[k+8]*z + m[k+12]))
  }
  points.sort((a,b) => a[0]-b[0])
  return ([x,y,z], radius=1e-5) => {
    let lo=0, hi=points.length, best
    while (lo<hi) {
      const mid=(lo+hi)>>>1
      if (points[mid][0]<x-radius) lo=mid+1
      else hi=mid
    }
    for (let i=lo; i<points.length && points[i][0]<=x+radius; i++) {
      const [a,b,c]=points[i], d=Math.hypot(a-x,b-y,c-z)
      if (d<=radius) { best=points[i]; radius=d }
    }
    return best
  }
}

const folder = process.env.AIBO_AI_CASE

for (const side of ['upper','lower']) test('AC01 '+side+' 在两种底座下完整保留分牙，STL 重新载入通过闭合、连通与自交检查',
  {skip:!folder && '设置 AIBO_AI_CASE 指向本地 AC01 目录以运行实测'}, async t => {
    const jaw = new ModelBuilder(readFileSync(join(folder,side+'.ply')), 'ply')
    t.after(() => jaw.free())
    const info = JSON.parse(jaw.details())
    const source = scanLookup(jaw.positions(), info.sourceToScan)
    const {points, ends} = await bindArch(jaw,folder,side)
    assert.equal(ends.length,side==='upper'?15:16)
    const expected = []
    let repaired = 0
    for (let i=0; i<points.length; i+=3) {
      const p = points.subarray(i, i+3)
      let match = source(p)
      if (!match) {
        // Only the existing, bounded scan::fix_folds repair can precede
        // labelling. The subsequent trim and print must keep that exact point.
        match = source(p, 0.10001)
        repaired++
      }
      if (!match) assert.fail('分牙点未在修复后原始口扫中找到，索引 ' + i/3)
      expected.push(match)
    }
    assert(repaired <= info.repaired)
    const profiles = []
    for (const flush of [false,true]) {
      const result = JSON.parse(jaw.generate(JSON.stringify({automatic:true,flush})))
      assert.equal(result.sidewall,'guided')
      assert.equal(result.labeledTeeth,ends.length)
      assert.equal(result.labeledPoints,expected.length)
      assert.equal(result.unmatchedPoints,0)
      assert(Number.isInteger(result.trimmedHighPoints) && result.trimmedHighPoints>=0)
      if (side==='upper') assert.equal(result.trimmedHighPoints,0)
      profiles.push(result.baseProfile)
      assert(result.gingivalBand>0 && result.retained>=0.55 && result.retained<=1)
      const bytes = jaw.stl()
      assert.equal(bytes.length,84+50*result.faces)
      const stl = open_mesh(bytes,'stl')
      let checked
      try {
        assert.equal(stl.triangle_count,result.faces)
        const vertices = stl.positions()
        checked = checked_print_part(vertices,stl.indices())
        assert(result.volume>0 && Math.abs(checked.volume()-result.volume)<1e-5)
        const printed = scanLookup(vertices,result.toScan)
        let missing = 0, floor = Infinity, base = 0
        for (const p of expected) if (!printed(p)) missing++
        for (let i=2; i<vertices.length; i+=3) {
          floor=Math.min(floor,vertices[i])
          if (vertices[i]===0) base++
        }
        assert.equal(missing,0)
        assert.equal(floor,0)
        assert(base>2)
        t.diagnostic(JSON.stringify({flush,faces:result.faces,profile:result.baseProfile,
          retained:result.retained,points:expected.length,repaired,missing,trimmedHighPoints:result.trimmedHighPoints}))
      } finally {
        checked?.free()
        stl.free()
      }
    }
    assert.equal(profiles[0],'flange')
    assert(['arch','smooth','direct'].includes(profiles[1]))
    // Failed re-registration must never leave the previous STL available.
    assert.throws(() => jaw.bind_teeth(points, ends.subarray(0,-1)), /分牙/)
    assert.throws(() => jaw.stl(), /实体质量检查/)
  })
