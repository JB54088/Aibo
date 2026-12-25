import { useMemo, type ReactNode } from 'react'
import type { PrintLayer } from '../components/Viewport'
import type { Plan } from '../lib/prescription'
import type { Arch, Report } from './types'
import type { PreparationDelta } from './preparationSync'
import { fitSummary, type FitState, type Surface } from './crownFit'
import { useCrownFit } from './useCrownFit'
import { pathText } from './SeatingInspection'
import { dieKey, matchArches, names, printKey, printOptions } from './casePlan'
import { useBuilder, type Job } from './useBuilder'
import './caseModels.css'

export function useCaseModels(files: File[], sources: { bounds: number[] }[], tooth: number,
  plan: Plan, sample: boolean, target: number[] | undefined, margin: Float32Array | null,
  prep: PreparationDelta | string | undefined, crown: Surface | null, inspectFit: boolean, axis: number[] | null) {
  const arch: Arch = tooth < 30 ? 'upper' : 'lower'
  const { range, base, die, model, wall, groove, width, gingival, top } = plan
  const [x,y,z] = target ?? []
  const { inputs, jobs, issue } = useMemo(() => {
    const jobs: Partial<Record<Arch, Job>> = {}
    const bounds = sources.map(s => s.bounds)
    const inputs = matchArches(bounds, arch)
    if (!target || !files.length || files.length !== sources.length) return { inputs: [], jobs }
    if (!inputs.length) return { inputs, jobs, issue: '无法区分上下颌，请使用一份同颌扫描或两份已配准的上下颌扫描。' }
    const source = inputs.find(a => a.arch === arch)!.index
    if (typeof prep === 'string' || (prep && prep.source !== source)) {
      return { inputs:[], jobs, issue:typeof prep === 'string' ? prep : '修整网格不属于预备颌，请复核目标牙位与上下颌配准。' }
    }
    const b = bounds[source]
    const mid = [0,1,2].map(i => (b[i]+b[3+i])/2)
    for (const { arch: side, index } of inputs) {
      jobs[side] = { file: files[index], sample, tooth, preparation:side === arch ? prep : undefined,
        initial: printOptions({ range, base, die, model, wall, groove, width, gingival, top },
          side === arch, [x,y,z], mid, margin) }
    }
    return { inputs, jobs }
  }, [files, sources, arch, tooth, sample, range, base, die, model, wall, x, y, z,
    margin, groove, width, gingival, top, prep])
  const upper = useBuilder('upper', files, jobs.upper)
  const lower = useBuilder('lower', files, jobs.lower)
  const byArch = { upper, lower }
  const fit = useCrownFit(crown,byArch[arch].valid,inspectFit,axis)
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
    当前牙冠装配: side === arch ? fitSummary(fit) : undefined,
  }))
  return { parts, layers, ticket, issue, arch, plan, sample, fit }
}
export type CaseModels = ReturnType<typeof useCaseModels>

export const volumeText = (n: number) => n === 0 ? '0' : n < 0.001 ? '< 0.001' : n.toFixed(3)

function FitSummary({fit}: {fit?: FitState}) {
  if (!fit) return null
  const {report,error} = fit
  return <small data-testid="fit-summary" role="status">
    {error || !report ? error || '核查牙冠就位路径和终点重叠…' : <>
      当前牙冠重叠 · 牙模 {volumeText(report.jaw.volume)}
      {report.die && <> / 代型 {volumeText(report.die.volume)}</>} mm³
      {report.jaw.path && <span data-testid="path-jaw"><br/>牙模 · {pathText(report.jaw.path)}</span>}
      {report.die?.path && <span data-testid="path-die"><br/>代型 · {pathText(report.die.path)}</span>}
      {report.pathError && <strong className="die-warning">未完成就位路径核查。{report.pathError}</strong>}
      {!report.motion && !report.pathError && <span> · 无确认就位轴，仅核查终点</span>}
      {(report.jaw.volume > 0 || !!report.die?.volume) &&
        <strong className="die-warning">有重叠，请在「调整」中复核红色区域。</strong>}
    </>}
  </small>
}

function DieSummary({ report }: { report?: Report }) {
  if (!report?.dieFaces) return null
  return <small data-testid="die-summary">
    {report.dieMethod === 'margin'
      ? '按边缘线分割 · ' + (report.grooveVolume != null && report.grooveVolume > 0
        ? '开沟去除 ' + report.grooveVolume.toFixed(2) + ' mm³' : '未开沟')
      : '无确认边缘线 · 矩形分区，未开沟，请复核'}
    {report.contour && <> · 自适应轮廓</>}
    {report.grooveWidths && <> · 可变沟宽 {report.grooveWidths.min.toFixed(2)}–{report.grooveWidths.max.toFixed(2)} mm</>}
    {report.dieTravel != null && <> · 拔出检查通过</>}
    {!!report.grooveAudit?.roof && <strong className="die-warning">沟顶有遮挡，最高 {report.grooveAudit.maxRoof.toFixed(2)} mm，请复核。</strong>}
    {report.grooveAudit?.cutSamples === 0 && <strong className="die-warning">抽查未覆盖去料区域，请复核沟槽。</strong>}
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
      {!!job.valid?.report.preparationVertices &&
        <small data-testid="preparation-sync">已同步预备体修整 · {job.valid.report.preparationVertices} 个顶点</small>}
      <DieSummary report={job.valid?.report} />
      {arch === models.arch && <FitSummary fit={models.fit} />}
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
      {arch === models.arch && <FitSummary fit={models.fit} />}
      <p>{job.error || job.busy || job.valid?.report.dieError ||
        (job.valid && job.valid.report.size.map(n => n.toFixed(2)).join(' × ')+' mm')}</p>
    </div>)}
  </div>
}
