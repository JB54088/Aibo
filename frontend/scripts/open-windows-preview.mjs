import { spawnSync } from 'node:child_process'
import { join } from 'node:path'

// Wait for Windows to dispatch the URL before the launcher's console closes.
// The browser itself runs independently. No URL is interpolated into shell code.
export function openWindowsPreview(url, run = spawnSync) {
  const parsed = new URL(url)
  if (parsed.protocol !== 'http:' || !['127.0.0.1','localhost','[::1]'].includes(parsed.hostname))
    throw Error('Expected a local preview URL')
  const command = join(process.env.SystemRoot || 'C:\\Windows','System32','WindowsPowerShell','v1.0','powershell.exe')
  const result = run(command, [
    '-NoLogo', '-NoProfile', '-NonInteractive', '-Command',
    'Start-Process -FilePath $env:AIBO_PREVIEW_URL -ErrorAction Stop',
  ], {
    env:{...process.env, AIBO_PREVIEW_URL:parsed.href},
    windowsHide:true, stdio:'ignore', timeout:10000,
  })
  if (result.error || result.status !== 0)
    throw Error('Windows could not open the default browser. Open '+parsed.href+' manually.')
}
