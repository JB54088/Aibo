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
const visibility=()=>page.evaluate(()=>window.__aierViewport.visibility())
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

// Test exact closure, a release short of the seam and a slight overshoot.
async function verifyLoop(tooth,before,miss=0) {
 const pts=await screen(), n=pts.length, first=17
 const label=miss>0?'near':miss<0?'overlap':'loop'
 const center=[0,1].map(k=>pts.reduce((s,p)=>s+p[k],0)/n)
 const path=Array.from({length:81},(_,i)=>{
   const t=i/80, p=pts[(first+Math.round(t*(n-miss)))%n]
   const delta=miss
     ? -.022*Math.sin(Math.PI*t) - (miss>0?14:5)*t**9/Math.hypot(p[0]-center[0],p[1]-center[1])
     : Math.sin(t*Math.PI)*(tooth===46 ? -0.045 : 0.065*Math.cos(3*Math.PI*t))
   return p.map((v,k)=>v+(v-center[k])*delta)
 })
 await page.mouse.move(...path[0])
 await waitFrame()
 await page.mouse.down()
 let segments=0
 for(let i=1;i<path.length;i++){
   await page.mouse.move(...path[i])
   if(![12,45,75].includes(i)) continue
   await waitFrame()
   const v=await visibility()
   assert.ok(v.marginVisible && !v.handlesVisible && v.sectionVisible && v.inkSegments>segments,
     'original rim, increasing pencil length and both sections expected at step '+i)
   segments=v.inkSegments
   assert.deepEqual(await points(),before)
   assert.ok(await id('margin-undo').isDisabled())
   await snap(tooth+'-'+label+'-'+i)
 }
 if(miss){
   const end=path.at(-1)
   assert.ok(Math.hypot(end[0]-path[0][0],end[1]-path[0][1])>10)
   await waitFrame()
   await snap(tooth+'-'+label+'-release')
 }
 await page.mouse.up()
 await page.waitForFunction(()=>document.querySelector('[data-testid=margin-undo]:enabled, [data-testid=margin-status]'),undefined,{timeout:5000})
 assert.equal((await visibility()).inkSegments,0)
 const edited=await points()
 const {count}=diff(before,edited)
 assert.ok(count>n*0.9 && edited.every(Number.isFinite),'full stroke did not commit: '+await id('margin-status').allTextContents())
 assert.deepEqual(edited.slice(first*3,first*3+3),before.slice(first*3,first*3+3))
 if(miss>0){
   for(let i=first-miss+1;i<first;i++)
     assert.deepEqual(edited.slice(3*i,3*i+3),before.slice(3*i,3*i+3),'preserve undrawn arc')
 }
 await snap(tooth+'-'+label+'-result')
 await id('margin-undo').click()
 await waitFrame()
 assert.deepEqual(await points(),before)
 assert.ok(await id('margin-undo').isDisabled())
 console.log('PASS',tooth,'open pencil, sections and',label,count,'changed samples, single undo')
}

async function verifyPointMode(tooth,before) {
 await btn('点模式').click()
 await page.waitForFunction(()=>window.__aierViewport.visibility().handlesVisible)
 const snapBox=page.locator('.margin-modes [data-testid=margin-snap]')
 assert.ok(await snapBox.isVisible() && await snapBox.isChecked())
 if(tooth>=40){
   const [x,y]=await page.evaluate(()=>window.__aierViewport.handleScreenPositions()[2])
   await page.mouse.move(x,y)
   await page.mouse.down()
   await page.mouse.move(x+12,y+5,{steps:6})
   await waitFrame()
   const v=await visibility()
   assert.ok(v.handlesVisible && v.sectionVisible && !v.inkSegments)
   await snap(tooth+'-point-drag')
   await page.keyboard.press('Escape')
   await page.mouse.up()
   await waitFrame()
   assert.deepEqual(await points(),before)
 }
 await snap(tooth+'-points')
 await snapBox.uncheck()
 await btn('线模式').click()
 assert.equal(await snapBox.count(),0)
 await btn('边缘线详情').click()
 assert.equal(await id('line-snap').isChecked(),false)
 await id('line-snap').check()
 await btn('点模式').click()
 assert.equal(await snapBox.isChecked(),false)
 await snapBox.check()
 await btn('线模式').click()
 await btn('边缘线详情').click()
 assert.ok(await id('line-snap').isChecked())
 await id('line-snap').uncheck()
 await btn('边缘线详情').click()
 await page.waitForFunction(()=>!window.__aierViewport.visibility().handlesVisible)
 assert.deepEqual(await points(),before)
 console.log('PASS',tooth,'inline point snap and independent line preferences')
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

// A single-sided view may report a visible scan but render almost no pixels
// from below. Compare the two actual silhouettes, excluding the side panels.
async function verifyScanViews(tooth) {
 const original=await points()
 const info=()=>page.evaluate(()=>window.__aierViewport.projectionInfo())
 const first=await info()
 assert.ok(first.parallel && first.scanSides.length)
 const pts=await screen()
 const center=[0,1].map(k=>pts.reduce((s,p)=>s+p[k],0)/pts.length)
 await page.emulateMedia({reducedMotion:'reduce'})
 try {
   await page.mouse.move(...center)
   await page.mouse.wheel(0,-4700)
   await waitFrame()
   const zoom=await info()
   assert.ok(zoom.heightMm<first.heightMm*.5 && zoom.standoff>zoom.heightMm)
   await snap(tooth+'-zoom')
   const counts=[]
   for (const [index,name] of ['顶视图','低视图'].entries()) {
     await btn(name).click()
     await waitFrame()
     await snap(tooth+'-view-'+index)
     const png=await page.screenshot({clip:{x:350,y:95,width:1220,height:660}})
     counts.push(await page.evaluate(async data=>{
       const image=new Image()
       image.src='data:image/png;base64,'+data
       await image.decode()
       const ctx=document.createElement('canvas').getContext('2d')
       ctx.drawImage(image,0,0,300,150)
       const pixels=ctx.getImageData(0,0,300,150).data
       let count=0
       for(let i=0;i<pixels.length;i+=4) {
         if(Math.max(Math.abs(pixels[i]-245),Math.abs(pixels[i+1]-247),Math.abs(pixels[i+2]-250))>20) count++
       }
       return count
     },png.toString('base64')))
   }
   assert.ok(Math.min(...counts)>500 && Math.min(...counts)>.85*Math.max(...counts),
     'opposing views lost the scan silhouette '+counts)
   assert.deepEqual(await points(),original)
   console.log('PASS',tooth,'parallel zoom and opposite scan silhouettes',counts)
 } finally { await page.emulateMedia({reducedMotion:'no-preference'}) }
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
   if(tooth>=40) for(const miss of [0,4,-4]) await verifyLoop(tooth,before,miss)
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
   await verifyPointMode(tooth,before)
   await btn('折叠图层').click()
   await btn('展开图层').click()
   await btn('快捷操作说明').click()
   await btn('关闭说明').click()
   if(tooth>=40 && process.argv.includes('--regenerate')) await verifyRegeneration(tooth,before)
   await verifyScanViews(tooth)
 }
 assert.deepEqual(errors,[])
} catch(e){
 await snap('margin-failure')
 throw e
} finally { await browser.close() }
