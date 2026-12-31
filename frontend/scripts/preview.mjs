// Both Windows launchers and npm preview use this local entry point.
import { createHash } from 'node:crypto'
import { spawn } from 'node:child_process'
import { existsSync, readFileSync, realpathSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { openWindowsPreview } from './open-windows-preview.mjs'
import { previewAssets } from './preview-assets.mjs'
import { ensurePreviewBuild } from '../../scripts/preview-build.mjs'

const root = realpathSync(fileURLToPath(new URL('../..',import.meta.url)))
process.chdir(root)
const { values } = parseArgs({options:{
  host:{type:'string',default:'127.0.0.1'}, port:{type:'string',default:'4174'},
  open:{type:'boolean'}, strictPort:{type:'boolean'},
}})
const host = values.host
const port = Number(values.port)
if (!Number.isInteger(port) || port < 1 || port > 65535) throw Error('Invalid preview port')
const local = ['127.0.0.1','localhost','::1'].includes(host)
const url = 'http://' + (host.includes(':') ? '['+host+']' : host) + ':' + port + '/'
const identity = createHash('sha256').update(root).digest('hex')
const entry = 'frontend/dist/index.html'

async function probe() {
  if (!local) return false
  let response
  try {
    response = await fetch(url,{method:'HEAD',redirect:'manual',signal:AbortSignal.timeout(1500)})
  } catch (e) {
    if (e.cause?.code === 'ECONNREFUSED') return false
    throw e
  }
  if (response.headers.get('x-aibo-preview') !== identity)
    throw Error('Port '+port+' is occupied by a different service. Select another port with --port.')
  return true
}

async function reuse() {
  const page = await fetch(url,{redirect:'manual',signal:AbortSignal.timeout(3000)})
  if (page.headers.get('x-aibo-preview') !== identity || !page.ok || await page.text() !== readFileSync(entry,'utf8'))
    throw Error('The active preview does not match this build. Restart the preview.')
  console.log('Reusing Aibo preview at '+url)
  if (values.open && process.platform === 'win32') {
    openWindowsPreview(url)
  } else if (values.open) {
    const cmd = process.platform === 'darwin' ? 'open' : 'xdg-open'
    const browser = spawn(cmd,[url],{stdio:'ignore'})
    browser.on('error',() => console.log('Open '+url+' in your browser.'))
    browser.unref()
  }
}

async function main() {
  if (!existsSync('frontend/node_modules/vite/package.json'))
    throw Error('Run npm run setup from the project root first.')
  const existing = await probe()
  ensurePreviewBuild(root)
  if (existing) return reuse()
  const { preview } = await import('vite')
  const windowsOpen = values.open && local && process.platform === 'win32' && !process.env.BROWSER
  try {
    const server = await preview({
      root:root+'/frontend',
      plugins:local ? [{
        name:'aibo:keep-open-cases',
        configurePreviewServer(server) {
          server.middlewares.use(previewAssets(root+'/frontend/dist',port))
        },
      }] : [],
      preview:{host,port,strictPort:true,open:!!values.open && !windowsOpen,headers:{'X-Aibo-Preview':identity}},
    })
    server.printUrls()
  } catch (e) {
    // Another launcher might have reached listen() after the first probe.
    if (await probe()) return reuse()
    throw e
  }
  // Keep the new server available for manual navigation even if there is
  // no default Windows browser. A browser error is not a port collision.
  if (windowsOpen) {
    try { openWindowsPreview(url) } catch (e) { console.error(e.message) }
  }
}

main().catch(e => { console.error(e.message); process.exitCode = 1 })
