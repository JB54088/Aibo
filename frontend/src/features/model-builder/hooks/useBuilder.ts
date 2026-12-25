import { useEffect, useMemo, useRef, useState } from 'react'
import { reconcileJob, type Job } from '../archJob'
import { sampleCell } from '../geometry/sample'
import { defaults, type Arch, type Geometry, type Options, type Reply, type Report, type Request, type Scan } from '../types'

type Source = { geometry: Geometry; info: Scan }
type Output = { geometry: Geometry; report: Report; settings: Options; die?: Geometry }

export type Builder = ReturnType<typeof useBuilder>

// File identity guards against late replies crossing cases. Changing a prescription
// invalidates the displayed result immediately and reuses the loaded arch.
export function useBuilder(arch: Arch, files: File[], request?: Job) {
  const worker = useRef<Worker | null>(null)
  const sequence = useRef(0)
  // Only the most recent request sent to this worker can be reused. A
  // pending slider update or an explicit manual rebuild still gets new settings.
  const [loaded, setLoaded] = useState<Job>()
  const job = useMemo(() => reconcileJob(loaded, request), [loaded, request])
  const [manual, setManual] = useState<{ job: Job; options: Options }>()
  // Temporarily losing the crown while brushing a preparation invalidates
  // meshes, but the same tooth should keep its explicitly selected settings.
  useEffect(() => {
    if (manual && !files.includes(manual.job.file)) setManual(undefined)
  }, [files, manual])
  const settings = useMemo(() => {
    if (!job) return defaults()
    if (!manual || manual.job.file !== job.file) return job.initial
    if (manual.job === job) return manual.options
    // Keep fine trimming and bed orientation when the user changes only the
    // structure or range. Do not copy a manually placed die to a new tooth.
    const { finish, ...bed } = manual.options
    const next = job.initial.finish
    const sameTooth = manual.job.tooth === job.tooth
    const samePoint = sameTooth && next.target?.point.every((x,i) => x === finish.target?.point[i])
    return {
      ...bed, flush: job.initial.flush,
      finish: {
        ...next,
        ...sameTooth && { clearance:finish.clearance, offset:finish.offset, taper:finish.taper,
          adaptive:finish.adaptive, variableGroove:finish.variableGroove },
        ...samePoint && { center:finish.center, width:finish.width, depth:finish.depth, angle:finish.angle },
        ...manual.job.preparation === job.preparation && next.mode === 'hollow' && finish.mode === 'hollow' &&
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
  const latest = useRef(settings)
  latest.current = settings
  const filename = useRef('')
  const file = job?.file
  const preparation = job?.preparation
  const focus = (item?: Job) => item?.sample && (item.tooth < 30 ? 'upper' : 'lower') === arch
    ? item.initial.finish.target?.point : undefined
  const sampleFocus = focus(job)
  const focusKey = (point?: number[]) => point && sampleCell(point[0])+','+sampleCell(point[1])
  const cell = focusKey(sampleFocus)
  const current = !!file && loaded?.file === file && loaded.preparation === preparation &&
    loaded.sample === job?.sample && focusKey(focus(loaded)) === cell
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
    }
    return () => {
      sequence.current++
      worker.current?.terminate()
      worker.current = null
    }
  }, [file, sample, cell, revision, preparation])

  async function open(file: File) {
    const id = ++sequence.current
    worker.current?.terminate()
    worker.current = null
    active.current = undefined
    setSource(undefined)
    setOutput(undefined)
    setFailure(undefined)
    setLoaded(job)
    setBusy(preparation ? '同步预备体修整并核对口扫' : '清理口扫并拟合咬合平面')
    try {
      if (!/\.(stl|ply|obj)$/i.test(file.name)) throw Error('请选择 STL、PLY 或 OBJ 口扫文件')
      const bytes = await file.arrayBuffer()
      if (sequence.current !== id) return
      const w = new Worker(new URL('../workers/builderWorker.ts', import.meta.url), { type: 'module' })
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
            if (active.current !== latest.current) return
            const url = URL.createObjectURL(new Blob([data.bytes], { type: 'model/stl' }))
            const link = document.createElement('a')
            link.href = url
            link.download = filename.current
            link.click()
            setTimeout(() => URL.revokeObjectURL(url), 30000)
          }
        }
      }
      const req: Request = { action: 'open', bytes, preparation, sample: sample ? arch : undefined, sampleFocus,
        kind: file.name.split('.').pop()!.toLowerCase(), id }
      w.postMessage(req, [bytes])
    } catch (e) {
      if (id === sequence.current) { setFailure({ message: String(e) }); setBusy('') }
    }
  }

  useEffect(() => {
    if (!job || !current || !source || busy || valid || error) return
    const handle = window.setTimeout(() => {
      if (!worker.current) return
      active.current = settings
      setLoaded(job)
      setBusy(settings.finish.mode === 'honeycomb' ? '生成贯穿蜂窝并检查壁厚' :
        settings.finish.mode === 'hollow' ? '计算内腔、壁厚和排液孔' :
        settings.finish.mode === 'die' ? '分割代型并检查配合' : '缝合底座并检查网格')
      worker.current.postMessage({ action: 'build', settings, id: ++sequence.current } satisfies Request)
    }, 260)
    return () => clearTimeout(handle)
  }, [job, current, settings, busy, source, valid, error])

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
