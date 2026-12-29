// Run against the local production preview. Uses the built-in paired sample,
// the normal workbench controls and real STL downloads; no worker overrides.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'

const { chromium } = createRequire(import.meta.url)('playwright-core')
const host = new URL(process.argv[2] || 'http://127.0.0.1:4174/')
assert(['127.0.0.1','localhost','[::1]'].includes(host.hostname))
const browser = await chromium.launch({ channel:process.env.AIBO_BROWSER || 'msedge',
  headless:true, args:['--disable-background-networking','--enable-unsafe-swiftshader'] })
const page = await browser.newPage({ viewport:{ width:1440, height:900 }, acceptDownloads:true })
const errors = []
page.on('pageerror', e => errors.push(e.message))
page.setDefaultTimeout(90000)
const button = name => page.getByRole('button', {name,exact:true})
const panel = page.getByTestId('print-upper')
const partial = page.getByTestId('arch-only-upper')
const dialog = page.getByRole('dialog',{name:'调整配套牙模'})
const jaw = dialog.locator('section.mb-jaw:visible')
const variable = jaw.getByLabel('局部可变宽度开沟')
const taper = jaw.getByRole('slider',{name:'侧壁锥度'})
const offset = jaw.getByRole('slider',{name:'轮廓外扩'})
async function layers(count) {
  await page.waitForFunction(n => {
    const parts = window.__aierViewport?.printInfo()
    return parts?.length === n && parts.every(p => p.faces > 0) &&
      parts.some(p => p.key === 'print-upper' && p.visible) &&
      parts.some(p => p.key === 'print-lower' && p.visible)
  },count)
}
async function changeDie(die) {
  await button('修改需求').click()
  await page.locator('#req-die').selectOption(die)
  await button('下一步').click()
  await button('应用设计需求').click()
  await panel.getByTestId('die-summary').waitFor()
  await layers(3)
}
async function download(locator, expected) {
  const [file] = await Promise.all([page.waitForEvent('download'), locator.click()])
  assert.equal(file.suggestedFilename(),expected)
  const data = readFileSync(await file.path())
  assert(data.readUInt32LE(80) > 0)
  assert.equal(data.length,84+50*data.readUInt32LE(80))
  return data
}
async function stl(id, expected) {
  if (!await page.getByTestId('stl-upper').isVisible()) await button('数据下载').click()
  return download(page.getByTestId('stl-'+id), 'Aibo-'+expected+'.stl')
}
async function challenge(die, reference) {
  await panel.getByRole('button',{name:'调整'}).click()
  // These are all permitted inputs. At 1 mm depth and 8° taper the
  // prescribed 0.20 mm offset cannot provide the required 0.10 mm support.
  await variable.check()
  await taper.press('End')
  await offset.press('Home')
  assert.equal(await taper.inputValue(),'8')
  assert.equal(await offset.inputValue(),'0.2')
  await jaw.locator('footer').filter({hasText:'仅一体牙模通过检查'}).waitFor()
  assert.equal(await jaw.getByLabel('查看代型').count(),0)
  assert.equal(await jaw.getByRole('button',{name:'导出代型 STL'}).count(),0)
  assert.match(await jaw.locator('.mb-legend').innerText(),/实心模型/)
  await dialog.getByRole('button',{name:/返回联合设计/}).click()
  await partial.filter({hasText:die+'未生成'}).waitFor()
  await layers(2)
  const reason = await partial.innerText()
  assert.match(reason,/支承|外扩|沟宽/)
  if (die === '可拆卸代型') assert.match(reason,/未开定位孔/)
  const base = await download(panel.getByRole('button',{name:'单独导出上颌牙模 STL'}),
    'Aibo-upper-solid-arch-only.stl')
  assert(base.equals(reference),'the fallback must equal the corresponding verified intact arch')
  await panel.getByRole('button',{name:'重试代型'}).click()
  await partial.waitFor({state:'detached'})
  await partial.filter({hasText:die+'未生成'}).waitFor()
  await layers(2)
  assert(reference.equals(await stl('upper','upper-solid-arch-only')))
  assert.equal(await page.getByTestId('stl-die').count(),0)
  console.log('PASS',die,reason,'intact STL',base.length,'bytes, no stale insert after retry')

  await panel.getByRole('button',{name:'调整'}).click()
  assert.equal(await offset.inputValue(),'0.2')
  assert(await variable.isChecked())
  await variable.uncheck()
  await taper.fill('3')
  await offset.fill('0.8')
  await jaw.getByLabel('查看代型').waitFor()
  await dialog.getByRole('button',{name:/返回联合设计/}).click()
  await layers(3)
  assert.equal(await partial.count(),0)
}

try {
  await page.goto(host.href)
  await page.getByLabel('目标牙位',{exact:true}).selectOption('26')
  await button('双颌示例').click()
  await page.locator('#req-gingival').fill('1')
  await button('3D 模型').click()
  await page.locator('#req-model').selectOption('实心')
  await page.locator('#req-base').selectOption('带底座模型')
  await page.locator('#req-die').selectOption('一体代型')
  await button('下一步').click()
  await page.locator('.req-footer .primary-action').click()
  await page.getByTestId('design-btn').click()
  await layers(2)
  await page.getByTestId('model-review').click()
  const upper = await stl('upper','upper-solid')
  const lower = await stl('lower','lower-solid')
  await changeDie('可拆卸代型')
  const socket = await stl('upper','upper-socket')
  assert(!socket.equals(upper))
  const insert = await stl('die','upper-insert')
  await challenge('可拆卸代型',upper)
  assert(socket.equals(await stl('upper','upper-socket')))
  assert(insert.equals(await stl('die','upper-insert')))
  await changeDie('额外代型')
  const intact = await stl('upper','upper-solid')
  const copy = await stl('die','upper-insert')
  await button('显示额外代型').click()
  await page.waitForFunction(() => window.__aierViewport.printInfo().some(p => p.key === 'print-upper' && !p.visible))
  await challenge('额外代型',intact)
  assert(copy.equals(await stl('die','upper-insert')))
  assert(lower.equals(await stl('lower','lower-solid')))
  assert.deepEqual(errors,[])
  console.log('PASS visible jaw restored, unchanged lower jaw, original socket and both inserts recovered exactly')
} catch (e) {
  console.error((await page.locator('body').innerText()).slice(-1400), errors)
  throw e
} finally {
  await browser.close()
}
