// Regression for continuous scans with the same shape but different sampling.
// Run after npm run build:core. No case files or browser storage are needed.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import init, { ModelBuilder } from '../../frontend/generated/wasm/aier_core.js'

await init({ module_or_path: readFileSync(new URL('../../frontend/generated/wasm/aier_core_bg.wasm', import.meta.url)) })

// An open arch in mm. Curl only the gingival fringe inward: changing the
// scan density must not make a printable, continuous arch unprintable.
function arch({ n = 160, m = 26, rx = 24, ry = 32, angle = 1.65, height = 7,
  pitch = 0, yaw = 0, shift = [0,0,0], hole = false, irregular = false, curl = 0, inverted = false }) {
  const { sin, cos } = Math
  const vertices = [], faces = [], landmarks = []
  for (let i = 0; i <= n; i++) for (let j = 0; j <= m; j++) {
    const t = angle * (2*i/n - 1), r = 1 - 2*j/m
    const top = 1 - r**4
    const width = irregular ? 7 + sin(3*t) + r**6*cos(18*t) : 7
    const d = r * (width - curl*r**8)
    const x = (rx+d)*sin(t), y = -(ry+d)*cos(t)
    const z = height*top + 0.65*cos(24*t)*top + 0.2*sin(5*t)
    const v = y*cos(pitch) - z*sin(pitch), w = z*cos(pitch) + y*sin(pitch)
    const p = [x*cos(yaw)-v*sin(yaw), x*sin(yaw)+v*cos(yaw), w].map((a,k) => Math.fround(a + shift[k]))
    vertices.push(p)
    if (i > n*0.1 && i < n*0.9 && i%5 === 0 && j === m/2) landmarks.push(p)
    if (!i || !j || (hole && i === n/2 && j === m/2+2)) continue
    const a = vertices.length - 1
    faces.push([a-m-2,a-1,a], [a-m-2,a,a-m-1])
  }
  if (inverted) for (const t of faces) t.reverse()
  const up = [sin(pitch)*sin(yaw), -sin(pitch)*cos(yaw), cos(pitch)]
  return { vertices, faces, landmarks, up }
}

function encode({ vertices, faces }, kind) {
  const lines = kind === 'ply' ? [
    'ply', 'format ascii 1.0', 'element vertex ' + vertices.length,
    'property float x', 'property float y', 'property float z',
    'property uchar red', 'property uchar green', 'property uchar blue',
    'element face ' + faces.length, 'property list uchar int vertex_indices', 'end_header',
    ...vertices.map(p => p.join(' ') + ' 220 170 120'),
    ...faces.map(t => '3 ' + t.join(' ')),
  ] : [
    ...vertices.map(p => 'v ' + p.join(' ')),
    ...faces.map(t => 'f ' + t.map(x => x+1).join(' ')),
  ]
  return new TextEncoder().encode(lines.join('\n'))
}

// Independently weld exact binary STL coordinates. Check edge incidence,
// winding and connectivity of the file itself, not the preview or flags.
function audit(bytes, report, landmarks) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length)
  const faces = view.getUint32(80, true)
  assert.equal(faces, report.faces)
  assert.equal(bytes.length, 84 + 50*faces)
  const points = [], ids = new Map(), edges = new Map()
  const adjacent = Array.from({ length: faces }, () => [])
  function vertex(offset) {
    const p = [0,4,8].map(i => view.getFloat32(offset+i, true))
    assert(p.every(Number.isFinite) && p[2] >= 0)
    const key = p.join(',')
    if (!ids.has(key)) {
      ids.set(key, points.length)
      points.push(p)
    }
    return ids.get(key)
  }
  let floor = 0, volume = 0
  for (let i = 0; i < faces; i++) {
    const tri = [12,24,36].map(offset => vertex(84 + 50*i + offset))
    const [a,b,c] = tri.map(id => points[id])
    const u = b.map((x,k) => x-a[k]), v = c.map((x,k) => x-a[k])
    const normal = [u[1]*v[2]-u[2]*v[1], u[2]*v[0]-u[0]*v[2], u[0]*v[1]-u[1]*v[0]]
    assert(Math.hypot(...normal) > 0, 'collapsed STL face')
    volume += a.reduce((sum,x,k) => sum + x*normal[k], 0)/6
    if (a[2] === 0 && b[2] === 0 && c[2] === 0) {
      assert(normal[2] < 0, 'inverted floor')
      floor -= normal[2]/2
    }
    for (let k = 0; k < 3; k++) {
      const a = tri[k], b = tri[(k+1)%3]
      const key = a + ',' + b
      assert(!edges.has(key), 'non-manifold edge or inconsistent winding')
      edges.set(key, i)
      const other = edges.get(b + ',' + a)
      if (other !== undefined) {
        adjacent[i].push(other)
        adjacent[other].push(i)
      }
    }
  }
  assert(adjacent.every(neighbours => neighbours.length === 3), 'open seam in STL')
  const connected = new Set([0])
  for (const i of connected) for (const k of adjacent[i]) connected.add(k)
  assert.equal(connected.size, faces, 'detached STL fragment')
  assert(floor > 0 && volume > 0 && Math.abs(volume-report.volume) < 1e-5)
  const m = report.toScan
  const restored = points.map(([x,y,z]) => [0,1,2].map(i => m[i]*x + m[i+4]*y + m[i+8]*z + m[i+12]))
  for (const [x,y,z] of landmarks) {
    assert(restored.some(p => Math.hypot(p[0]-x,p[1]-y,p[2]-z) < 1e-5), 'lost or moved occlusal point')
  }
}

const cases = [
  ['lower', 'obj', {}],
  ['upper-small', 'ply', { pitch: Math.PI, rx: 14, ry: 20, angle: 1.75 }],
  ['irregular-rotated', 'obj', { irregular: true, pitch: -1.6, yaw: 0.5, shift: [441,-23,10] }],
  ['small-hole', 'ply', { pitch: 0.35, hole: true }],
  ['partial', 'obj', { n: 100, m: 20, angle: 0.9, height: 4 }],
  ['shallow-concave', 'obj', { height: -1.9, pitch: 0.17 }],
  ['inward-lower', 'obj', { inverted: true }],
  ['inward-upper', 'ply', { pitch: 2.8, yaw: -0.75, inverted: true }],
  ['curled-coarse', 'obj', { m: 16, curl: 2.5 }],
  ['curled-medium', 'obj', { m: 26, curl: 2.5 }],
  ['curled-dense', 'obj', { m: 48, curl: 2 }],
]
// Optional sweep isolates the effect of scan density and fringe geometry
// at the workbench's default settings. Run with --sweep for 48 builds.
// Add --inward for reversed winding, --flush for the rounded print profile.
function sweep(inverted) {
  const variants = []
  for (const m of [16,26,48]) for (const curl of [0,1.5,2,2.5]) {
    const poses = [
      {},
      { pitch: Math.PI, rx: 21, ry: 27, angle: 1.75 },
      { pitch: -1.6, yaw: 0.5, shift: [441,-23,10] },
      { pitch: 0.25, yaw: 0.2, rx: 25, ry: 35, height: 10 },
    ]
    const label = inverted ? 'inward-' : 'scan-'
    poses.forEach((pose,i) => variants.push([label + [m,curl,i].join('-'), 'obj', { m, curl, inverted, ...pose }]))
  }
  return variants
}
const expanded = process.argv.includes('--sweep')
const flush = process.argv.includes('--flush')
const settingsList = expanded ? [{flush}] : [{}, { flush: true }, { height: 10, plate: true }]
for (const [name, kind, params] of expanded ? sweep(process.argv.includes('--inward')) : cases) {
  const scan = arch(params)
  const builder = new ModelBuilder(encode(scan, kind), kind)
  try {
    const info = JSON.parse(builder.details())
    assert.equal(info.patched > 0, !!params.hole)
    let first
    for (const settings of settingsList) {
      const report = JSON.parse(builder.generate(JSON.stringify(settings)))
      const tilt = scan.up.reduce((sum, x, i) => sum + x*report.toScan[i+8], 0)
      assert(tilt > 0.9, 'base projected onto the biting side, normal dot = ' + tilt)
      const stl = builder.stl()
      audit(stl, report, scan.landmarks)
      first ??= report
      if (settings.plate) assert(Math.abs(report.size[2] - first.size[2] - 4) < 1e-5)
      if (name === 'lower' && settings.plate) {
        const closed = new ModelBuilder(stl, 'stl')
        try {
          assert(JSON.parse(closed.details()).closed)
          const again = JSON.parse(closed.generate('{"trim":1}'))
          audit(closed.stl(), again, [])
        } finally { closed.free() }
      }
    }
    console.log('PASS', name, kind, info.original, 'scan faces,', expanded ? first.baseProfile : 'horseshoe / flush / plate')
  } catch (e) {
    throw new Error(name + ': ' + String(e), { cause: e })
  } finally { builder.free() }
}
