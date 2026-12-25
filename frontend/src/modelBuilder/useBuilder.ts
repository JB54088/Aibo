import { useEffect, useRef, useState } from 'react'
import { defaults, type Arch, type Geometry, type Options, type Reply, type Report, type Request, type Scan } from './types'

type Source = { geometry: Geometry; info: Scan }
type Output = { geometry: Geometry; report: Report; settings: Options; die?: Geometry }

// Each arch owns a separate worker and result. Keep at most one expensive
// request in flight. Intermediate slider positions are superseded locally.
export function useBuilder(arch: Arch) {
  const worker = useRef<Worker | null>(null)
  const sequence = useRef(0)
  const [name, setName] = useState('')
  const [settings, setSettings] = useState(defaults)
  const [source, setSource] = useState<Source>()
  const [output, setOutput] = useState<Output>()
  const [busy, setBusy] = useState('')
  const [failure, setFailure] = useState<{ settings?: Options; message: string }>()
  const active = useRef<Options | undefined>(undefined)
  const filename = useRef('')
  const valid = output && output.settings === settings ? output : undefined
  const error = failure && (!failure.settings || failure.settings === settings) ? failure.message : ''
  useEffect(() => () => { sequence.current++; worker.current?.terminate() }, [])

  async function open(file: File) {
    const id = ++sequence.current
    worker.current?.terminate()
    worker.current = null
    active.current = undefined
    setSource(undefined)
    setOutput(undefined)
    setFailure(undefined)
    setName(file.name)
    setSettings(defaults())
    setBusy('清理口扫并拟合咬合平面')
    try {
      if (!/\.(stl|ply|obj)$/i.test(file.name)) throw Error('请选择 STL、PLY 或 OBJ 口扫文件')
      const bytes = await file.arrayBuffer()
      if (sequence.current !== id) return
      const w = new Worker(new URL('./builderWorker.ts', import.meta.url), { type: 'module' })
      worker.current = w
      w.onerror = () => {
        if (worker.current !== w) return
        setBusy('')
        setFailure({ message: '几何内核运行中断，请重新导入单颌文件' })
        worker.current = null
        w.terminate()
      }
      w.onmessage = ({ data }: MessageEvent<Reply>) => {
        if (w !== worker.current || data.id !== sequence.current) return
        setBusy('')
        switch (data.action) {
          case 'error': setFailure({ settings: active.current, message: data.error }); break
          case 'open': setSource(data); break
          case 'build': setOutput({ ...data, settings: active.current! }); break
          case 'export': {
            const url = URL.createObjectURL(new Blob([data.bytes], { type: 'model/stl' }))
            const link = document.createElement('a')
            link.href = url
            link.download = filename.current
            link.click()
            setTimeout(() => URL.revokeObjectURL(url), 30000)
          }
        }
      }
      const req: Request = { action: 'open', bytes, kind: file.name.split('.').pop()!.toLowerCase(), id }
      w.postMessage(req, [bytes])
    } catch (e) {
      if (id === sequence.current) { setFailure({ message: String(e) }); setBusy('') }
    }
  }

  useEffect(() => {
    if (!source || busy || valid || error) return
    const handle = window.setTimeout(() => {
      if (!worker.current) return
      active.current = settings
      setBusy(settings.finish.mode === 'hollow' ? '计算内腔、壁厚和排液孔' :
        settings.finish.mode === 'die' ? '分割代型并检查配合' : '缝合底座并检查网格')
      worker.current.postMessage({ action: 'build', settings, id: ++sequence.current } satisfies Request)
    }, 260)
    return () => clearTimeout(handle)
  }, [settings, busy, source, valid, error])

  function download(die = false) {
    if (busy || !valid || error || !worker.current) return
    filename.current = 'Aibo-' + arch + '-' + (die ? 'insert' : settings.finish.mode === 'die' ? 'socket' : settings.finish.mode) + '.stl'
    setBusy('导出毫米 STL')
    worker.current.postMessage({ action: 'export', die, id: ++sequence.current } satisfies Request)
  }

  return { name, open, download, source, output, settings, valid, error, busy, setSettings }
}
