// Optional, entirely local regression for a paired, registered posterior case
// with an automatic target and measurable dynamic interference. No fixtures,
// identifiers, coordinates, screenshots or exports are written to the repo.
import assert from 'node:assert/strict'
import {readFileSync,readdirSync} from 'node:fs'
import {join} from 'node:path'
import {createRequire} from 'node:module'

const {chromium}=createRequire(import.meta.url)('playwright-core')
const dir=process.env.AIBO_PAIR
assert(dir,'Specify AIBO_PAIR with a local directory containing jaw PLYs')
const tooth=process.env.AIBO_TOOTH??'26'
const files=['LowerJaw','UpperJaw'].map(arch=>{
  const paths=readdirSync(dir).filter(n=>n.toLowerCase().endsWith(arch.toLowerCase()+'.ply'))
  assert.equal(paths.length,1,'Expected a unique '+arch+' PLY')
  return {name:arch+'.ply',mimeType:'application/octet-stream',buffer:readFileSync(join(dir,paths[0]))}
})
const origin='http://127.0.0.1:4174'
const browser=await chromium.launch({channel:process.env.AIBO_BROWSER||'msedge',headless:true,
  args:['--disable-background-networking','--enable-unsafe-swiftshader']})
try {
  const page=await browser.newPage({viewport:{width:1440,height:900},acceptDownloads:true,serviceWorkers:'block'})
  page.setDefaultTimeout(90000)
  await page.route('**/*',r=>new URL(r.request().url()).origin===origin?r.continue():r.abort())
  const errors=[]
  page.on('pageerror',err=>errors.push(err.message))
  const id=key=>page.getByTestId(key)
  const button=name=>page.getByRole('button',{name,exact:true})
  const download=async key=>{
    const [file]=await Promise.all([page.waitForEvent('download'),id(key).click()])
    const bytes=readFileSync(await file.path())
    assert.equal(bytes.length,84+50*bytes.readUInt32LE(80))
    assert(bytes.length>84)
    await file.delete()
    return bytes
  }
  await page.goto(origin)
  await page.getByLabel('目标牙位',{exact:true}).selectOption(tooth)
  const [dialog]=await Promise.all([page.waitForEvent('filechooser'),button('导入扫描模型').click()])
  await dialog.setFiles(files)
  await id('scan-preflight').filter({hasText:'牙模预检'}).waitFor()
  await button('下一步').click()
  await page.locator('.req-footer .primary-action').click()
  await page.waitForFunction(()=>window.__aierState().pointCount>0)
  await button('模型与视角设置').click()
  await page.getByText('自动定位候选',{exact:false}).first().waitFor()
  await button('模型与视角设置').click()
  await page.getByText(/悬突超限|边缘就位检查通过/).first().waitFor()
  if(!await button('按边缘线优化就位道').isVisible())await button('就位道编辑').click()
  await button('按边缘线优化就位道').click()
  await page.waitForFunction(()=>!!window.__aierState().axisStatus&&!window.__aierState().axisBusy)
  await page.getByText('边缘就位检查通过',{exact:false}).first().waitFor()
  await id('design-btn').click()
  await page.waitForFunction(()=>window.__aierViewport?.printInfo().length===3,undefined,{timeout:300000})
  const fit=id(Number(tooth)<30?'print-upper':'print-lower')
  await id('model-review').click()
  const assembly=await fit.getByTestId('fit-summary').filter({hasText:'当前牙冠重叠'}).innerText()
  console.log(assembly)
  const die=await fit.getByTestId('die-summary').innerText()
  assert.match(die,/按边缘线分割/)
  assert.doesNotMatch(die,/沟顶有遮挡|抽查未覆盖/)
  await button('数据下载').click()
  const original=await download('export-stl')
  for(const key of ['stl-upper','stl-lower','stl-die'])await download(key)
  await button('影像数据').click()
  await button('冠编辑').click()
  await button('咬合检测').click()
  await id('adapt-dynamic').click()
  console.log(await id('dynamic-status').filter({hasText:'可撤销'}).innerText())
  await id('save-crown-draft').click()
  await page.getByText('单冠草稿已保存至此浏览器',{exact:false}).waitFor()
  await button('数据下载').click()
  const changed=await download('export-stl')
  assert.notDeepEqual(changed,original)
  await page.reload()
  await id('resume-crown').click()
  await button('退出冠编辑').click()
  await button('下载牙冠').click()
  assert.deepEqual(await download('export-stl'),changed)
  assert.deepEqual(errors,[])
  console.log('PASS local workflow, fit inspection, STL, dynamic adjustment and restoration')
} finally {await browser.close()}
