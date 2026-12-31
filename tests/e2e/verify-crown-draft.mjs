// End-to-end local persistence test using only a synthetic single crown.
// Run against the built local preview with playwright-core on NODE_PATH.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
const { chromium } = createRequire(import.meta.url)('playwright-core')
const host = new URL(process.argv.slice(2).find(arg=>arg!=='--latency') || 'http://127.0.0.1:4174/')
assert(['127.0.0.1','localhost','[::1]'].includes(host.hostname))
const browser = await chromium.launch({channel:process.env.AIBO_BROWSER || 'msedge',
  headless:true,args:['--disable-background-networking','--enable-unsafe-swiftshader']})
const page = await browser.newPage({viewport:{width:1440,height:900},acceptDownloads:true})
const errors = []
page.on('pageerror', e => errors.push(e.message))
page.setDefaultTimeout(30000)
await page.route('**/*', route =>
  new URL(route.request().url()).origin === host.origin ? route.continue() : route.abort())
const state = () => page.evaluate(()=>window.__aierState())
const shouldWarnOnReload = () => page.evaluate(()=>!window.dispatchEvent(new Event('beforeunload',{cancelable:true})))
const id = key => page.getByTestId(key)
const button = name => page.getByRole('button',{name,exact:true})
const shot = async key => {
  if(process.env.AIBO_UI_SHOTS) await page.screenshot({path:'artifacts/screenshots/freeform-'+key+'.png'})
}
const download = async () => {
  await button('下载牙冠').click()
  const [file] = await Promise.all([page.waitForEvent('download'),id('export-stl').click()])
  const bytes = readFileSync(await file.path())
  assert.equal(bytes.length,84+50*bytes.readUInt32LE(80))
  return bytes
}
try {
  await page.goto(host.href)
  await button('已有牙冠编辑').click()
  await page.getByLabel('目标牙位',{exact:true}).selectOption('16')
  await id('file-input').setInputFiles({
    name:'crown.stl', mimeType:'application/octet-stream',
    buffer:readFileSync(new URL('../../fixtures/crown-16.stl',import.meta.url)),
  })
  await button('进入编辑').click()
  await page.waitForFunction(()=>window.__aierState?.().editCrown)
  if (!await button('雕刻').isVisible()) await button('冠编辑').click()
  if (!await id('brush-add').isVisible()) await button('雕刻').click()
  const start = (await state()).editCrown.checksum
  const [x,y] = await page.evaluate(()=>window.__aierViewport.crownExtremeScreenPoint([0,0,-1]))
  await id('brush-add').click()
  assert(await id('sculpt-redo').isDisabled())
  await page.mouse.move(x,y)
  if(process.argv.includes('--latency'))await measureLatency(x,y)
  else await verifyDraft(start,x,y)
} catch(error) {
  console.error(errors,(await page.locator('body').innerText()).slice(-650))
  await shot('failure')
  throw error
} finally { await browser.close() }

async function verifyDraft(start,x,y){
  await shot('primary')
  const version=await page.evaluate(()=>window.__aierViewport.sculptInfo().positionVersion)
  await page.mouse.down()
  await page.waitForFunction(v=>window.__aierViewport.sculptInfo().positionVersion>v,version)
  assert.equal((await state()).editCrown.checksum,start,'immutable snapshot must survive the in-progress stroke')
  await page.mouse.move(x+10,y+4,{steps:6})
  await page.mouse.up()
  await page.waitForFunction(()=> !window.__aierState().sculptBusy && window.__aierState().sculptSteps===1)
  const edited = (await state()).editCrown.checksum
  assert.notEqual(start,edited)
  assert(await shouldWarnOnReload())
  const exit=page.getByRole('dialog',{name:'修改结果确认'})
  for(const action of ['取消','关闭','Escape']){
    await button('退出冠编辑').click()
    await exit.waitFor()
    assert.equal(await exit.evaluate(e=>e.matches(':modal')),true)
    assert.equal(await page.evaluate(()=>document.activeElement.textContent),'取消')
    if(action==='Escape')await page.keyboard.press(action)
    else await exit.getByRole('button',{name:action,exact:true}).click()
    await exit.waitFor({state:'hidden'})
    assert.equal((await state()).editCrown.checksum,edited)
    assert(await id('save-crown-draft').isVisible())
  }
  await id('sculpt-undo').click()
  await page.waitForFunction(s=>window.__aierState().editCrown.checksum===s,start)
  assert.equal(await shouldWarnOnReload(),false)
  await id('sculpt-redo').click()
  await page.waitForFunction(s=>window.__aierState().editCrown.checksum===s,edited)
  assert(await id('sculpt-redo').isDisabled())
  console.log('PASS pointer held, on-mesh updates before release, undo and redo')
  await id('brush-settings').click()
  await id('brush-paint').click()
  await page.mouse.click(x,y)
  await page.waitForFunction(()=>!window.__aierState().sculptBusy && window.__aierViewport.sculptInfo().maskVisible)
  const mask = await id('mask-count').innerText()
  assert.match(mask,/[1-9]/)
  await id('brush-flatten').click()
  assert.equal((await state()).editCrown.checksum,edited)
  await shot('tools')
  await id('save-crown-draft').click()
  await page.getByText('单冠草稿已保存至此浏览器',{exact:false}).waitFor()
  const file = await download()
  await page.reload()
  await id('resume-crown').waitFor()
  await shot('draft')
  await id('resume-crown').click()
  await page.waitForFunction(()=>window.__aierState?.().editCrown && window.__aierViewport?.sculptInfo().maskVisible)
  assert.equal((await state()).editCrown.checksum,edited)
  assert.equal(await id('mask-count').innerText(),mask)
  assert.equal((await state()).sculptSteps,0)
  await shot('restored')
  await id('brush-add').click()
  await page.waitForTimeout(500)
  // The first extreme point was painted with a lock. Sculpt the opposite rim.
  const canvas=await page.locator('.viewport canvas').first().boundingBox()
  await page.mouse.click(canvas.x+canvas.width-x,y)
  await page.waitForFunction(()=>!window.__aierState().sculptBusy && window.__aierState().sculptSteps===1)
  assert.notEqual((await state()).editCrown.checksum,edited)
  await button('退出冠编辑').click()
  await shot('confirm-exit')
  await exit.getByRole('button',{name:'确认',exact:true}).click()
  await button('下载牙冠').waitFor()
  assert.equal((await state()).editCrown.checksum,edited)
  assert.equal(await shouldWarnOnReload(),false)
  assert.equal((await state()).sculptSteps,0)
  await button('冠编辑').click()
  assert.ok(await id('sculpt-undo').isDisabled())
  await button('退出冠编辑').click()
  assert.equal(await exit.count(),0)
  const restored = await download()
  assert.deepEqual(restored,file)
  console.log('PASS actual pointer release, change tool, save, reload, resume and binary-identical STL',file.length,mask)
  await page.reload()
  page.once('dialog', d=>d.accept())
  await button('删除草稿').click()
  await id('resume-crown').waitFor({state:'detached'})
  assert.deepEqual(errors,[])
  console.log('PASS deletion and no page errors')
}

// Instrument the disposable synthetic test tab only. The first indexed
// draw following a changed position buffer measures submission, not display.
async function measureLatency(x,y){
  await page.evaluate(()=>{
    const info=()=>window.__aierViewport.sculptInfo()
    const bench=window.bench={strokes:[],times:[],draws:[]}
    let version, pending, down=0, old=WebGL2RenderingContext.prototype.drawElements
    window.addEventListener('pointerdown',event=>{
      if(!(event.target instanceof HTMLCanvasElement))return
      version=info().positionVersion
      pending=true
      down=performance.now()
    },true)
    WebGL2RenderingContext.prototype.drawElements=function(...args){
      const r=old.apply(this,args)
      if(pending && info().positionVersion>version){
        bench.draws.push(performance.now()-down)
        pending=false
      }
      return r
    }
    const send=Worker.prototype.postMessage
    Worker.prototype.postMessage=function(data,...rest){
      if(data?.method==='brush_stream'){
        const t=performance.now()
        const handle=e=>{
          if(e.data.id!==data.id)return
          this.removeEventListener('message',handle)
          bench.times.push(performance.now()-t)
          bench.strokes.push(e.data.result?.processed)
        }
        this.addEventListener('message',handle)
      }
      return send.call(this,data,...rest)
    }
  })
  for(let j=0;j<10;j++){
    if(j%2)await id('brush-remove').click()
    else await id('brush-add').click()
    await page.mouse.move(x-15,y+2)
    await page.mouse.down()
    await page.mouse.move(x+18,y-8,{steps:15})
    await page.mouse.up()
    await page.waitForFunction(count=>window.__aierState().sculptSteps===count&&!window.__aierState().sculptBusy,j+1,{timeout:5000})
  }
  const bench=await page.evaluate(()=>window.bench)
  const stats=items=>{
    const sorted=items.slice().sort((a,b)=>a-b)
    assert(sorted.length>0)
    return {n:sorted.length,meanMs:+(items.reduce((a,b)=>a+b)/items.length).toFixed(2),
      p95Ms:+sorted[Math.ceil(.95*items.length)-1].toFixed(2)}
  }
  assert.equal(bench.draws.length,10)
  assert.deepEqual(errors,[])
  console.log({stamps:bench.strokes.reduce((a,b)=>a+b,0),worker:stats(bench.times),firstIndexedDraw:stats(bench.draws)})
}
