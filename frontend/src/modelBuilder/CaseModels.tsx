import { useMemo, type ReactNode } from 'react'
import type { PrintLayer } from '../components/Viewport'
import type { Plan } from '../lib/prescription'
import type { Arch, Report } from './types'
import { dieKey, matchArches, names, printKey, printOptions } from './casePlan'
import { useBuilder, type Job } from './useBuilder'
import './caseModels.css'

export function useCaseModels(files: File[], sources: { bounds: number[] }[], tooth: number,
  plan: Plan, sample: boolean, target: number[] | undefined, margin: Float32Array | null) {
  const arch: Arch = tooth < 30 ? 'upper' : 'lower'
  const { range, base, die, model, wall, groove, width, gingival, top } = plan
  const [x,y,z] = target ?? []
  const { inputs, jobs, issue } = useMemo(() => {
    const jobs: Partial<Record<Arch, Job>> = {}
    const bounds = sources.map(s => s.bounds)
    const inputs = matchArches(bounds, arch)
    if (!target || !files.length || files.length !== sources.length) return { inputs: [], jobs }
    if (!inputs.length) return { inputs, jobs, issue: '无法区分上下颌，请使用一份同颌扫描或两份已配准的上下颌扫描。' }
    const b = bounds[inputs.find(a => a.arch === arch)!.index]
    const mid = [0,1,2].map(i => (b[i]+b[3+i])/2)
    for (const { arch: side, index } of inputs) {
      jobs[side] = { file: files[index], sample,
        initial: printOptions({ range, base, die, model, wall, groove, width, gingival, top },
          side === arch, [x,y,z], mid, margin) }
    }
    return { inputs, jobs }
  }, [files, sources, arch, sample, range, base, die, model, wall, x, y, z,
    margin, groove, width, gingival, top])
  const upper = useBuilder('upper', jobs.upper)
  const lower = useBuilder('lower', jobs.lower)
  const byArch = { upper, lower }
  const parts = inputs.map(i => ({ ...i, job: byArch[i.arch] }))
  const layers = useMemo(() => {
    const list: PrintLayer[] = []
    for (const { arch: side, job: { valid } } of parts) {
      if (!valid) continue
      const { geometry, die, report: { toScan } } = valid
      list.push({ key: printKey(side), geometry, toScan })
      if (die) list.push({ key: dieKey(side), geometry: die, toScan })
    }
    return list
  }, [inputs, upper.valid, lower.valid])
  const ticket = parts.map(({arch: side,job}) => ({
    牙颌: names[side], 状态: job.error || job.valid?.report.dieError || (job.valid ? '牙模已生成' : '计算中'),
    几何核查: job.valid?.report, 构建参数: job.valid?.settings,
  }))
  return { parts, layers, ticket, issue, arch, plan, sample }
}
export type CaseModels = ReturnType<typeof useCaseModels>

function DieSummary({ report }: { report?: Report }) {
  if (!report?.dieFaces) return null
  return <small data-testid="die-summary">
    {report.dieMethod === 'margin'
      ? '按边缘线分割 · ' + (report.grooveVolume != null && report.grooveVolume > 0
        ? '开沟去除 ' + report.grooveVolume.toFixed(2) + ' mm³' : '未开沟')
      : '无确认边缘线 · 矩形分区，未开沟，请复核'}
    {report.dieTravel != null && <> · 拔出检查通过</>}
    {report.dieWarning && <strong className="die-warning">{report.dieWarning}</strong>}
  </small>
}

export function ModelLayers({ models, row, adjust, edit, fit, overview, locked }: {
  models: CaseModels; row: (key:string,label:string,icon:'arch'|'cube',initial?:number) => ReactNode
  adjust: (side: Arch) => void; edit: () => void; fit: () => void; overview: boolean; locked: boolean
}) {
  const { plan, parts, layers, issue } = models
  if (issue) return <p className="warn-box">{issue}</p>
  if (!parts.length) return null
  return <section className="case-models" aria-label="配套牙模">
    <div className="model-title"><strong>3D 模型</strong><button disabled={locked} onClick={edit}>修改需求</button></div>
    <p>{plan.range} · {plan.model}{plan.model !== '实心' && ' '+plan.wall+' mm'}<br/>{plan.base} · {plan.die}</p>
    {parts.map(({ arch, job }) => <div key={arch} data-testid={'print-'+arch}>
      {overview && job.valid && row(printKey(arch), names[arch]+'牙模','arch')}
      {overview && job.valid?.die && row(dieKey(arch), plan.die,'cube',plan.die === '额外代型' ? 0 : 100)}
      <div className="model-title" role="status">
        <span>{names[arch]} · {job.error ? '检查未通过' : job.valid ?
          (job.valid.report.cells ? job.valid.report.cells+' 个蜂窝孔' : '已封闭') : job.busy || '待计算'}</span>
        {job.source && <button onClick={() => adjust(arch)} disabled={locked}>调整</button>}
        {job.error && <button onClick={job.retry}>重试</button>}
      </div>
      {(job.error || job.valid?.report.dieError) && <p className="warn-box">{job.error || job.valid?.report.dieError}</p>}
      <DieSummary report={job.valid?.report} />
      {!!job.source?.info.repaired && <p>已修复 {job.source.info.repaired} 个自交顶点，请复核。</p>}
    </div>)}
    <button className="fit-models" disabled={!layers.length || locked} onClick={fit}>
      {overview ? '装配正视图' : '查看牙冠与牙模'}
    </button>
    {models.sample && <small>示例按 0.18 mm 采样咬合面包络，局部倒凹仅作示意。</small>}
  </section>
}

export function ModelDownloads({ models }: { models: CaseModels }) {
  if (!models.parts.length) return null
  return <div className="case-models" aria-label="打印文件">
    <h3>配套牙模 · {models.plan.model}</h3>
    <p>{models.plan.printer} · 毫米 STL，未做设备补偿。各颌已平放至打印平面。</p>
    {models.parts.map(({ arch, job }) => <div key={arch}>
      <button className="btn" data-testid={'stl-'+arch} disabled={!job.valid || !!job.busy || !!job.error}
        onClick={() => job.download()}>导出{names[arch]}牙模 STL</button>
      {job.valid?.die && <button className="btn" data-testid="stl-die" disabled={!!job.busy || !!job.error}
        onClick={() => job.download(true)}>导出{models.plan.die} STL</button>}
      <DieSummary report={job.valid?.report} />
      <p>{job.error || job.busy || job.valid?.report.dieError ||
        (job.valid && job.valid.report.size.map(n => n.toFixed(2)).join(' × ')+' mm')}</p>
    </div>)}
  </div>
}
