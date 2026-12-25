// Exercise a real preview process on a temporary loopback port, without a browser.
import { createServer } from 'node:http'
import { once } from 'node:events'
import { spawn, execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { readdirSync, readFileSync } from 'node:fs'
import { setTimeout as sleep } from 'node:timers/promises'
import assert from 'node:assert/strict'
import { openWindowsPreview } from '../../frontend/scripts/open-windows-preview.mjs'

// Exercise the Windows handoff without opening a GUI on CI.
const local = 'http://127.0.0.1:4174/'
openWindowsPreview(local, (command,args,options) => {
  assert.match(command,/powershell\.exe$/i)
  assert.equal(options.env.AIBO_PREVIEW_URL,local)
  assert(!args.join(' ').includes(local))
  assert(options.timeout>0)
  return {status:0}
})
for (const result of [{status:1},{status:null,error:Error('timed out')}])
  assert.throws(()=>openWindowsPreview(local,()=>result),/127\.0\.0\.1:4174/)
assert.throws(()=>openWindowsPreview('https://example.com/',()=>assert.fail()),/local preview/)

const host = '127.0.0.1'
const other = createServer((_,response) => response.end('different service'))
other.listen(0,host)
await once(other,'listening')
const url = 'http://' + host + ':' + other.address().port + '/'
const args = ['frontend/scripts/preview.mjs','--host',host,'--port',String(other.address().port)]
const launch = () => promisify(execFile)(process.execPath,args,{timeout:15000})
try {
  await assert.rejects(launch(),e => /occupied by a different service/.test(e.stderr))
  assert.equal(await (await fetch(url)).text(),'different service')
} finally {
  other.close()
  await once(other,'close')
}

const server = spawn(process.execPath,args,{stdio:['ignore','pipe','pipe']})
let output = ''
for (const stream of [server.stdout,server.stderr]) stream.on('data', data => { output += data })
try {
  let page
  for (let i=0;i<600 && server.exitCode===null;i++) {
    await sleep(200)
    page = await fetch(url,{signal:AbortSignal.timeout(2000)}).catch(()=>undefined)
    if (page) break
  }
  assert(page?.ok,output)
  assert.equal(await page.text(),readFileSync('frontend/dist/index.html','utf8'))
  assert.match((await launch()).stdout,/Reusing Aibo preview/)
  const assets = readdirSync('frontend/dist/assets').filter(name=>/\.(js|css|wasm)$/.test(name))
  assert(assets.some(name=>/^aier_core_bg-.*\.wasm$/.test(name)))
  for (const name of assets) {
    const response = await fetch(url+'assets/'+name)
    assert.equal(response.status,200,name)
    if (name.endsWith('.wasm')) assert.match(response.headers.get('content-type'),/^application\/wasm/)
    assert(Buffer.from(await response.arrayBuffer()).equals(readFileSync('frontend/dist/assets/'+name)),name)
  }
  assert.equal(server.exitCode,null)
  console.log('PASS preview started, same directory reused, unrelated service left alone')
} finally {
  if (server.exitCode===null) {
    const exit = once(server,'exit')
    server.kill()
    await exit
  }
}
