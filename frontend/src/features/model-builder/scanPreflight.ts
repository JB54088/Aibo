import { matchArches, names } from './casePlan.ts'

export type ScanCheck = { bounds?: number[] | null; issue: string | null; peripheralOpening?: boolean }
export type ScanResult = ScanCheck[] | string

// Use the same registration rule as case generation. Filenames and file
// chooser order do not indicate which jaw a scan belongs to.
export function scanWarnings(files: File[], result: ScanResult, tooth: number): string[] {
  if (typeof result === 'string') return [result]
  const bounds = result.map(scan => scan.bounds ?? [])
  const arches = (files.length > 1 || tooth) && bounds.every(b => b.length === 6 && b.every(Number.isFinite))
    ? matchArches(bounds, tooth < 30 ? 'upper' : 'lower') : []
  const warnings: string[] = []
  for (const [i, scan] of result.entries()) {
    const message = scan.issue || (scan.peripheralOpening && '牙龈外缘有开口，生成时将尝试分层裁剪，请复核裁剪线。')
    if (!message) continue
    const side = arches.find(a => a.index === i)
    const label = side ? names[side.arch] + ' · ' : ''
    warnings.push(label + files[i].name + '　' + message)
  }
  if (files.length === 2 && !arches.length && !warnings.length) {
    warnings.push('无法区分上下颌，可手动指定文件生成一体牙模。联合设计请先检查双颌配准。')
  }
  return warnings
}

// One short-lived worker per selection. Cancel both queued file reads and
// synchronous WASM work when the user replaces a selection or switches modes.
export function checkScans(files: File[], done: (result: ScanResult) => void) {
  if (files.length > 2) {
    done('已选多份扫描，请指定要打印的上颌或下颌文件。联合设计请重新选择一份口扫或一对已配准的口扫。')
    return
  }
  let worker: Worker | undefined
  let active = true
  const cancel = () => {
    active = false
    clearTimeout(timer)
    worker?.terminate()
  }
  const finish = (result: ScanResult) => {
    if (!active) return
    cancel()
    done(result)
  }
  const failed = () => finish('预检未完成，生成牙模时将再次检查网格。')
  const timer = setTimeout(failed, 30_000)
  try {
    worker = new Worker(new URL('./workers/scanPreflightWorker.ts', import.meta.url), { type: 'module' })
    worker.onmessage = ({ data }: MessageEvent<ScanCheck[] | null>) => {
      if (data?.length === files.length) finish(data)
      else failed()
    }
    worker.onerror = worker.onmessageerror = failed
    worker.postMessage(files)
  } catch {
    failed()
  }
  return cancel
}
