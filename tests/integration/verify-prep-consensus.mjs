// Opt-in local paired PLY regression. No patient metadata, meshes, coordinates
// or case identifiers are persisted. Run after building the web app.
// AIBO_PAIR = directory, AIBO_TOOTH = requested posterior FDI (default 26),
// AIBO_PICK = optional original comma-separated XYZ click in scanner mm.
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { call } from './worker-harness.mjs'

const dir = process.env.AIBO_PAIR
if (!dir) throw Error('Set AIBO_PAIR to a local paired scan directory')
const tooth = Number(process.env.AIBO_TOOTH ?? '26')
const upper = tooth<30
const radius = tooth%10>=6 ? 9 : 7.5
const axis = [0,0,upper?-1:1]
const files = readdirSync(dir)
const jaws = ['UpperJaw','LowerJaw'].map(s=>{
  const names = files.filter(n=>n.toLowerCase().endsWith(s.toLowerCase()+'.ply'))
  assert.equal(names.length,1,'Expected a unique '+s+' PLY')
  return readFileSync(join(dir,names[0]))
})
const manual = process.env.AIBO_PICK?.split(',').map(Number)
if (manual) assert(manual.length===3 && manual.every(Number.isFinite))
const locate = point=>call('locate_preparation',{tooth,point})
let expected
for (const order of [[0,1],[1,0]]) {
  const first = await call('open_mesh',{format:'ply',bytes:jaws[order[0]]})
  assert.equal(await locate(),null,'Unregistered single-jaw orientation must stay manual')
  await call('append_mesh',{format:'ply',bytes:jaws[order[1]]})
  const start = performance.now()
  const auto = await locate()
  assert(auto,'No confident preparation candidate')
  const latency = performance.now()-start
  if (expected) assert.deepEqual(auto.point,expected,'Reversed file order changed the preparation')
  expected = auto.point
  const p = manual ?? auto.point
  for (const [dx,dy] of [[0,0],[-.56,0],[.56,0],[0,-.56],[0,.56]]) {
    const candidate = await locate([p[0]+dx,p[1]+dy,p[2]])
    assert(candidate,'Near-centre click unexpectedly lost consensus')
    assert.deepEqual(candidate.point,auto.point,'Seed unstable under small click offsets')
    assert.equal(candidate.component,auto.component)
  }
  const {patchFaces} = await call('extract_component',{ ...auto,radius })
  const wantFirst = upper === (order[0]===0)
  assert(patchFaces.length && patchFaces.every(f=>(f<first.triangleCount)===wantFirst),
    'Opposing jaw entered the extracted region')
  const {points,lengthMm} = await call('detect_margin',{seed:auto.point,axis})
  const opt = await call('optimize_axis',{axis,points,maxTiltDeg:15})
  assert(opt.after?.overhang && opt.after.regionFaces>0)
  const {overhang,marginLimit,obstructions} = opt.after
  console.log('Consensus and 5 near-centre picks',order.join('/'),{
    ms:Math.round(latency),faces:patchFaces.length,lengthMm,depth:overhang.depth,marginLimit,
  })
  assert(overhang.depth<=marginLimit && !obstructions.length,'Margin still requires review')
}
console.log('PASS paired preparation consensus, source isolation, both file orders, margin survey')
