// Runs on the bundled synthetic case only, unless called from the opt-in
// local scan test. The latter never writes screenshots or patient coordinates.
import assert from 'node:assert/strict'
import {createRequire} from 'node:module'
import {pathToFileURL} from 'node:url'

export async function checkSection(page,shot=async()=>{}){
  const button=name=>page.getByRole('button',{name,exact:true})
  const id=key=>page.getByTestId(key)
  const eye=key=>page.locator('.scan-layers [data-layer='+key+'] button')
  const info=()=>page.evaluate(()=>window.__aierViewport.heatInfo())
  await page.waitForFunction(()=>window.__aierViewport.heatInfo().minimumFaces>0||
    document.querySelector('[data-testid=minimum-reference] .line-action'))
  const start=await info()
  assert(start.minimumFaces>0 && start.marginVisible,await id('minimum-reference').innerText())
  await eye('crown').click()
  const slider=page.locator('.scan-layers [data-layer=minimum] input')
  await slider.fill('63')
  await page.waitForFunction(()=>Math.abs(window.__aierViewport.heatInfo().minimumOpacity-.63)<1e-5)
  await shot('reference')
  await eye('minimum').click()
  assert(!(await info()).minimum && (await info()).marginVisible)
  await eye('margin').click()
  assert(!(await info()).marginVisible)
  await eye('margin').click()
  await eye('minimum').click()
  await eye('crown').click()
  console.log('PASS independent reference / margin',start.minimumFaces,'faces')
  await button('剖面图解').click()
  await page.locator('svg.draw-section').waitFor()
  const [x,y]=await page.evaluate(()=>{
    const v=window.__aierViewport
    const pts=[[1,0,0],[-1,0,0],[0,1,0],[0,-1,0],[0,0,1],[0,0,-1]].map(a=>v.crownExtremeScreenPoint(a))
    return [0,1].map(k=>pts.reduce((t,p)=>t+p[k]/pts.length,0))
  })
  await page.mouse.move(x-55,y-19)
  await page.mouse.down()
  await page.mouse.move(x+55,y+19,{steps:6})
  await page.mouse.up()
  await button('绘制剖面').waitFor()
  await page.waitForFunction(()=>{
    const state=window.__aierViewport.heatInfo()
    return state.sectionGuideVisible&&state.innerSectionCount>0&&state.minimumSectionCount>0
  })
  const state=await info()
  assert(state.sectionCount>0&&state.innerSectionCount>0&&state.minimumSectionCount>0&&state.prepSectionCount>0)
  await id('section-expand').click()
  const profile=id('section-profile')
  await page.locator('.section-reader.expanded').waitFor()
  await button('重置剖面视图').click()
  const pair=await id('section-canvas').evaluate(svg=>{
    const sample=key=>{
      const path=svg.querySelector('path[data-layer='+key+']'),matrix=path.getScreenCTM()
      const length=path.getTotalLength(),points=[]
      for(let j=0;j<512;j++){
        const p=path.getPointAtLength((j+.5)/512*length)
        const screen=p.matrixTransform(matrix)
        if(document.elementFromPoint(screen.x,screen.y)?.closest('svg')===svg)
          points.push({x:p.x,y:p.y,sx:screen.x,sy:screen.y})
      }
      return points
    }
    const outer=sample('outer'),reference=sample('minimum')
    // Select a well-separated region, independent of shape / view direction.
    let best
    for(const p of reference){
      let q,mm=Infinity
      for(const other of outer){
        const d=Math.hypot(p.x-other.x,p.y-other.y)
        if(d<mm){q=other;mm=d}
      }
      if(q&&(!best||best.mm<mm))best={p,q,mm}
    }
    return best
  })
  assert(pair&&pair.mm>0)
  for(const p of [pair.p,pair.q])await page.mouse.click(p.sx,p.sy)
  const label=profile.getByTestId('section-label')
  await label.waitFor()
  const text=await id('section-reading').innerText()
  assert.match(text,/最小厚度.*外冠/)
  const mm=Number(text.match(/([\d.]+)\s*mm/)[1])
  assert(Math.abs(mm-pair.mm)<.05,'reference to outside must match section coordinates')
  await page.waitForFunction(()=>window.__aierViewport.heatInfo().sectionMarkCount===1)
  const world=page.locator('[data-section-mark] text')
  assert.equal(parseFloat(await world.textContent()),mm)
  await shot('profile')
  await id('section-expand').click()
  await shot('measurement')
  await eye('minimum').click()
  await page.waitForFunction(()=>!window.__aierViewport.heatInfo().sectionMarkCount)
  await eye('minimum').click()
  await label.waitFor()
  await id('section-undo').click()
  await page.waitForFunction(()=>!window.__aierViewport.heatInfo().sectionMarkCount)
  const marker=id('section-move')
  const before=await marker.boundingBox()
  const path=page.locator('path[data-layer=crown]')
  const d=await path.getAttribute('d')
  await page.mouse.move(before.x+before.width/2,before.y+before.height/2)
  await page.mouse.down()
  await page.mouse.move(before.x+before.width/2,before.y+before.height/2+5,{steps:3})
  await page.mouse.up()
  await page.waitForFunction(prev=>{const p=document.querySelector('path[data-layer=crown]');return p&&p.getAttribute('d')!==prev},d)
  await button('剖面图解').click()
  await page.waitForFunction(()=>!window.__aierViewport.heatInfo().sectionGuideVisible)
  console.log('PASS oblique section, snap, reference / outer',mm,'mm, linked 3D mark, undo and plane drag')
}

if(import.meta.url===pathToFileURL(process.argv[1]).href){
  const host=new URL(process.argv[2]||'http://127.0.0.1:4174/')
  assert(['127.0.0.1','localhost','[::1]'].includes(host.hostname))
  const {chromium}=createRequire(import.meta.url)('playwright-core')
  const browser=await chromium.launch({channel:process.env.AIBO_BROWSER||'msedge',headless:true,
    args:['--disable-background-networking','--enable-unsafe-swiftshader']})
  const page=await browser.newPage({viewport:{width:1440,height:900}})
  await page.route('**/*',r=>new URL(r.request().url()).origin===host.origin?r.continue():r.abort())
  const errors=[]
  const shot=async label=>{if(process.env.AIBO_UI_SHOTS)await page.screenshot({path:'artifacts/screenshots/section-'+label+'.png'})}
  page.on('pageerror',e=>errors.push(e.message))
  const button=name=>page.getByRole('button',{name,exact:true})
  page.setDefaultTimeout(25000)
  try{
    await page.goto(host.href)
    await page.getByLabel('目标牙位',{exact:true}).selectOption('26')
    await button('双颌示例').click()
    await button('下一步').click()
    await page.locator('.req-footer .primary-action').click()
    await page.getByTestId('design-btn').click()
    await page.waitForFunction(()=>window.__aierViewport?.printInfo().length===3,undefined,{timeout:240000})
    await button('冠编辑').click()
    await checkSection(page,shot)
    assert.deepEqual(errors,[])
  }catch(e){
    console.log('section test',errors,await page.evaluate(()=>window.__aierViewport?.heatInfo()))
    await shot('error')
    throw e
  }finally{await browser.close()}
}
