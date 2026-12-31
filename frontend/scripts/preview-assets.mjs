import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

// Local preview only. The crown worker starts at page load, but the print
// workers and their WASM/boolean chunks are requested much later. Vite clears
// dist on rebuild. Keep the exact URLs for the two most recently opened
// bundles in memory so a running case never mixes builds or loses a worker.
const types = {js:'text/javascript',css:'text/css',wasm:'application/wasm'}
export function previewAssets(directory, port) {
  const allowed = new Set(['127.0.0.1','localhost','[::1]'].map(h=>h+':'+port))
  const generations = []
  const assets = join(directory,'assets')
  function remember() {
    try {
      const html = readFileSync(join(directory,'index.html'),'utf8')
      if (generations[0]?.html === html) return
      const files = new Map()
      for (const file of readdirSync(assets,{withFileTypes:true})) {
        if (!file.isFile() || !/^[\w.-]+-[\w-]{8,}\.(?:js|css|wasm)$/.test(file.name)) continue
        const url = '/assets/'+file.name
        files.set(url, generations[0]?.files.get(url) ?? readFileSync(join(assets,file.name)))
      }
      if (![...files.keys()].some(url=>url.endsWith('.js') && html.includes(url))) return
      generations.unshift({html,files})
      generations.length = Math.min(generations.length,2)
    } catch {
      // A rebuild can temporarily remove index.html. Keep the last complete set.
    }
  }
  return (req,res,next) => {
    if (!allowed.has(req.headers.host) || !['GET','HEAD'].includes(req.method)) return next()
    const path = req.url.split('?')[0]
    if (path === '/' || path === '/index.html') {
      remember()
      return next()
    }
    const bytes = generations[0]?.files.get(path) ?? generations[1]?.files.get(path)
    if (!bytes || existsSync(join(directory,path))) return next()
    res.writeHead(200,{
      'Content-Type':types[path.split('.').pop()], 'Content-Length':bytes.length,
      'X-Content-Type-Options':'nosniff', 'Cache-Control':'no-store',
    })
    res.end(req.method === 'HEAD' ? undefined : bytes)
  }
}
