// Read the manufacturing file independently of the WebGL preview. Re-weld
// exact float32 corners and run the Rust checks on what was actually saved.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import init, { checked_print_part } from '../../frontend/generated/wasm/aier_core.js'
await init({module_or_path:readFileSync(new URL('../../frontend/generated/wasm/aier_core_bg.wasm',import.meta.url))})

export function readPrint(bytes) {
  const input = new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength)
  const faces = input.getUint32(80,true)
  assert.equal(84+50*faces,input.byteLength)
  const corners = new Float32Array(9*faces)
  for(let i=0;i<faces;i++) for(let j=0;j<9;j++) corners[9*i+j]=input.getFloat32(96+50*i+4*j,true)
  const part=checked_print_part(corners,Uint32Array.from({length:faces*3},(_,i)=>i))
  try {
    const p=part.positions(), f=part.indices(), volume=part.volume()
    assert.equal(f.length,3*faces)
    assert(volume>0)
    // For a connected watertight triangular surface E = 3F/2.
    const genus = 1-(p.length/3-faces/2)/2
    assert(Number.isInteger(genus) && genus>=0)
    const outline = new Map()
    let area=0
    for(let i=0;i<f.length;i+=3) {
      const a=3*f[i], b=3*f[i+1], c=3*f[i+2]
      assert(p[a+2]>=0 && p[b+2]>=0 && p[c+2]>=0)
      if(p[a+2]+p[b+2]+p[c+2]===0) {
        const twice=(p[b]-p[a])*(p[c+1]-p[a+1])-(p[c]-p[a])*(p[b+1]-p[a+1])
        assert(twice<0,'inverted planar floor')
        area-=twice/2
      } else {
        for(let j=0;j<3;j++) {
          const u=f[i+j], v=f[i+(j+1)%3]
          if(p[3*u+2]===0 && p[3*v+2]===0) {
            assert(!outline.has(u),'branched floor')
            outline.set(u,v)
          }
        }
      }
    }
    const loops=[]
    while(outline.size) {
      const first=outline.keys().next().value
      let u=first
      const path=[]
      do {
        path.push([p[3*u],p[3*u+1]])
        const v=outline.get(u)
        assert(outline.delete(u),'broken floor ring')
        u=v
      } while(u!==first)
      loops.push(path)
    }
    assert(area>0 && loops.length)
    return {faces,volume,genus,area,loops,positions:p}
  } finally {part.free()}
}

export function checkPattern(solid, cells, report) {
  const pattern=report.honeycomb
  assert(pattern && report.cells>=2)
  assert.equal(cells.loops.length,solid.loops.length+report.cells,'STL floor openings')
  assert.equal(cells.genus-solid.genus,pattern.ports+pattern.links,'STL through channels')
  assert(cells.area<solid.area && cells.volume<solid.volume)
  assert.equal(cells.faces,report.faces)
  assert(Math.abs(cells.volume-report.volume)<1e-4)
}
