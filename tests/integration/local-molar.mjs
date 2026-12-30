// Opt-in, entirely local. No paths, scan coordinates or mesh files are logged.
import assert from 'node:assert/strict'
import {readFileSync,readdirSync} from 'node:fs'
import {join} from 'node:path'
import {call} from './worker-harness.mjs'

export async function localMolar(){
  const dir=process.env.AIBO_PAIR
  const tooth=Number(process.env.AIBO_TOOTH)
  assert(dir && Number.isInteger(tooth) && tooth%10>=6 && tooth%10<=8 && tooth>=16 && tooth<=48,'Set AIBO_PAIR and a molar AIBO_TOOTH')
  const upper=tooth<30
  const axis=[0,0,upper?-1:1]
  const start=Date.now()
  for(const arch of ['UpperJaw','LowerJaw']){
    const files=readdirSync(dir).filter(n=>n.toLowerCase().endsWith(arch.toLowerCase()+'.ply'))
    assert.equal(files.length,1)
    await call(arch==='UpperJaw'?'open_mesh':'append_mesh',{bytes:readFileSync(join(dir,files[0])),format:'ply'})
  }
  const point=process.env.AIBO_PICK?.split(',').map(Number)
  if(point)assert(point.length===3 && point.every(Number.isFinite))
  let prep=await call('locate_preparation',{tooth,point})
  if(!prep&&point){
    const component=await call('pick_component',{point})
    assert(component>=0)
    prep={component,point}
  }
  assert(prep,'Could not locate preparation automatically. Supply an independently verified AIBO_PICK in mm.')
  const patch=await call('extract_component',{...prep,radius:9})
  const {points}=await call('detect_margin',{seed:prep.point,axis})
  const opt=await call('optimize_axis',{axis,points,maxTiltDeg:15})
  assert(opt.after?.overhang && opt.after.overhang.depth<=opt.after.marginLimit && !opt.after.obstructions.length)
  await call('set_axis',{axis:opt.axis})
  const args={tooth,marginPoints:Array.from(points),gridStep:.08}
  return {args,tooth,upper,start,patch}
}
