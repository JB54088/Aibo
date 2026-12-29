// End-to-end local persistence test using only a synthetic single crown.
// Run against the built local preview with playwright-core on NODE_PATH.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
const { chromium } = createRequire(import.meta.url)('playwright-core')
const host = new URL(process.argv[2] || 'http://127.0.0.1:4174/')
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
  await page.mouse.click(x,y)
  await page.waitForFunction(()=> !window.__aierState().sculptBusy && window.__aierState().sculptSteps===1)
  const edited = (await state()).editCrown.checksum
  assert.notEqual(start,edited)
  await id('brush-paint').click()
  await page.mouse.click(x,y)
  await page.waitForFunction(()=>!window.__aierState().sculptBusy && window.__aierViewport.sculptInfo().maskVisible)
  const mask = await id('mask-count').innerText()
  assert.match(mask,/[1-9]/)
  await id('brush-feature').click()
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
  await button('退出冠编辑').click()
  const restored = await download()
  assert.deepEqual(restored,file)
  console.log('PASS actual pointer release, change tool, save, reload, resume and binary-identical STL',file.length,mask)
  await page.reload()
  page.once('dialog', d=>d.accept())
  await button('删除草稿').click()
  await id('resume-crown').waitFor({state:'detached'})
  assert.deepEqual(errors,[])
  console.log('PASS deletion and no page errors')
} catch(error) {
  console.error(errors,(await page.locator('body').innerText()).slice(-650))
  await shot('failure')
  throw error
} finally { await browser.close() }
