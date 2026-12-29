// Run with the built-in upper/lower arches, or set AIBO_ARCH_26 and AIBO_ARCH_47
// to two local scan folders. No files or screenshots are sent off this machine.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'

const {chromium} = createRequire(import.meta.url)('playwright-core')
const host = 'http://127.0.0.1:4174'
const browser = await chromium.launch({channel:process.env.AIBO_BROWSER || 'msedge',headless:true,args:['--disable-background-networking','--enable-unsafe-swiftshader']})
const page = await browser.newPage({viewport:{width:1920,height:920},serviceWorkers:'block'})
const out=process.env.AIBO_QA
if(out) mkdirSync(out,{recursive:true})
const errors=[]
page.on('pageerror',e=>errors.push(e.message))
page.on('console',m=>{ if(m.type()==='error' && /WebGL|shader/i.test(m.text())) errors.push(m.text()) })
page.on('dialog',d=>d.accept())
await page.route('**/*',r=>new URL(r.request().url()).origin===host?r.continue():r.abort())
page.setDefaultTimeout(85000)
const btn=name=>page.getByRole('button',{name,exact:true})
const id=key=>page.getByTestId(key)
const snap=async key=>{if(out) await page.screenshot({path:join(out,key+'.png')})}
const waitFrame=async()=>page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve(true)))))
const points=()=>page.evaluate(()=>window.__aierState().marginPoints)
const screen=()=>page.evaluate(()=>{
 const pts=window.__aierState().marginPoints
 return Array.from({length:pts.length/3},(_,i)=>window.__aierViewport.modelScreenPoint(pts.slice(i*3,i*3+3)))
})
async function loadCase(tooth){
 await page.goto(host+'/?module=model-builder')
 await page.getByLabel('目标牙位',{exact:true}).selectOption(String(tooth))
 const path=process.env['AIBO_ARCH_'+tooth]
 if(path){
   await page.locator('input[webkitdirectory]').setInputFiles(path)
   await page.locator('[data-testid=scan-print]:enabled').waitFor()
 }else await btn('双颌示例').click()
 await page.locator('#req-model').selectOption('实心')
 await page.locator('#req-die').selectOption('一体代型')
 await btn('下一步').click()
 await page.locator('.req-footer .primary-action').click()
 await page.waitForFunction(()=>window.__aierState?.().pointCount>0 && window.__aierViewport?.visibility().marginVisible)
 await page.locator('[data-testid=design-btn]:enabled').waitFor()
 await waitFrame()
 assert.equal(await page.evaluate(()=>window.__aierState().marginTool),'line')
}
async function draw(tooth, index, factor=0.975, cancel=false, capture=false) {
 const pts = await screen(), n = pts.length, count = Math.max(8,Math.round(n/17))
 const center = [0,1].map(k=>pts.reduce((a,p)=>a+p[k]/n,0))
 const path=Array.from({length:count+1},(_,i)=>{
   const p=pts[(index+i)%n]
   return p.map((v,k)=>v+(center[k]-v)*(1-factor)*Math.sin(Math.PI*i/count))
 })
 await page.mouse.move(...path[0])
 await waitFrame()
 if(capture) await snap(tooth+'-hover')
 if(await page.locator('.viewport canvas').first().evaluate(el=>el.style.cursor)!=='crosshair') return false
 await page.mouse.down()
 for(let i=1;i<path.length;i++){
   await page.mouse.move(...path[i])
   if(capture && i===Math.floor(count*0.75)) {await waitFrame(); await snap(tooth+'-drawing')}
 }
 if(cancel) await page.keyboard.press('Escape')
 await page.mouse.up()
 await waitFrame()
 if(!cancel) await page.waitForFunction(()=>document.querySelector('[data-testid=margin-undo]:enabled, [data-testid=margin-status]'),undefined,{timeout:5000})
 return true
}
function diff(a,b){
 const d=[]
 for(let i=0;i<a.length;i+=3) d.push(Math.hypot(a[i]-b[i],a[i+1]-b[i+1],a[i+2]-b[i+2]))
 return {count:d.filter(x=>x>0).length,peak:Math.max(...d)}
}

// Optional full workflow on the lower arch. Compare the committed coordinates
// rather than a screenshot, both on the overview and after reopening the editor.
async function verifyRegeneration(tooth, before) {
  await id('margin-redo').click()
  await waitFrame()
  const edited=await points()
  assert.ok(diff(before,edited).count>0)
  await page.locator('[data-testid=seat-check] strong, .margin-confirmation').first().waitFor()
  await id('design-btn').click()
  await page.waitForFunction(()=>window.__aierViewport?.printInfo().length===2 ||
    document.querySelector('.notice:not(.working)')?.textContent.includes('失败'),undefined,{timeout:180000})
  const parts=await page.evaluate(()=>window.__aierViewport.printInfo().map(p=>p.key).sort())
  assert.deepEqual(parts,['print-lower','print-upper'])
  assert.ok(await page.evaluate(()=>window.__aierViewport.visibility().hasCrown))
  assert.deepEqual(await points(),edited)
  await id('model-review').click()
  await page.locator('.layer-reports').waitFor()
  await btn('数据修整').click()
  await btn('线模式').waitFor()
  await waitFrame()
  assert.equal(await page.locator('.layer-reports:visible').count(),0)
  assert.deepEqual(await points(),edited)
  await snap(tooth+'-reopen')
  console.log('PASS',tooth,'crown, both print arches and reopened margin',edited.length/3,'samples unchanged')
}

try{
 for(const tooth of process.env.AIBO_ARCH_47?[47,26]:[46,26]){
   await loadCase(tooth)
   const before=await points()
   assert.equal(await page.evaluate(()=>window.__aierViewport.visibility().handlesVisible),false)
   assert.equal(await page.locator('.left-dock .tooth-list:visible,.left-dock .view-preferences:visible').count(),0)
   assert.equal(await page.locator('.left-dock .views button').count(),6)
   assert.equal(await page.locator('.margin-modes button').count(),2)
   assert.equal(await page.locator('.check-card:visible').count(),0)
   await btn('模型与视角设置').click()
   await page.locator('.view-preferences').waitFor()
   await btn('模型与视角设置').click()
   await btn('边缘线详情').click()
   await page.getByLabel('自动吸附',{exact:true}).waitFor()
   await btn('边缘线详情').click()
   await page.keyboard.press('f')
   await page.waitForFunction(()=>!window.__aierViewport.visibility().marginVisible)
   await page.keyboard.press('f')
   await page.waitForFunction(()=>window.__aierViewport.visibility().marginVisible)
   await snap(tooth+'-base')
   // Hover must acquire a visible arc before pressing. Hidden arcs may only
   // become editable after rotation and a blocked path must keep the old rim.
   let completed=false
   for(const fraction of [0.045,0.49,0.56,0.32,0.64,0.77,0.89,0.2]){
     const index=Math.round(fraction*before.length/3)
     if(!await draw(tooth,index,0.975,false,true))continue
     const edited=await points()
     const {count,peak}=diff(before,edited)
     if(!count){
       assert.ok(await id('margin-undo').isDisabled())
       assert.ok(await id('margin-status').isVisible())
       continue
     }
     assert.equal(edited.length,before.length)
     assert.ok(edited.every(Number.isFinite))
     assert.ok(count>2 && count<before.length/6 && peak>0.001)
     await snap(tooth+'-edited')
     await id('margin-undo').click()
     await waitFrame()
     assert.deepEqual(await points(),before)
     assert.ok(await id('margin-undo').isDisabled())
     await id('margin-redo').click()
     await waitFrame()
     assert.deepEqual(await points(),edited)
     await id('margin-undo').click()
     await waitFrame()
     assert.ok(await draw(tooth,index,0.975,true))
     assert.deepEqual(await points(),before)
     assert.ok(await id('margin-undo').isDisabled())
     assert.ok(await id('margin-redo').isEnabled())
     console.log('PASS',tooth,'redraw / undo / redo / Escape',count,'samples, max',peak.toFixed(4),'mm')
     completed=true
     break
   }
   assert.ok(completed,'no visible local redraw committed')
   await btn('点模式').click()
   await page.waitForFunction(()=>window.__aierViewport.visibility().handlesVisible)
   await snap(tooth+'-points')
   await btn('线模式').click()
   await page.waitForFunction(()=>!window.__aierViewport.visibility().handlesVisible)
   assert.deepEqual(await points(),before)
   await btn('折叠图层').click()
   await btn('展开图层').click()
   await btn('快捷操作说明').click()
   await btn('关闭说明').click()
   if(tooth>=40 && process.argv.includes('--regenerate')) await verifyRegeneration(tooth,before)
 }
 assert.deepEqual(errors,[])
} catch(e){
 await snap('margin-failure')
 throw e
} finally { await browser.close() }
