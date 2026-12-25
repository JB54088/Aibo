import { useEffect, useMemo, useRef, useState } from 'react'
import { defaults, type Arch, type Geometry, type Options, type Reply, type Report, type Request, type Scan } from './types'

type Source = { geometry: Geometry; info: Scan }
type Output = { geometry: Geometry; report: Report; settings: Options; die?: Geometry }

export type Job = { file: File; sample: boolean; initial: Options }
export type Builder = ReturnType<typeof useBuilder>

// File identity guards against late replies crossing cases. Changing a prescription
// invalidates the displayed result immediately and reuses the loaded arch.
export function useBuilder(arch: Arch, job?: Job) {
  const worker = useRef<Worker | null>(null)
  const sequence = useRef(0)
  const [loaded, setLoaded] = useState<File>()
  const [manual, setManual] = useState<{ job: Job; options: Options }>()
  const settings = useMemo(() => {
    if (!job) return defaults()
    if (!manual || manual.job.file !== job.file) return job.initial
    if (manual.job === job) return manual.options
    // Keep fine trimming and bed orientation when the user changes only the
    // structure or range. Do not copy a manually placed die to a new tooth.
    const { finish, ...bed } = manual.options
    const next = job.initial.finish
    const samePoint = next.target?.point.every((x,i) => x === finish.target?.point[i])
    return {
      ...bed, flush: job.initial.flush,
      finish: {
        ...next,
        ...samePoint && { center:finish.center, width:finish.width, depth:finish.depth,
          angle:finish.angle, clearance:finish.clearance, offset:finish.offset, taper:finish.taper },
        ...next.mode === 'hollow' && finish.mode === 'hollow' &&
          { drains:finish.drains, diameter:finish.diameter },
      },
    }
  }, [job, manual])
  function setSettings(options: Options) {
    if (job) setManual({ job, options })
  }
  const [source, setSource] = useState<Source>()
  const [output, setOutput] = useState<Output>()
  const [busy, setBusy] = useState('')
  const [failure, setFailure] = useState<{ settings?: Options; message: string }>()
  const active = useRef<Options | undefined>(undefined)
  const filename = useRef('')
  const file = job?.file
  const current = !!file && loaded === file
  const valid = current && output && output.settings === settings ? output : undefined
  const error = failure && (!failure.settings || failure.settings === settings) ? failure.message : ''
  const sample = job?.sample
  const [revision, retry] = useState(0)
  useEffect(() => {
    if (file) void open(file)
    else {
      setLoaded(undefined)
      setOutput(undefined)
      setSource(undefined)
      setFailure(undefined)
      setBusy('')
      setManual(undefined)
    }
    return () => {
      sequence.current++
      worker.current?.terminate()
      worker.current = null
    }
  }, [file, sample, revision])

  async function open(file: File) {
    const id = ++sequence.current
    worker.current?.terminate()
    worker.current = null
    active.current = undefined
    setSource(undefined)
    setOutput(undefined)
    setFailure(undefined)
    setLoaded(file)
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
      const req: Request = { action: 'open', bytes, sample: sample ? arch : undefined, kind: file.name.split('.').pop()!.toLowerCase(), id }
      w.postMessage(req, [bytes])
    } catch (e) {
      if (id === sequence.current) { setFailure({ message: String(e) }); setBusy('') }
    }
  }

  useEffect(() => {
    if (!current || !source || busy || valid || error) return
    const handle = window.setTimeout(() => {
      if (!worker.current) return
      active.current = settings
      setBusy(settings.finish.mode === 'honeycomb' ? '生成贯穿蜂窝并检查壁厚' :
        settings.finish.mode === 'hollow' ? '计算内腔、壁厚和排液孔' :
        settings.finish.mode === 'die' ? '分割代型并检查配合' : '缝合底座并检查网格')
      worker.current.postMessage({ action: 'build', settings, id: ++sequence.current } satisfies Request)
    }, 260)
    return () => clearTimeout(handle)
  }, [current, settings, busy, source, valid, error])

  function download(die = false) {
    if (busy || !valid || error || !worker.current) return
    filename.current = 'Aibo-' + arch + '-' + (die ? 'insert' : settings.finish.mode === 'die' ? 'socket' : settings.finish.mode) + '.stl'
    setBusy('导出毫米 STL')
    worker.current.postMessage({ action: 'export', die, id: ++sequence.current } satisfies Request)
  }

  return {
    arch, name: file?.name, retry: () => retry(n => n+1), download, settings, valid, setSettings,
    source: current ? source : undefined, output: current ? output : undefined,
    error: current ? error : '', busy: current ? busy : '',
  }
}
