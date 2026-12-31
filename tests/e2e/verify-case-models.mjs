// Optional headless browser acceptance test. Only built-in synthetic data.
// Start the preview first. playwright-core may be installed under NODE_PATH.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'

const { chromium } = createRequire(import.meta.url)('playwright-core')
const host = new URL(process.argv[2] || 'http://127.0.0.1:4174/')
assert(['127.0.0.1','localhost','[::1]'].includes(host.hostname))
const browser = await chromium.launch({ channel: process.env.AIBO_BROWSER || 'msedge',
  headless: true, args: ['--disable-background-networking','--enable-unsafe-swiftshader'] })
try {
  const page = await browser.newPage({ viewport:{ width:1440, height:900 }, acceptDownloads:true })
  const errors = []
  page.on('pageerror', e => errors.push(e.message))
  page.on('console', msg => {
    if (msg.type()==='error' && /shader|WebGL/i.test(msg.text())) errors.push(msg.text())
  })
  await page.route('**/*', route =>
    new URL(route.request().url()).origin === host.origin ? route.continue() : route.abort())
  page.setDefaultTimeout(150000)
  // Observe actual worker messages from the production app. Record no mesh data.
  await page.addInitScript(() => {
    const stats = window.caseStats = { design:0, review:0, upper:0, lower:0, fit:0, reused:0 }
    window.sculptCommands = []
    const arch = new WeakMap()
    const send = Worker.prototype.postMessage
    Worker.prototype.postMessage = function(data,...rest) {
      if (data?.action === 'open') arch.set(this,data.sample)
      if (data?.action === 'build' && arch.get(this)) stats[arch.get(this)]++
      if (data?.method === 'design_crown') stats.design++
      if (data?.method === 'brush_stream') for(const {arap} of data.args.samples) {
        if (arap) window.sculptCommands.push([arap.kind,!!arap.final,'stream'])
      }
      if (data?.method === 'crown_sculpt') window.sculptCommands.push([
        data.args.arap?.kind ?? 'legacy', !!data.args.arap?.final,
      ])
      if (data?.method === 'update_groove') stats.review++
      if (data?.crown && data.revision) {
        stats.fit++
        if (!data.target) stats.reused++
      }
      return send.call(this,data,...rest)
    }
  })
  const stats = () => page.evaluate(() => window.caseStats)
  const button = name => page.getByRole('button', {name,exact:true})
  const layers = () => page.evaluate(() => window.__aierViewport.printInfo())
  const waitForParts = async count => {
    const review = page.getByTestId('model-review')
    await review.waitFor()
    if (await review.getAttribute('aria-expanded') !== 'true') await review.click()
    await page.waitForFunction(n => window.__aierViewport?.printInfo().length === n ||
      document.querySelector('.case-models .warn-box'),count)
    const parts = await layers()
    assert.equal(parts.length,count,await page.getByLabel('配套牙模').innerText())
    assert(parts.every(p => p.faces > 0 && p.toScan.length === 16))
    return parts
  }
  const waitForFit = async () => {
    const fit = page.getByTestId('print-upper').getByTestId('fit-summary')
    await fit.filter({hasText:/当前牙冠重叠/}).waitFor()
    return fit.innerText()
  }
  async function download(id) {
    const [file] = await Promise.all([page.waitForEvent('download'),page.getByTestId(id).click()])
    const data = readFileSync(await file.path())
    assert.equal(data.length,84+50*data.readUInt32LE(80))
    return data
  }
  async function apply(range, model, die, base) {
    await button('修改需求').click()
    for (const [k,v] of Object.entries({range,model,die,base})) await page.locator('#req-'+k).selectOption(v)
    await button('下一步').click()
    await button('应用设计需求').click()
    return waitForParts(die === '一体代型' ? 2 : 3)
  }

  // The fixture opens on its underside. Exercise the thin, steep rim where
  // the original ARAP preview folded adjacent sliver faces on a short pull.
  // Returning to the same point after undo catches stale normals and picks.
  await page.goto(host.href)
  await button('已有牙冠编辑').click()
  await page.getByLabel('目标牙位',{exact:true}).selectOption('16')
  await page.getByTestId('file-input').setInputFiles({
    name:'crown.stl', mimeType:'application/octet-stream',
    buffer:readFileSync(new URL('../../fixtures/crown-16.stl',import.meta.url)),
  })
  await button('进入编辑').click()
  await page.waitForFunction(()=>window.__aierState?.().editCrown)
  if (!await button('雕刻').isVisible()) await button('冠编辑').click()
  if (!await page.getByTestId('brush-add').isVisible()) await button('雕刻').click()
  await page.getByTestId('brush-add').waitFor()
  assert.deepEqual(await page.getByRole('group',{name:'牙冠笔刷'}).getByRole('button').allTextContents(),['添加','去除','光滑','平滑'])
  for(const removed of ['feature','rbf','drag'])assert.equal(await page.getByTestId('brush-'+removed).count(),0)
  assert.equal(await page.getByTestId('brush-paint').isVisible(),false)
  assert.equal(await page.getByTestId('brush-advanced').count(),0)
  assert.equal(await page.getByTestId('brush-options').count(),0)
  await page.getByTestId('brush-settings').click()
  const before = await page.evaluate(()=>window.__aierState().editCrown.checksum)
  const [rimX,rimY] = await page.evaluate(()=>window.__aierViewport.crownExtremeScreenPoint([0,0,-1]))
  for (const kind of ['add','remove','smooth','flatten']) {
    await page.getByTestId('brush-'+kind).click()
    await page.getByTestId('sculpt-hardness').focus()
    await page.keyboard.press('ArrowRight')
    await button('平滑阶跃').click()
    await page.mouse.move(rimX,rimY)
    await page.mouse.down()
    await page.mouse.move(rimX+6,rimY+3,{steps:5})
    await page.mouse.up()
    await page.waitForFunction(()=>{
      const state=window.__aierState()
      return !state.sculptBusy && (state.sculptSteps===1 || document.querySelector('[data-testid=sculpt-status]'))
    },null,{timeout:20000})
    const state=await page.evaluate(()=>window.__aierState())
    assert.equal(state.sculptSteps,1,kind)
    assert.notEqual(state.editCrown.checksum,before,kind)
    assert.equal(await page.getByTestId('sculpt-status').count(),0,kind)
    await page.getByTestId('sculpt-undo').click()
    await page.waitForFunction(sum=>window.__aierState().editCrown.checksum===sum,before)
  }
  console.log('PASS four primary brushes, independent Taubin and adaptive smoothing, hardness, smoothstep and undo')

  // A mask must stay on the same material vertices when a tool changes.
  // Its own undo must never move teeth or consume a crown undo step.
  const maskCount = () => page.getByTestId('mask-count').evaluate(el =>
    Number(el.innerText.split(' ')[0].replace(/\D/g,'')))
  const waitMask = async visible => {
    await page.waitForFunction(show => {
      const state = window.__aierState()
      return !state.sculptBusy && (state.sculptStatus || window.__aierViewport.sculptInfo().maskVisible === show)
    },visible,{timeout:20000})
    const state = await page.evaluate(()=>window.__aierState())
    assert.equal(state.sculptStatus,null)
    assert.equal(state.editCrown.checksum,before)
    assert.equal(state.sculptSteps,0)
  }
  await page.getByTestId('brush-paint').click()
  await page.mouse.move(rimX,rimY)
  await page.mouse.down()
  await page.mouse.move(rimX+10,rimY+3,{steps:5})
  await page.mouse.up()
  await waitMask(true)
  const painted = await maskCount()
  assert(painted>0)
  await page.getByTestId('brush-flatten').click()
  await waitMask(true)
  assert.equal(await maskCount(),painted)
  await page.getByTestId('mask-toggle').click()
  await waitMask(false)
  assert.equal(await maskCount(),painted)
  await page.getByTestId('mask-toggle').click()
  await waitMask(true)
  await page.getByTestId('brush-paint').click()
  await page.getByTestId('mask-undo').click()
  await waitMask(false)
  await page.getByTestId('brush-erase').click()
  await page.getByTestId('mask-invert').click()
  await waitMask(true)
  assert((await maskCount())>painted)
  await page.getByTestId('mask-clear').click()
  await waitMask(false)
  assert.equal(await maskCount(),0)
  console.log('PASS crown mask color, tool switching, hide/show, stroke undo, inversion and clear preserve the geometry')

  await button('变形').click()
  await page.getByTestId('arap-translate').waitFor()
  assert.equal(await button('普通拖动').count(),0)
  for (const kind of ['translate','rotate','scale','occlusal']) {
    await page.evaluate(()=>{window.sculptCommands.length=0})
    await page.getByTestId('arap-'+kind).click()
    const version=await page.evaluate(()=>window.__aierViewport.sculptInfo().positionVersion)
    await page.mouse.move(rimX,rimY)
    await page.mouse.down()
    await page.mouse.move(rimX+4,rimY-3,{steps:5})
    await page.waitForFunction(v=>window.__aierViewport.sculptInfo().positionVersion>v,version,{timeout:20000})
    assert.equal(await page.evaluate(()=>window.__aierState().editCrown.checksum),before,kind)
    await page.mouse.up()
    await page.waitForFunction(()=>{
      const state=window.__aierState()
      return !state.sculptBusy && state.sculptSteps===1 && window.sculptCommands.at(-1)?.[1]
    },null,{timeout:20000})
    const commands=await page.evaluate(()=>window.sculptCommands)
    assert.deepEqual(commands[0],[kind,false,'stream'])
    assert.equal(commands.filter(([,final])=>final).length,1)
    const result=await page.evaluate(()=>window.__aierState())
    assert.equal(result.sculptSteps,1,kind)
    assert.notEqual(result.editCrown.checksum,before,kind)
    assert.equal(await page.getByTestId('sculpt-status').count(),0,kind)
    await button('撤销冠编辑').click()
    await page.waitForFunction(sum=>window.__aierState().editCrown.checksum===sum,before)
  }
  console.log('PASS streamed local move, rotate, scale, occlusal and one-step undo')

  // An unrelated partial OBJ under 22 mm, with no tooth or registration.
  // Include a broken second jaw and a scanner screenshot to verify that an
  // independent valid arch still exports and stale geometry never leaks.
  await page.goto(new URL('?module=model-builder',host).href)
  const rows = []
  for (let j=0;j<=16;j++) for (let i=0;i<=20;i++) {
    const b=j*21+i+1
    rows.push('v '+i+' '+j+' '+Math.sin(i/3)*Math.sin(j/5))
    if (i && j) rows.push('f '+[b-22,b-21,b].join(' '),'f '+[b-22,b,b-1].join(' '))
  }
  const [newFiles] = await Promise.all([page.waitForEvent('filechooser'),button('导入扫描模型').click()])
  await newFiles.setFiles([
    {name:'new.obj',mimeType:'application/octet-stream',buffer:Buffer.from(rows.join('\n'))},
    {name:'preview.png',mimeType:'image/png',buffer:Buffer.from('ignored')},
    {name:'other.scanInfo',mimeType:'application/xml',buffer:Buffer.from('<UnknownScanner/>')},
    {name:'broken.ply',mimeType:'application/octet-stream',buffer:Buffer.from('broken')},
  ])
  await page.locator('#req-model').selectOption('实心')
  await page.getByLabel('上颌口扫文件').selectOption('0')
  await page.getByLabel('下颌口扫文件').selectOption('1')
  await page.getByTestId('scan-print').click()
  const raw = page.getByRole('dialog',{name:'调整配套牙模'})
  const [stl] = await Promise.all([page.waitForEvent('download'),
    raw.getByRole('button',{name:'导出上颌 STL',exact:true}).click()])
  const data = readFileSync(await stl.path())
  assert(data.readUInt32LE(80)>640)
  assert.equal(data.length,84+50*data.readUInt32LE(80))
  await raw.getByRole('button',{name:'下颌',exact:true}).click()
  await raw.locator('.mb-error:visible').first().waitFor()
  assert(await raw.getByRole('button',{name:'导出下颌 STL',exact:true}).isDisabled())
  await raw.getByRole('button',{name:/返回设计需求/}).click()
  assert.equal(await page.getByLabel('目标牙位',{exact:true}).inputValue(),'0')
  await page.getByRole('alert').filter({hasText:'未使用 scanInfo'}).waitFor()
  await page.getByLabel('目标牙位',{exact:true}).selectOption('26')
  assert(await button('下一步').isDisabled())
  assert.equal((await stats()).design,0)
  console.log('PASS partial scan, mixed input, no FDI and isolated failure')

  // The same scan can enter through the demo or a normal file selection.
  // Upload the lower arch first to catch accidental dependence on file order.
  const core = await import('../../frontend/generated/wasm/aier_core.js')
  await core.default({module_or_path:readFileSync(new URL('../../frontend/generated/wasm/aier_core_bg.wasm',import.meta.url))})
  for (const tooth of [16,26,46]) {
    await page.goto(host.href)
    await page.getByLabel('目标牙位',{exact:true}).selectOption(String(tooth))
    const files = ['lower','upper'].map(arch => ({
      name:arch+'.ply', mimeType:'application/octet-stream',
      buffer:tooth === 16 ? readFileSync(new URL('../../fixtures/mouth-'+arch+'.ply',import.meta.url))
        : Buffer.from(core.demo_jaw(tooth,arch === 'upper')),
    }))
    const [chooser] = await Promise.all([page.waitForEvent('filechooser'),button('导入扫描模型').click()])
    await chooser.setFiles(files)
    const preflight = page.getByTestId('scan-preflight').filter({hasText:'牙模预检'})
    await preflight.waitFor()
    const warning = await preflight.innerText()
    assert.match(warning,/下颌 · lower\.ply/)
    assert.match(warning,/上颌 · upper\.ply/)
    assert.equal(warning.split((tooth === 16 ? 15 : 17)+' 个独立区域').length,3)
    await button('下一步').click()
    await page.locator('.req-footer .primary-action').click()
    await page.getByText('边缘就位检查通过',{exact:false}).first().waitFor()
    assert(await page.getByTestId('design-btn').isEnabled())
    assert.equal((await stats()).design,0)
    console.log('PASS file import, preflight and automatic margin',tooth)
  }
  await page.goto(host.href)
  await page.getByLabel('目标牙位',{exact:true}).selectOption('26')
  await button('双颌示例').click()
  await button('3D 模型').click()
  assert.equal(await page.locator('#req-model').inputValue(),'贯穿蜂窝')
  await button('下一步').click()
  await page.locator('.req-footer .primary-action').click()
  const started = Date.now()
  await page.getByTestId('build-arch-only').click()
  const standalone = page.getByRole('dialog',{name:'调整配套牙模'})
  await standalone.getByText('仅一体牙模',{exact:false}).first().waitFor()
  for (const side of ['上颌','下颌']) {
    await standalone.getByRole('button',{name:side,exact:true}).click()
    const [download] = await Promise.all([page.waitForEvent('download'),
      standalone.getByRole('button',{name:'导出'+side+' STL',exact:true}).click()])
    const bytes = readFileSync(await download.path())
    assert.equal(bytes.length,84+50*bytes.readUInt32LE(80))
  }
  assert.equal(await standalone.getByRole('button',{name:'导出代型 STL'}).count(),0)
  assert.equal((await stats()).design,0)
  await standalone.getByRole('button',{name:/返回联合设计/}).click()
  const beforeDesign = await stats()
  await page.getByTestId('design-btn').click()
  const original = await waitForParts(3)
  assert.match(await waitForFit(), /代型/)
  console.log('Initial crown, both arches and fit',Date.now()-started,'ms')
  const path = part => page.getByTestId('print-upper').getByTestId('path-'+part)
  assert.match(await path('jaw').innerText(),/接触/)
  assert.match(await path('die').innerText(),/接触/)
  assert.equal(original.filter(p => p.visible).length,2)
  const first = await stats()
  assert.equal(first.design,1)
  assert.equal(first.lower,beforeDesign.lower+1)
  assert.equal(first.upper,beforeDesign.upper+1)
  async function setGroove(value, label) {
    await button('修改需求').click()
    await page.locator('.plan-tabs button').first().click()
    await page.locator('#req-groove').selectOption(value)
    await button('下一步').click()
    const before = await stats()
    const start = Date.now()
    await button('应用设计需求').click()
    await page.getByTestId('print-upper').getByText(label).waitFor()
    await waitForParts(3)
    const after = await stats()
    assert.equal(after.review,before.review + 1)
    assert.equal(after.upper,before.upper + 1)
    assert.equal(after.lower,before.lower,'unchanged opposing arch rebuilt')
    assert.equal(after.design,before.design,'groove update regenerated the crown')
    console.log('groove',value,Date.now()-start,'ms',after)
    await waitForFit()
    await button('数据下载').click()
    return download('stl-die')
  }
  const plain = await setGroove('否',/按边缘线分割.*未开沟/)
  const ditched = await setGroove('是',/按边缘线分割.*开沟去除/)
  assert(!plain.equals(ditched),'groove did not change the exported STL')
  await button('显示额外代型').click()
  await page.waitForFunction(() => window.__aierViewport.printInfo().some(p => p.key==='die-upper' && p.visible))
  assert(!(await layers()).find(p => p.key === 'print-upper').visible)
  await button('装配正视图').click()
  await button('冠编辑').click()
  await button('添加').click()
  await page.waitForFunction(() => window.__aierViewport.printInfo().length === 0)
  const rail=page.locator('.crown-dock')
  const compactBrush=page.getByTestId('sculpt-panel')
  assert.deepEqual(await rail.locator('.trim-row').allTextContents(),
    ['厚度检测','咬合检测','剖面图解','雕刻','变形','螺丝通道'])
  assert.doesNotMatch(await compactBrush.innerText(),/暂停笔刷|已雕刻|三维测距|缺少可靠|局部估计/)
  assert.equal(await compactBrush.locator(':scope > :last-child').getAttribute('data-testid'),'apply-contact')
  assert.equal(await compactBrush.locator('output:visible').count(),0)
  assert.equal(await page.getByTestId('gap-details').count(),0)
  const [x,y] = await page.evaluate(() => window.__aierViewport.crownExtremeScreenPoint([0,0,-1]))
  const reuseBeforeStroke=(await stats()).reused
  await page.mouse.move(x,y)
  if(process.env.AIBO_UI_SHOTS)await page.screenshot({path:'artifacts/screenshots/freeform-generated.png'})
  await page.mouse.down()
  await page.mouse.move(x+5,y+3,{steps:4})
  await page.mouse.up()
  await page.waitForFunction(() => !window.__aierState().sculptBusy && window.__aierState().sculptSteps===1)
  assert.doesNotMatch(await compactBrush.innerText(),/已雕刻|暂停笔刷/)
  await page.getByTestId('sculpt-undo').click()
  await page.waitForFunction(()=>window.__aierState().sculptSteps===0)
  await page.getByTestId('sculpt-redo').click()
  await page.waitForFunction(()=>window.__aierState().sculptSteps===1)
  // Check the brush-only edit before the separate full solve. The fit Worker
  // intentionally releases its BVHs after 60 seconds without measurements.
  await page.locator('.case-bar .primary-action').click()
  await waitForParts(3)
  await waitForFit()
  assert((await stats()).reused > reuseBeforeStroke,'sculpting retransmitted the fixed jaw and die')
  await button('冠编辑').click()
  await button('添加').click()
  const comparison=page.getByTestId('fit-comparison')
  const antagonist=button('对颌距离色图')
  await button('查看静态咬合距离').click()
  await antagonist.waitFor()
  assert.equal(await antagonist.getAttribute('aria-pressed'),'true')
  const measured=(await antagonist.locator('span').allTextContents())[2]
  const solves=(await stats()).design
  const target=page.getByLabel('静态咬合距离',{exact:true})
  await target.fill('0.48')
  await target.blur()
  assert.match(await comparison.innerText(),/目标待应用/)
  assert.equal((await antagonist.locator('span').allTextContents())[2],measured)
  assert.equal((await stats()).design,solves)
  await page.getByTestId('apply-contact').click()
  await page.waitForFunction(()=>document.querySelector('[data-testid=movement-map]')||
    document.querySelector('.notice:not(.working)'))
  assert(await page.getByTestId('movement-map').isVisible(),await page.locator('.notice').allTextContents())
  assert.match(await comparison.innerText(),/已迁移雕刻/)
  assert.equal((await stats()).design,solves+1)
  await page.getByTestId('movement-map').click()
  assert.equal(await page.getByTestId('movement-map').getAttribute('aria-pressed'),'true')
  assert.match(await comparison.innerText(),/0\.001 mm/)
  assert(await button('撤销冠编辑').isEnabled())
  await button('关闭三维测距').click()
  assert.equal(await comparison.count(),0)
  await button('咬合检测').click()
  const scale=page.getByRole('group',{name:'咬合距离色标'})
  await scale.waitFor()
  await page.waitForFunction(()=>window.__aierViewport.heatInfo().crownColored)
  const upper=scale.getByLabel('色标上限',{exact:true})
  await button('增加色标上限').click()
  assert.equal(await upper.innerText(),'0.24')
  await button('减少色标上限').click()
  assert.equal(await upper.innerText(),'0.23')
  if(process.env.AIBO_UI_SHOTS)await rail.screenshot({path:'artifacts/screenshots/crown-dock.png'})
  await button('检测设置').click()
  assert(await button('邻接检测').isVisible())
  assert(await page.getByTestId('adapt-dynamic').isVisible())
  await button('检测设置').click()
  await button('咬合检测').click()
  console.log('PASS compact crown controls, adjustable colour scale and optional inspection details')
  console.log('PASS live gap comparison, single solve, preserved sculpt and outer displacement map')
  await page.locator('.case-bar .primary-action').click()
  await waitForParts(3)
  await button('数据下载').click()
  const crown = await download('export-stl')
  await page.getByTestId('shadow-map').click()
  assert.match(await page.getByTestId('export-review').innerText(),/XYZ/)
  const pathMap=page.getByTestId('motion-map-left')
  await pathMap.click()
  assert.equal(await page.getByTestId('shadow-map').getAttribute('aria-pressed'),'false')
  assert.match(await page.getByTestId('export-review').innerText(),/全程 121 个位置/)
  await page.getByTestId('shadow-map').click()
  assert.equal(await pathMap.getAttribute('aria-pressed'),'false')
  await page.getByTestId('shadow-map').click()
  const jaw = await download('stl-upper')
  await download('stl-lower')
  const firstInsert = await download('stl-die')
  assert.match(await waitForFit(), /代型/)
  await setGroove('否',/按边缘线分割.*未开沟/)
  assert(crown.equals(await download('export-stl')),'groove change lost the sculpted crown')
  assert(firstInsert.equals(await setGroove('是',/按边缘线分割.*开沟去除/)))
  assert(crown.equals(await download('export-stl')),'restoring groove changed the sculpted crown')
  assert.match(await page.getByTestId('print-upper').innerText(),/按边缘线分割.*开沟去除/)
  await page.getByTestId('print-upper').getByRole('button',{name:'调整'}).click()
  const adjust = page.getByRole('dialog',{name:'调整配套牙模'})
  assert(!await adjust.getByLabel('裁剪线',{exact:true}).isChecked())
  await adjust.getByLabel('查看代型').check()
  await adjust.getByLabel('边缘线',{exact:true}).waitFor()
  assert(await adjust.getByLabel('边缘线',{exact:true}).isChecked())
  await adjust.getByTestId('groove-audit').waitFor()
  assert.match(await adjust.getByTestId('fit-detail').innerText(),/代型重叠/)
  const approach = adjust.getByTestId('seating-detail')
  assert.match(await approach.innerText(), /动态就位 · 代型/)
  const slider = approach.getByLabel('牙冠距就位终点')
  await approach.getByRole('button',{name:'演示就位'}).click()
  await page.waitForFunction(()=>Number(document.querySelector('[aria-label="牙冠距就位终点"]').value)>0)
  await approach.getByRole('button',{name:'演示就位'}).waitFor()
  if (await button('定位首次接触').count()) {
    const stopped = await slider.inputValue()
    await button('定位首次接触').click()
    assert.equal(await slider.inputValue(),stopped)
  }
  await approach.getByRole('button',{name:'终点',exact:true}).click()
  assert.equal(Number(await slider.inputValue()),0)
  await approach.getByRole('button',{name:'隐藏演示牙冠'}).click()
  await adjust.getByRole('slider',{name:'轮廓外扩'}).press('ArrowRight')
  await adjust.locator('section.mb-jaw:visible footer b').waitFor()
  await adjust.getByRole('button',{name:/返回联合设计/}).click()
  await waitForParts(3)
  assert(!firstInsert.equals(await download('stl-die')), 'offset did not change the die')
  assert(jaw.equals(await download('stl-upper')), 'copy changed its parent arch')
  assert(crown.equals(await download('export-stl')), 'die adjustment changed the crown')

  await apply('局部','实心','一体代型','带底座模型')
  assert.doesNotMatch(await waitForFit(), /代型/)
  await button('数据下载').click()
  assert(crown.equals(await download('export-stl')), 'changing print options lost the crown edit')
  assert(!jaw.equals(await download('stl-upper')), 'unchanged print mesh')
  await page.getByTestId('print-upper').getByRole('button',{name:'调整'}).click()
  const dialog = page.getByRole('dialog',{name:'调整配套牙模'})
  await dialog.getByRole('button',{name:'平板形'}).click()
  await dialog.locator('section.mb-jaw:visible [data-testid=mb-structure]').filter({hasText:'平板台阶'}).waitFor()
  await dialog.getByRole('slider',{name:'底座高度'}).press('ArrowRight')
  await dialog.locator('section.mb-jaw:visible footer b').waitFor()
  await dialog.getByRole('button',{name:/返回联合设计/}).click()
  await waitForParts(2)
  // At height 6.1 and offset 0.85 the original 4-band cutter produced
  // a self-intersection on float32 export. Both inserts must still pass.
  await apply('半颌','空心','额外代型','无底座模型')
  await page.getByTestId('print-upper').getByRole('button',{name:'调整'}).click()
  assert.equal(await dialog.getByRole('slider',{name:'封边高度'}).inputValue(),'6.1')
  assert.match(await dialog.locator('section.mb-jaw:visible [data-testid=mb-structure]').innerText(),/直壁/)
  assert.equal(await dialog.getByRole('slider',{name:'轮廓外扩'}).inputValue(),'0.85')
  assert.match(await dialog.getByTestId('groove-audit').innerText(),/槽内残留 0 条/)
  await dialog.getByRole('button',{name:/返回联合设计/}).click()
  const removable = await apply('全颌','实心','可拆卸代型','带底座模型')
  assert(removable.every(p => p.visible))
  assert.match(await waitForFit(), /代型/)
  assert.match(await page.getByTestId('print-upper').innerText(),/拔出检查通过/)
  await page.getByTestId('print-upper').getByRole('button',{name:'调整'}).click()
  await dialog.getByLabel('自适应分割轮廓').check()
  await dialog.getByLabel('局部可变宽度开沟').check()
  await dialog.getByTestId('width-range').waitFor()
  await dialog.getByTestId('contour-range').waitFor()
  await dialog.getByTestId('adaptive-plan').waitFor()
  assert.match(await dialog.getByTestId('groove-audit').innerText(),/槽内残留 0 条/)
  await dialog.getByRole('button',{name:/返回联合设计/}).click()
  await waitForParts(3)
  assert.match(await waitForFit(), /代型/)
  assert.match(await page.getByTestId('print-upper').innerText(),/可变沟宽.*拔出检查通过/)
  await button('数据下载').click()
  await download('stl-die')
  assert.deepEqual(errors,[])
  console.log('PASS combined crown and print models, sculpt, prescription changes and STL')
} finally {
  await browser.close()
}
