// Local AC01-style 16 fixture. Read-only inputs, no screenshots or patient files in the repo.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { readFileSync } from 'node:fs'
import init, {open_mesh, checked_print_part} from '../../frontend/generated/wasm/aier_core.js'
const {chromium}=createRequire(import.meta.url)('playwright-core')
const dir=process.env.AIBO_AI_CASE
assert(dir,'Set AIBO_AI_CASE to the local AC01 directory')
const source=join(dir,'tooth_crown.stl')
const raw=readFileSync(source)
await init({module_or_path:readFileSync(new URL('../../frontend/generated/wasm/aier_core_bg.wasm',import.meta.url))})
const origin='http://127.0.0.1:4174'
const browser=await chromium.launch({channel:process.env.AIBO_BROWSER||'msedge',
  headless:true,args:['--disable-background-networking','--enable-unsafe-swiftshader']})
const p=await browser.newPage({viewport:{width:1536,height:790},acceptDownloads:true,serviceWorkers:'block'})
const errors=[]
p.setDefaultTimeout(90000)
p.on('pageerror',e=>errors.push(e.message))
p.on('dialog',d=>{errors.push('Unexpected prompt');void d.dismiss()})
await p.route('**/*',r=>new URL(r.request().url()).origin===origin?r.continue():r.abort())
const b=name=>p.getByRole('button',{name,exact:true})
const id=key=>p.getByTestId(key)
const state=()=>p.evaluate(()=>window.__aierState())
const settle=async steps=>{
  await p.waitForFunction(n=>window.__aierState().sculptSteps===n && !window.__aierState().sculptBusy,steps)
  return (await state()).editCrown
}
async function checkPair(){
  await id('ai-lock').waitFor()
  assert.match(await id('ai-lock').textContent(),/内壁及颈缘已保护/)
  await p.waitForFunction(()=>window.__aierViewport?.visibility().marginVisible)
  const colors=await p.evaluate(()=>window.__aierViewport.heatInfo().scanColorCount)
  assert(colors>0)
  return colors
}
async function download(){
  await b('数据下载').click()
  await id('export-review').waitFor()
  await p.waitForFunction(()=>document.querySelector('[data-testid=export-stl]:enabled'))
  const [d]=await Promise.all([p.waitForEvent('download'),id('export-stl').click()])
  const bytes=readFileSync(await d.path())
  await d.delete()
  assert.equal(bytes.length,raw.length)
  return bytes
}
try{
  await p.goto(origin)
  const [picker]=await Promise.all([p.waitForEvent('filechooser'),b('导入 AI 病例').click()])
  await picker.setFiles(dir)
  await id('import-policy').waitFor()
  const tooth=p.getByLabel('目标牙位',{exact:true})
  assert.equal(await tooth.inputValue(),'16')
  assert(await tooth.isDisabled())
  // Choose a case-specific prescription through the ordinary form controls.
  const field=key=>p.locator('#req-'+key)
  const numbers={width:'0.43',gingival:'0.62',top:'0.47',minimum:'0.56',occlusal:'0.19',
    proximal:'-0.03',smooth:'0.27',extra:'0.05',cement:'0.04',height:'1.10',edge:'0.16',angle:'58',bur:'0.42'}
  await field('groove').selectOption('否')
  assert.equal(await field('width').count(),0)
  await field('groove').selectOption('是')
  await field('block').selectOption('否')
  await field('process').selectOption('切削')
  for(const [key,value] of Object.entries(numbers))await field(key).fill(value)
  await b('3D 模型').click()
  await field('die').selectOption('一体代型')
  await field('range').selectOption('半颌')
  await field('range').selectOption('全颌')
  await field('base').selectOption('带底座模型')
  await field('model').selectOption('实心')
  await field('wall').fill('2.70')
  await field('printer').fill('设备 B')
  await b('进入编辑').click()
  const colors=await checkPair()
  const original=(await state()).editCrown
  assert(original.closed && original.triangleCount===raw.readUInt32LE(80))
  console.log('Imported',original.triangleCount,'faces,',colors,'color samples')
  await b('冠编辑').click()
  assert.deepEqual(await p.locator('footer.case-bar > button:visible').allTextContents(),['退出冠编辑','保存'])
  assert(await b('螺丝通道').isDisabled())
  await b('添加').click()
  await p.waitForTimeout(900)
  const [x,y]=await p.evaluate(()=>window.__aierViewport.crownExtremeScreenPoint([0,0,-1]))
  await p.mouse.move(x,y)
  await p.mouse.down()
  await p.mouse.move(x+4,y+2,{steps:4})
  await p.mouse.up()
  const edited=await settle(1)
  assert.notEqual(edited.checksum,original.checksum)
  await b('退出冠编辑').click()
  const exit=p.getByRole('dialog',{name:'修改结果确认'})
  await exit.getByRole('button',{name:'取消'}).click()
  assert.deepEqual(await settle(1),edited)
  await id('save-crown-draft').click()
  await id('case-details-tab').click()
  await b('调整单冠参数').click()
  for(const [key,value] of Object.entries(numbers))assert.equal(Number(await field(key).inputValue()),Number(value))
  await field('occlusal').fill('0.23')
  await b('取消').click()
  await b('调整单冠参数').click()
  assert.equal(await field('occlusal').inputValue(),'0.19')
  await field('occlusal').fill('0.15')
  await field('edge').fill('0.11')
  await b('应用设置并保留牙冠').click()
  await b('调整牙模参数').click()
  assert.equal(await field('wall').inputValue(),'2.70')
  await field('wall').fill('2.80')
  await field('base').selectOption('无底座模型')
  await b('应用设置并保留牙冠').click()
  await b('影像数据').click()
  await id('save-registered-case').waitFor()
  assert.deepEqual(await settle(1),edited)
  await id('save-registered-case').click()
  await p.getByText(/双颌病例已保存/).waitFor()
  await p.reload()
  await id('resume-crown').click()
  assert.equal(await checkPair(),colors)
  assert.deepEqual(await settle(1),edited)
  console.log('Edited mesh, paired scans and undo survived parameter changes and reload')
  const editedFile=await download()
  let changed=0
  for(let i=84;i<raw.length;i+=50) {
    if(!editedFile.subarray(i+12,i+48).equals(raw.subarray(i+12,i+48))) changed++
  }
  assert(changed>0 && changed<edited.triangleCount)
  const reloaded=open_mesh(editedFile,'stl')
  try {
    assert.equal(reloaded.component_count,1)
    assert.equal(reloaded.triangle_count,edited.triangleCount)
    const check=checked_print_part(reloaded.positions(),reloaded.indices())
    try { assert(check.volume()>0) } finally { check.free() }
  } finally { reloaded.free() }
  console.log('Edited STL audit passed, faces with changed coordinates',changed)
  await p.reload()
  await id('resume-crown').click()
  await checkPair()
  await id('case-details-tab').click()
  assert.match(await id('case-model-plan').innerText(),/无底座模型/)
  assert.match(await id('case-model-plan').innerText(),/2\.80/)
  assert.match(await id('case-model-plan').innerText(),/设备 B/)
  assert.match(await id('case-crown-plan').innerText(),/0\.15/)
  assert.match(await id('case-crown-plan').innerText(),/0\.11/)
  assert.match(await id('case-crown-plan').innerText(),/切削/)
  assert.match(await id('case-crown-plan').innerText(),/0\.42/)
  await b('影像数据').click()
  await b('冠编辑').click()
  // Discard a changed contact target and an undo, retaining the saved brush history.
  const gap=p.getByLabel('邻接距离',{exact:true})
  const savedGap=await gap.inputValue()
  await id('sculpt-undo').click()
  assert.deepEqual(await settle(0),original)
  await b('增加邻接距离').click()
  assert.notEqual(await gap.inputValue(),savedGap)
  await b('退出冠编辑').click()
  await exit.getByRole('button',{name:'确认',exact:true}).click()
  await b('冠编辑').click()
  assert.deepEqual(await settle(1),edited)
  assert.equal(await gap.inputValue(),savedGap)
  console.log('PASS paired crown, saved gap and undo history restored after uncommitted changes')
  await id('sculpt-undo').click()
  assert.deepEqual(await settle(0),original)
  await id('sculpt-redo').click()
  assert.deepEqual(await settle(1),edited)
  await id('sculpt-undo').click()
  assert.deepEqual(await settle(0),original)
  await b('检测设置').click()
  await b('邻接检测').click()
  const evidence=id('flank-evidence')
  await evidence.waitFor()
  assert.match(await evidence.innerText(),/15 号分牙.*有效 [1-9]/s)
  await p.getByRole('button',{name:/远中/}).first().click()
  assert.match(await evidence.innerText(),/17 号分牙.*有效 [1-9]/s)
  await id('save-crown-draft').click()
  const review=id('model-review')
  if(await review.getAttribute('aria-expanded')!=='true')await review.click()
  await p.waitForFunction(()=>['upper','lower'].every(side=>
    /已封闭|检查未通过/.test(document.querySelector('[data-testid=print-'+side+'] .model-title')?.innerText)))
  assert.match(await id('print-lower').innerText(),/请重点核对两侧远中轮廓/)
  // The status cards render before the viewport effect attaches its meshes.
  for (const side of ['upper','lower']) {
    const card=id('print-'+side)
    assert.match(await card.locator('.model-title').innerText(),/已封闭/,await card.innerText())
  }
  await p.waitForFunction(()=>['upper','lower'].every(side=>
    window.__aierViewport.printInfo().some(layer=>layer.key==='print-'+side && layer.faces>0)))
  const layers=await p.evaluate(()=>window.__aierViewport.printInfo())
  for(const side of ['upper','lower'])assert(layers.some(l=>l.key==='print-'+side&&l.faces>0))
  console.log('Both arches rebuilt, mesial 15 and distal 17 verified')
  const restored=await download()
  assert(restored.subarray(80).equals(raw.subarray(80)),'STL facet data differ after undo')
  assert(readFileSync(source).equals(raw),'Source file changed')
  assert.deepEqual(errors,[])
  console.log('Undo export: verified',raw.readUInt32LE(80)*9,'coordinates, normals and attributes')
}finally{
  await browser.close()
}
