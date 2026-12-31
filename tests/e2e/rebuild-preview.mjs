import { createServer } from 'node:http'
import { once } from 'node:events'
import { mkdtempSync,readFileSync,readdirSync,writeFileSync,renameSync,mkdirSync,rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join,dirname,basename } from 'node:path'
import { fileURLToPath } from 'node:url'
import assert from 'node:assert/strict'
import { previewAssets } from '../../frontend/scripts/preview-assets.mjs'

// Isolate a production build from the actual workbench. Change its private
// hashed URLs after the page opens but before the deferred workers start.
export async function rebuildPreview() {
  const dist=fileURLToPath(new URL('../../frontend/dist/',import.meta.url))
  const root=mkdtempSync(join(tmpdir(),'aibo-preview-test-'))
  const live=join(root,'current')
  const assets=join(live,'assets')
  const html=readFileSync(join(dist,'index.html'),'utf8')
  const names=readdirSync(join(dist,'assets')).filter(n=>/^[\w.-]+\.(js|wasm|css)$/.test(n))
  const versions=new Map(names.map(n=>[n,'new-'+n]))
  function rewrite(s){
    for(const [n,next] of versions)s=s.replaceAll(n,next)
    return s
  }
  function publish(next){
    mkdirSync(assets,{recursive:true})
    for(const n of names){
      const bytes=readFileSync(join(dist,'assets',n))
      writeFileSync(join(assets,next?versions.get(n):n),next&&n.endsWith('.js')?rewrite(bytes.toString()):bytes)
    }
    writeFileSync(join(live,'index.html'),next?rewrite(html):html)
  }
  const restored=[]
  let middleware
  const server=createServer((req,res)=>{
    const path=req.url.split('?')[0]
    let fromMemory=true
    res.on('finish',()=>{if(fromMemory)restored.push(path)})
    middleware(req,res,()=>{
      fromMemory=false
      const name=path.slice('/assets/'.length)
      if(path==='/'){
        res.writeHead(200,{'Content-Type':'text/html','X-Aibo-Preview':'test'})
        res.end(readFileSync(join(live,'index.html')))
      }else if(path.startsWith('/assets/')&&(names.includes(name)||[...versions.values()].includes(name))){
        try{
          const bytes=readFileSync(join(assets,name))
          res.writeHead(200,{'Content-Type':{js:'text/javascript',css:'text/css',wasm:'application/wasm'}[name.split('.').pop()]})
          res.end(bytes)
        }catch{res.writeHead(404).end()}
      }else res.writeHead(404).end()
    })
  })
  publish(false)
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  const port=server.address().port
  middleware=previewAssets(live,port)
  return {
    origin:'http://127.0.0.1:'+port,
    async replace(page){
      renameSync(live,join(root,'old'))
      publish(true)
      await page.evaluate(()=>window.dispatchEvent(new Event('focus')))
      await page.getByRole('link',{name:'打开新版'}).waitFor({timeout:10000})
    },
    verify(){
      for(const chunk of ['builderWorker-','finish-','manifold-'])
        assert(restored.some(s=>s.startsWith('/assets/'+chunk)),chunk+' was not requested from the original build')
      console.log('PASS late resources retained across a rebuild',restored.length)
    },
    async close(){
      await new Promise(resolve=>server.close(resolve))
      assert(dirname(root)===tmpdir() && basename(root).startsWith('aibo-preview-test-'))
      rmSync(root,{recursive:true,force:true})
    },
  }
}
