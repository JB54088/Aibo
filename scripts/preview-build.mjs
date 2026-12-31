// The preview runs from either package. Resolve both build inputs from the repository root.
import { spawnSync } from 'node:child_process'
import { existsSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'

function newer(file, time) {
  const stat = statSync(file)
  if (stat.isFile()) return stat.mtimeMs > time
  return readdirSync(file,{withFileTypes:true}).some(item =>
    item.name !== 'target' && !item.isSymbolicLink() && newer(join(file,item.name),time))
}

export function requiredBuild(root) {
  const core = join(root,'frontend/generated/wasm/aier_core')
  const wasm = core+'_bg.wasm'
  if (![wasm,core+'.js',core+'.d.ts'].every(f => existsSync(f))) return 'build:all'
  const compiled = statSync(wasm).mtimeMs
  if (['backend/core/src','backend/core/Cargo.toml','backend/core/Cargo.lock','backend/vendor/dentcraft']
    .some(f => newer(join(root,f),compiled))) return 'build:all'

  const entry = join(root,'frontend/dist/index.html')
  if (!existsSync(entry) || !existsSync(join(root,'frontend/dist/assets'))) return 'build:frontend'
  const bundled = statSync(entry).mtimeMs
  if (['frontend/src','frontend/generated/wasm','frontend/public','frontend/index.html',
    'frontend/vite.config.ts','frontend/package.json','frontend/package-lock.json','frontend/tsconfig.json',
    'fixtures/crown-16.obj','fixtures/prepared-tooth.stl'].some(f => newer(join(root,f),bundled))) return 'build:frontend'
}

export function ensurePreviewBuild(root) {
  const script = requiredBuild(root)
  if (!script) return
  const run = spawnSync(process.execPath,[process.env.npm_execpath,'run',script],{
    cwd:root,stdio:'inherit',windowsHide:true,
  })
  if (run.error || run.status !== 0) throw Error('Unable to build Aibo. Check npm run '+script)
}
