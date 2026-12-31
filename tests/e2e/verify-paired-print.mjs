// Local-only registered scan folder. No patient names, meshes or screenshots are saved.
import assert from 'node:assert/strict'
import {createRequire} from 'node:module'
import {readFileSync} from 'node:fs'

const {chromium}=createRequire(import.meta.url)('playwright-core')
const dir=process.env.AIBO_PAIR, tooth=process.env.AIBO_TOOTH
assert(dir && tooth,'Set AIBO_PAIR and AIBO_TOOTH')
const rebuilt=process.env.AIBO_REBUILD ? await (await import('./rebuild-preview.mjs')).rebuildPreview() : undefined
const origin=rebuilt?.origin??'http://127.0.0.1:4174'
const browser=await chromium.launch({channel:process.env.AIBO_BROWSER||'msedge',headless:true,
  args:['--disable-background-networking','--enable-unsafe-swiftshader']})
const page=await browser.newPage({viewport:{width:1550,height:940},acceptDownloads:true,serviceWorkers:'block'})
page.setDefaultTimeout(180000)
const failures=[]
page.on('pageerror',e=>failures.push(e.message))
await page.route('**/*',r=>new URL(r.request().url()).origin===origin?r.continue():r.abort())
let startupFailures=0
if(process.env.AIBO_RETRY)await page.route(/\/assets\/builderWorker-[\w-]+\.js$/,r=>{
  if(!startupFailures && new URL(r.request().url()).origin===origin){
    startupFailures++
    return r.fulfill({status:503,contentType:'text/plain',body:'Temporary startup failure'})
  }
  return r.fallback()
})
const id=name=>page.getByTestId(name)
const button=name=>page.getByRole('button',{name,exact:true})
async function review(label,die){
  await id('model-review').waitFor()
  if(await id('model-review').getAttribute('aria-expanded')!=='true')await id('model-review').click()
  await page.waitForFunction(()=>['upper','lower'].every(side=>
    /已封闭|检查未通过/.test(document.querySelector('[data-testid=print-'+side+'] .model-title')?.innerText)))
  const layers=await page.evaluate(()=>window.__aierViewport.printInfo().map(({key,faces,visible})=>({key,faces,visible})))
  const messages=await page.locator('.case-models .warn-box,.case-models .die-warning').allTextContents()
  console.log(label,JSON.stringify(layers),messages.join(' ').slice(0,220))
  for(const side of ['upper','lower'])if(!layers.some(l=>l.key==='print-'+side&&l.visible&&l.faces>0))
    failures.push(label+' missing '+side)
  if(die!=='一体代型'&&!layers.some(l=>l.key.startsWith('die-')&&l.faces>0))failures.push(label+' missing die')
}
async function download(key){
  const [file]=await Promise.all([page.waitForEvent('download'),id(key).click()])
  const bytes=readFileSync(await file.path())
  await file.delete()
  assert(bytes.length>84)
  assert.equal(bytes.length,84+50*bytes.readUInt32LE(80))
  console.log('PASS',key,bytes.readUInt32LE(80),'faces')
}
try{
  await page.goto(origin)
  await rebuilt?.replace(page)
  await page.getByLabel('目标牙位',{exact:true}).selectOption(tooth)
  await page.locator('input[webkitdirectory]').setInputFiles(dir)
  await button('下一步').click()
  await page.locator('.req-footer .primary-action').click()
  await id('design-btn').click()
  await page.waitForFunction(()=>!!window.__aierState().design && !window.__aierState().designBusy)
  await review('默认全颌蜂窝','额外代型')
  rebuilt?.verify()
  if(process.env.AIBO_RETRY)assert.equal(startupFailures,1)
  if(process.env.AIBO_VARIANTS){
    for(const [range,model,die,base] of [
      ['全颌','实心','额外代型','带底座模型'],
      ['全颌','实心','可拆卸代型','带底座模型'],
      ['半颌','实心','额外代型','无底座模型'],
      ['局部','实心','一体代型','带底座模型'],
      ['全颌','空心','额外代型','带底座模型'],
      ['全颌','贯穿蜂窝','额外代型','无底座模型'],
    ]){
      await button('修改需求').click()
      for(const [key,value] of Object.entries({range,die,model,base})) await page.locator('#req-'+key).selectOption(value)
      await button('下一步').click()
      await button('应用设计需求').click()
      await review(range+model+die,die)
    }
  }
  await button('数据下载').click()
  for(const key of ['export-stl','stl-upper','stl-lower','stl-die'])await download(key)
  assert.deepEqual(failures,[])
}finally{await browser.close();await rebuilt?.close()}
