// Optional, entirely local regression for a paired, registered posterior case
// with an automatic target and measurable dynamic interference. No fixtures,
// identifiers, coordinates, screenshots or exports are written to the repo.
import assert from 'node:assert/strict'
import {readFileSync,readdirSync} from 'node:fs'
import {join} from 'node:path'
import {createRequire} from 'node:module'
import {checkSection} from './verify-section.mjs'

const {chromium}=createRequire(import.meta.url)('playwright-core')
const dir=process.env.AIBO_PAIR
assert(dir,'Specify AIBO_PAIR with a local directory containing jaw PLYs')
const tooth=process.env.AIBO_TOOTH??'26'
const files=['LowerJaw','UpperJaw'].map(arch=>{
  const paths=readdirSync(dir).filter(n=>n.toLowerCase().endsWith(arch.toLowerCase()+'.ply'))
  assert.equal(paths.length,1,'Expected a unique '+arch+' PLY')
  return {name:arch+'.ply',mimeType:'application/octet-stream',buffer:readFileSync(join(dir,paths[0]))}
})
const origin=new URL(process.argv[2]||'http://127.0.0.1:4174').origin
assert(['127.0.0.1','localhost','[::1]'].includes(new URL(origin).hostname))
const browser=await chromium.launch({channel:process.env.AIBO_BROWSER||'msedge',headless:true,
  args:['--disable-background-networking','--enable-unsafe-swiftshader']})
try {
  const page=await browser.newPage({viewport:{width:1440,height:900},acceptDownloads:true,serviceWorkers:'block'})
  page.setDefaultTimeout(process.env.AIBO_CHECK_PATHS?180000:90000)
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
  // Clean scans have no warning panel after preflight.
  await page.locator('.scan-preflight.checking').waitFor({state:'hidden'})
  await button('下一步').click()
  await page.locator('.req-footer .primary-action').click()
  await page.waitForFunction(()=>window.__aierState().pointCount>0)
  await button('模型与视角设置').click()
  await page.getByText('自动定位候选',{exact:false}).first().waitFor()
  await button('模型与视角设置').click()
  await page.getByText(/悬突超限|边缘就位检查通过/).first().waitFor()
  const blocked=await page.getByText('悬突超限',{exact:true}).first().isVisible()
  if(process.env.AIBO_MANUAL_AXIS){
    if(!await button('按边缘线优化就位道').isVisible())await button('就位道编辑').click()
    await button('按边缘线优化就位道').click()
    await page.waitForFunction(()=>!!window.__aierState().axisStatus&&!window.__aierState().axisBusy)
    await page.getByText('边缘就位检查通过',{exact:false}).first().waitFor()
  }
  await id('design-btn').click()
  await page.waitForFunction(()=>window.__aierViewport?.printInfo().length===3,undefined,{timeout:300000})
  if(blocked&&!process.env.AIBO_MANUAL_AXIS){
    assert.match(await page.evaluate(()=>window.__aierState().axisStatus),/已自动调整就位道/)
    console.log('PASS one-click margin constrained axis search and paired print')
  }
  const fit=id(Number(tooth)<30?'print-upper':'print-lower')
  const checkFit=async label=>{
    const toggle=id('model-review')
    if(await toggle.getAttribute('aria-expanded')!=='true')await toggle.click()
    const assembly=await fit.getByTestId('fit-summary').filter({hasText:'当前牙冠重叠'}).innerText()
    console.log(label,assembly)
    assert.match(assembly,/代型/)
    assert.doesNotMatch(assembly,/未完成就位路径核查/)
  }
  await checkFit('initial')
  const die=await fit.getByTestId('die-summary').innerText()
  assert.match(die,/按边缘线分割/)
  assert.doesNotMatch(die,/沟顶有遮挡|抽查未覆盖/)
  await button('数据下载').click()
  let original=await download('export-stl')
  const quality=id('export-review').getByTestId('crown-quality')
  assert.equal(await quality.getAttribute('data-level'),'critical')
  assert.match(await quality.innerText(),/优先处理/)
  assert.match(await id('export-review').innerText(),/与对颌相交或接触的冠面/)
  for(const key of ['stl-upper','stl-lower','stl-die'])await download(key)
  if(process.env.AIBO_CHECK_PATHS){
    if(process.env.AIBO_RIM_LIMIT)await page.getByLabel('最大偏转').selectOption(process.env.AIBO_RIM_LIMIT)
    await id('rim-search').click()
    await id('rim-apply').waitFor()
    assert.deepEqual(await download('export-stl'),original)
    const review=id('export-review')
    const version=await review.locator('strong').first().innerText()
    await id('rim-apply').click()
    await page.waitForFunction(v=>{const s=document.querySelector('[data-testid="export-review"] strong')
      return s&&s.textContent!==v},version,{timeout:180000})
    await id('motion-map-left').click()
    assert.equal(await id('shadow-map').getAttribute('aria-pressed'),'false')
    assert.match(await review.innerText(),/全程 121 个位置/)
    const updated=await download('export-stl')
    assert.notDeepEqual(updated,original)
    if(process.env.AIBO_EXPECT_DIE_REJECTION){
      assert(process.env.AIBO_RESTORE_RIM)
      console.log(await id('rim-die-warning').innerText())
      assert.equal(await id('stl-die').count(),0)
    }else{
      await checkFit('after axis')
      assert.match(await id('rim-compare').innerText(),/代型重叠/)
      await download('stl-die')
    }
    if(process.env.AIBO_RESTORE_RIM){
      await id('rim-restore').click()
      await page.waitForFunction(()=>!window.__aierState().axisBusy)
      assert.equal(await id('rim-compare').count(),0)
      assert.deepEqual(await download('export-stl'),original)
      await checkFit('restored')
      await download('stl-die')
      console.log('PASS restored original STL exactly after axis change')
    }else original=updated
    console.log('PASS confirmed rim axis rebuild and motion map')
  }
  await button('影像数据').click()
  await button('冠编辑').click()
  if(process.env.AIBO_CHECK_BRUSH){
    if(!await id('brush-add').isVisible())await button('雕刻').click()
    await id('brush-add').click()
    const [x,y]=await page.evaluate(side=>window.__aierViewport.crownExtremeScreenPoint([0,0,side]),
      Number(tooth)<30?-1:1)
    const version=await page.evaluate(()=>window.__aierViewport.sculptInfo().positionVersion)
    await page.mouse.move(x,y)
    await page.mouse.down()
    await page.waitForFunction(v=>window.__aierViewport.sculptInfo().positionVersion>v||
      document.querySelector('[data-testid=sculpt-status]'),version,{timeout:10000})
    await page.mouse.move(x+7,y+4,{steps:5})
    await page.mouse.up()
    await page.waitForFunction(()=>!window.__aierState().sculptBusy)
    assert.equal((await id('sculpt-status').allTextContents()).join(''),'')
    assert.equal(await page.evaluate(()=>window.__aierState().sculptSteps),1)
    await id('sculpt-undo').click()
    await page.waitForFunction(()=>window.__aierState().sculptSteps===0)
    await id('sculpt-redo').click()
    await page.waitForFunction(()=>window.__aierState().sculptSteps===1)
    await id('sculpt-undo').click()
    await page.waitForFunction(()=>window.__aierState().sculptSteps===0)
    console.log('PASS local brush delta before release, undo, redo and restore')
    for(const kind of ['smooth','flatten','translate']){
      if(kind==='translate'){
        await button('变形').click()
        await id('arap-translate').click()
      }else await id('brush-'+kind).click()
      const version=await page.evaluate(()=>window.__aierViewport.sculptInfo().positionVersion)
      await page.mouse.move(x,y)
      await page.mouse.down()
      await page.mouse.move(x+4,y-3,{steps:4})
      await page.waitForFunction(v=>window.__aierViewport.sculptInfo().positionVersion>v||
        document.querySelector('[data-testid=sculpt-status]'),version,{timeout:15000})
      await page.mouse.up()
      await page.waitForFunction(()=>!window.__aierState().sculptBusy)
      assert.equal((await id('sculpt-status').allTextContents()).join(''),'',kind)
      assert.equal(await page.evaluate(()=>window.__aierState().sculptSteps),1,kind)
      await id('sculpt-undo').click()
      await page.waitForFunction(()=>window.__aierState().sculptSteps===0)
      console.log('PASS local',kind,'live edit, one-step undo')
    }
    await button('雕刻').click()
  }
  await checkSection(page)
  await button('检测设置').click()
  if(process.env.AIBO_CHECK_PATHS){
    await button('邻接检测').click()
    await id('flank-map').click()
    await page.waitForFunction(()=>window.__aierViewport.heatInfo().flankFaceCount>0)
    await id('flank-map').click()
    await page.waitForFunction(()=>window.__aierViewport.heatInfo().flankFaceCount===0)
    console.log('PASS continuous arch flank geometry visibility')
  }
  await button('咬合检测').click()
  if(process.env.AIBO_CHECK_PATHS)await id('dynamic-passes-3').click()
  await id('adapt-dynamic').click()
  console.log(await id('dynamic-status').filter({hasText:'可撤销'}).innerText())
  await id('save-crown-draft').click()
  await page.getByText('单冠草稿已保存至此浏览器',{exact:false}).waitFor()
  await button('数据下载').click()
  const changed=await download('export-stl')
  assert.notDeepEqual(changed,original)
  if(process.env.AIBO_CHECK_PATHS)await checkFit('after motion')
  await page.reload()
  await id('resume-crown').click()
  await button('退出冠编辑').click()
  await button('下载牙冠').click()
  assert.deepEqual(await download('export-stl'),changed)
  assert.deepEqual(errors,[])
  console.log('PASS local workflow, fit inspection, STL, dynamic adjustment and restoration')
} finally {await browser.close()}
