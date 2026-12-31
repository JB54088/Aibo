import type { CaseModels } from '../hooks/useCaseModels'
import type { Arch, Report } from '../types'
import type { FitState } from '../geometry/crownFit'
import { names } from '../casePlan'
import { pathText, printStructure, teethSummary, volumeText } from '../format'
import '../styles/caseModels.css'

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
    {!!report.grooveChips && <span><br/>开沟时已分离 {report.grooveChips} 块外侧游离料，已复核主体连通性。</span>}
    {report.dieTravel != null && <> · 拔出检查通过</>}
    {report.relief && <span><br/>按就位道修整代型外肩，保留 {report.relief.protectedVertices} 个预备体核心点。
      保护轮廓外高差 {report.dieRiskRise?.toFixed(2)} mm，请复核。</span>}
    {!!report.grooveAudit?.roof && <strong className="die-warning">沟顶有遮挡，最高 {report.grooveAudit.maxRoof.toFixed(2)} mm，请复核。</strong>}
    {report.grooveAudit?.cutSamples === 0 && <strong className="die-warning">抽查未覆盖去料区域，请复核沟槽。</strong>}
    {report.excludedOverhangs && <strong className="die-warning">
      额外代型已排除 {report.excludedOverhangs} 个独立悬突，原牙模未切除，请复核邻牙。</strong>}
    {report.dieWarning && <strong className="die-warning">{report.excludedOverhangs && '分割前'}{report.dieWarning}</strong>}
  </small>
}

function TeethSummary({ report, warning }: { report?: Report; warning?: string }) {
  const summary = teethSummary(report)
  if (warning || report?.teethWarning) return <small className="die-warning" role="status">{warning || report?.teethWarning}</small>
  return summary ? <small data-testid="teeth-summary">{summary}</small> : null
}

export function ModelLayers({ models, adjust, edit, fit, overview, locked }: {
  models: CaseModels
  adjust: (side: Arch) => void; edit: () => void; fit: () => void; overview: boolean; locked: boolean
}) {
  const { plan, parts, layers, issue } = models
  if (issue) return <p className="warn-box">{issue}</p>
  if (!parts.length) return null
  return <section className="case-models" aria-label="配套牙模">
    <div className="model-title"><strong>3D 模型</strong><button disabled={locked} onClick={edit}>修改需求</button></div>
    <p>{plan.range} · {plan.model}{plan.model !== '实心' && ' '+plan.wall+' mm'}<br/>{plan.base} · {plan.die}</p>
    {parts.map(({ arch, job }) => <div key={arch} data-testid={'print-'+arch}>
      <div className="model-title" role="status">
        <span>{names[arch]} · {job.error ? '检查未通过' : job.valid?.report.baseNotice ? '备用实心牙模已封闭' :
          job.valid?.report.dieError ? '一体牙模已封闭' : job.valid ? '已封闭' : job.busy || '待计算'}</span>
        {job.source && <button onClick={() => adjust(arch)} disabled={locked}>调整</button>}
        {job.error && <button disabled={locked} onClick={job.retry}>重试</button>}
        {job.valid?.report.dieError && <button disabled={locked || !!job.busy}
          onClick={() => job.setSettings({ ...job.settings })}>重试代型</button>}
      </div>
      {job.error && <p className="warn-box">{job.error}</p>}
      {job.valid && <small data-testid={'structure-'+arch}>{printStructure(job.valid.report)}</small>}
      <TeethSummary report={job.valid?.report} warning={job.source?.info.teethWarning}/>
      {job.valid?.report.baseNotice && <>
        <p role="status" className="die-warning">{job.valid.report.baseNotice}</p>
        <button className="fit-models" disabled={locked || !!job.busy}
          onClick={() => job.setSettings({ ...job.settings })}>重试原方案</button>
        <button className="fit-models" disabled={locked || !!job.busy} onClick={() => job.download()}>
          单独导出{names[arch]}备用实心牙模 STL</button>
      </>}
      {job.valid?.report.dieError && <>
        <p className="die-warning" role="status" data-testid={'arch-only-'+arch}>
          {job.valid.report.dieError} 可在「调整」中复核代型参数。</p>
        {job.settings.finish.groove && !job.settings.finish.variableGroove && /开沟|沟槽/.test(job.valid.report.dieError) &&
          <button type="button" className="fit-models" disabled={locked || !!job.busy}
            data-testid={'retry-variable-'+arch}
            onClick={()=>job.setSettings({...job.settings,finish:{...job.settings.finish,variableGroove:true}})}>
            以 {job.settings.finish.groove.width.toFixed(2)} mm 为上限，按局部可变沟宽重算
          </button>}
        <button className="fit-models" disabled={locked || !!job.busy} onClick={() => job.download()}>
          单独导出{names[arch]}牙模 STL</button>
      </>}
      {!!job.valid?.report.preparationVertices &&
        <small data-testid="preparation-sync">已同步预备体修整 · {job.valid.report.preparationVertices} 个顶点</small>}
      <DieSummary report={job.valid?.report} />
      {arch === models.arch && <FitSummary fit={models.fit} />}
      {!!job.source?.info.repaired && <p>已修复 {job.source.info.repaired} 个自交顶点，请复核。</p>}
      {!job.valid?.report.labeledTeeth && job.valid?.report.bandDepth && job.valid.report.retained != null &&
        <p>已分层裁剪，保留约 {(100*job.valid.report.retained).toFixed(1)}% 扫描面积，请复核牙龈边界。</p>}
    </div>)}
    <button className="fit-models" disabled={!layers.length || locked} onClick={fit}>
      {overview ? '装配正视图' : '查看牙冠与牙模'}
    </button>
    {models.sample && <small>示例按 0.18 mm 采样包络，预备体局部细化至 0.0225 mm，局部倒凹仅作示意。</small>}
  </section>
}

export function ModelDownloads({ models }: { models: CaseModels }) {
  if (!models.parts.length) return null
  return <div className="case-models" aria-label="打印文件">
    <h3>配套牙模 · {models.plan.model}</h3>
    <p>{models.plan.printer} · 毫米 STL，未做设备补偿。各颌已平放至打印平面。</p>
    {models.parts.map(({ arch, job }) => <div key={arch}>
      {job.valid?.report.dieError && <p className="die-warning" role="status">
        {names[arch]}仅提供一体牙模。{job.valid.report.dieError}</p>}
      {job.valid?.report.baseNotice && <p className="die-warning" role="status">{job.valid.report.baseNotice}</p>}
      {job.valid && <small>{printStructure(job.valid.report)}</small>}
      <TeethSummary report={job.valid?.report} warning={job.source?.info.teethWarning}/>
      <button className="btn" data-testid={'stl-'+arch} disabled={!job.valid || !!job.busy || !!job.error}
        onClick={() => job.download()}>{job.valid?.report.dieError && '单独'}导出{names[arch]}{job.valid?.report.baseNotice && '备用实心'}牙模 STL</button>
      {job.valid?.die && <button className="btn" data-testid="stl-die" disabled={!!job.busy || !!job.error}
        onClick={() => job.download(true)}>导出{models.plan.die} STL</button>}
      <DieSummary report={job.valid?.report} />
      {arch === models.arch && <FitSummary fit={models.fit} />}
      <p>{job.error || job.busy ||
        (job.valid && job.valid.report.size.map(n => n.toFixed(2)).join(' × ')+' mm')}</p>
    </div>)}
  </div>
}
