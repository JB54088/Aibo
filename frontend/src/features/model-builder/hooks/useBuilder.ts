import { useEffect, useMemo, useRef, useState } from 'react'
import { reconcileJob, type Job } from '../archJob'
import { partFilename, resolveBuild, type BuildAttempt, type BuiltArch } from '../builderRecovery'
import { sampleCell } from '../geometry/sample'
import { defaults, type Arch, type Geometry, type Options, type Reply, type Request, type Scan } from '../types'

type Source = { geometry: Geometry; info: Scan }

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
      // The plate selector is hidden in a flush model. Don't let an earlier
      // flange choice silently disable the new arch profile in this mode.
      plate: job.initial.flush ? false : bed.plate,
      // Contour and orientation changes alone do not pin the old mode's default height.
      height: bed.height === manual.job.initial.height ? job.initial.height : bed.height,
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
  const [output, setOutput] = useState<BuiltArch>()
  const [busy, setBusy] = useState('')
  const [failure, setFailure] = useState<{ settings?: Options; message: string }>()
  const active = useRef<BuildAttempt | { requested: Options; download: string } | undefined>(undefined)
  const latest = useRef(settings)
  latest.current = settings
  const file = job?.file
  const texture = job?.texture
  const preparation = job?.preparation
  const teeth = job?.teeth
  const focus = (item?: Job) => item?.sample && (item.tooth < 30 ? 'upper' : 'lower') === arch
    ? item.initial.finish.target?.point : undefined
  const sampleFocus = focus(job)
  const focusKey = (point?: number[]) => point && sampleCell(point[0])+','+sampleCell(point[1])
  const cell = focusKey(sampleFocus)
  const current = !!file && loaded?.file === file && loaded.preparation === preparation && loaded.teeth === teeth &&
    loaded.sample === job?.sample && loaded.texture === texture && focusKey(focus(loaded)) === cell
  const error = failure && (!failure.settings || failure.settings === settings) ? failure.message : ''
  const valid = current && !error && output?.requested === settings &&
    (!active.current || 'download' in active.current) ? output : undefined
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
  }, [file, texture, sample, cell, revision, preparation, teeth])

  function build(w: Worker, attempt: BuildAttempt) {
    const options = attempt.recovery?.settings ?? attempt.requested
    active.current = attempt
    setFailure(undefined)
    setBusy(attempt.recovery ? '重新检查未切分的一体牙模' :
      options.finish.mode === 'honeycomb' ? '生成贯穿蜂窝并检查壁厚' :
      options.finish.mode === 'hollow' ? '计算内腔、壁厚和排液孔' :
      options.finish.mode === 'die' ? '分割代型并检查配合' : '缝合底座并检查网格')
    w.postMessage({ action: 'build', settings: options, id: ++sequence.current } satisfies Request)
  }

  async function open(file: File, restarted = false) {
    const id = ++sequence.current
    worker.current?.terminate()
    worker.current = null
    active.current = undefined
    setSource(undefined)
    setOutput(undefined)
    setFailure(undefined)
    setLoaded(job)
    setBusy(restarted ? '正在重新连接牙模计算模块' :
      preparation ? '同步预备体修整并核对口扫' : '清理口扫并拟合咬合平面')
    try {
      if (!/\.(stl|ply|obj)$/i.test(file.name)) throw Error('请选择 STL、PLY 或 OBJ 口扫文件')
      const bytes = await file.arrayBuffer()
      if (sequence.current !== id) return
      const w = new Worker(new URL('../workers/builderWorker.ts', import.meta.url), { type: 'module' })
      worker.current = w
      let opened = false
      w.onerror = w.onmessageerror = () => {
        if (worker.current !== w) return
        // Retry a lost worker startup once, from the original file. Never
        // replay a geometry rejection, a download, or a superseded request.
        if (!opened && !restarted && id === sequence.current) {
          void open(file, true)
          return
        }
        active.current = undefined
        setOutput(undefined)
        setBusy('')
        setFailure({ message: '牙模计算中断，请重试。若工作台刚更新，请保存修改并重新打开工作台。' })
        worker.current = null
        w.terminate()
      }
      w.onmessage = ({ data }: MessageEvent<Reply>) => {
        if (w !== worker.current || data.id !== sequence.current) return
        const request = active.current
        active.current = undefined
        setBusy('')
        if (request && request.requested !== latest.current) {
          // A slider or plan changed during a calculation. The worker's STL
          // no longer matches an older preview and must not be downloaded.
          if (!('download' in request)) setOutput(undefined)
          return
        }
        if (request && !('download' in request) && (data.action === 'build' || data.action === 'error')) {
          const result = resolveBuild(request, data)
          if ('retry' in result) build(w, result.retry)
          else if ('error' in result) {
            setOutput(undefined)
            setFailure({ settings: request.requested, message: result.error })
          }
          else setOutput(result.output)
          return
        }
        switch (data.action) {
          case 'error': setFailure({ settings: request?.requested, message: data.error }); break
          case 'open': opened = true; setSource(data); break
          case 'export': {
            if (!request || !('download' in request)) return
            const url = URL.createObjectURL(new Blob([data.bytes], { type: 'model/stl' }))
            const link = document.createElement('a')
            link.href = url
            link.download = request.download
            link.click()
            setTimeout(() => URL.revokeObjectURL(url), 30000)
          }
        }
      }
      const req: Request = { action: 'open', bytes, texture, preparation, teeth, sample: sample ? arch : undefined, sampleFocus,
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
      setLoaded(job)
      build(worker.current, { requested: settings })
    }, 260)
    return () => clearTimeout(handle)
  }, [job, current, settings, busy, source, valid, error])

  function download(die = false) {
    if (busy || active.current || !valid || error || !worker.current) return
    const filename = partFilename(arch, valid, die)
    if (!filename) return
    active.current = { requested: settings, download: filename }
    setBusy('导出毫米 STL')
    worker.current.postMessage({ action: 'export', die, id: ++sequence.current } satisfies Request)
  }

  return {
    arch, name: file?.name, retry: () => retry(n => n+1), download, settings, valid, setSettings,
    source: current ? source : undefined, output: current ? output : undefined,
    error: current ? error : '', busy: current ? busy : '',
  }
}
