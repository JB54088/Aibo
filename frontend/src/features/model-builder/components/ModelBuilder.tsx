import { useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { defaults, type Arch, type Options, type Finish, type XY } from '../types'
import { useBuilder, type Builder } from '../hooks/useBuilder'
import type { Plan } from '../../../lib/prescription'
import { scanTexture } from '../../../lib/scanSelection'
import type { Assignment } from '../scanAssignment'
import type { CaseModels } from '../hooks/useCaseModels'
import { printStructure, teethSummary, volumeText } from '../format'
import type { FitState } from '../geometry/crownFit'
import { names, printOptions } from '../casePlan'
import Preview from './Preview'
import ProfileMap from './ProfileMap'
import { SeatingInspection } from './SeatingInspection'
import { useApproach } from '../hooks/useApproach'
import '../styles/modelBuilder.css'

function Slider({ label, value, min, max, step = 0.1, unit = 'mm', change }: {
  label: string; value: number; min: number; max: number; step?: number; unit?: string; change: (n: number) => void
}) {
  return <label className="mb-control">
    <span>{label}</span>
    <input type="range" aria-label={label} min={min} max={max} step={step} value={value}
      onChange={event => change(event.target.valueAsNumber)} />
    <output>{value.toFixed(step === 1 ? 0 : step < 0.1 ? 2 : 1)} {unit}</output>
  </label>
}

function Jaw({ job, visible, fit, raw }: { job: Builder; visible: boolean; fit?: FitState; raw?: boolean }) {
  const { arch, source, settings: s, output, setSettings, valid, busy, error, download, name } = job
  const [active, select] = useState(0)
  const [boundary, showBoundary] = useState(false)
  const [dieBoundary, showDieBoundary] = useState(true)
  const [original, showOriginal] = useState(false)
  const [insert, showInsert] = useState(false)
  const [overlap, showOverlap] = useState(true)
  const [placing, setPlacing] = useState<number | 'die' | null>(null)
  const f = s.finish
  const byMargin = !!f.target?.margin
  const update = (patch: Partial<Options>) => {
    showOriginal(false)
    if (!patch.finish || patch.tilt || patch.flip != null) showInsert(false)
    setPlacing(null)
    if (patch.tilt || patch.flip != null) {
      patch.finish = { ...s.finish, center: null, drains: f.drains.map(() => null) }
    }
    setSettings({ ...s, ...patch })
  }
  const finish = (patch: Partial<Finish>) => update({ finish: { ...f, ...patch } })
  const place = (p: XY) => {
    if (placing === 'die') finish({ center: p })
    else finish({ drains: f.drains.map((v, i) => i === placing ? p : v) })
  }
  const choose = (target: number | 'die') => {
    showOriginal(false)
    showInsert(false)
    setPlacing(target === placing ? null : target)
  }
  const report = valid?.report
  const info = source?.info
  const teeth = teethSummary(report)
  const message = busy || error || (report ? '网格检查通过' : info ? '等待重新计算' : '等待导入')
  const result = original ? undefined : output
  const viewingDie = insert && !!result?.die
  const preview = (viewingDie && result.die) || result?.geometry || source?.geometry
  const contact = viewingDie ? fit?.report?.die : fit?.report?.jaw
  const audit = report?.grooveAudit
  const motion = visible && !original && placing == null ? fit?.report?.motion : undefined
  const approach = useApproach(motion ? contact?.path : undefined)
  const contour = report?.contour, widths = report?.grooveWidths
  const manual = !info?.closed && !s.automatic
  return <section className="mb-jaw" hidden={!visible}>
    <main>
      {visible && preview ? <>
        <Preview key={(name ?? '') + (viewingDie ? '-insert' : '')} geometry={preview}
          place={placing != null ? place : undefined}
          risk={!original && placing == null ? report?.dieRiskPoint : undefined}
          roof={viewingDie && !original ? audit?.roofPoint : undefined}
          motion={motion} path={approach.path} distance={approach.distance} seek={approach.seek}
          overlap={!original && placing == null && overlap && !approach.distance ? contact : undefined}
          scanFaces={viewingDie ? preview.indices.length / 3 : result?.report.scanFaces ?? preview.indices.length / 3}
          active={active} select={select} boundary={viewingDie ? byMargin && dieBoundary : boundary} />
        <div className="mb-controls">
          {(!viewingDie || byMargin) && <label><input type="checkbox" checked={viewingDie ? dieBoundary : boundary}
            onChange={e => (viewingDie ? showDieBoundary : showBoundary)(e.target.checked)} />{viewingDie ? '边缘线' : '裁剪线'}</label>}
          <label><input type="checkbox" checked={original} onChange={e => {
            showOriginal(e.target.checked); showInsert(false); setPlacing(null)
          }} />查看口扫</label>
          {valid?.die && <label><input type="checkbox" checked={insert} onChange={e => {
            showInsert(e.target.checked); showOriginal(false); setPlacing(null)
          }} />查看代型</label>}
        </div>
        <div className="mb-legend">
          <i />{!result ? '口扫表面' : viewingDie ? '独立代型' : result.settings.finish.mode === 'die' ? '带定位孔模型'
            : result.settings.finish.mode === 'hollow' ? '空心模型'
            : result.settings.finish.mode === 'honeycomb' ? '贯穿蜂窝' : '实心模型'}
          {result && !valid && <strong>上一次的预览</strong>}
        </div>
      </> : null}
      {(placing != null || busy || error || (source && !valid)) && <div role="status" className={'mb-notice' + (error && placing == null ? ' mb-error' : '')}>
        {placing != null ? <>{placing === 'die' ? '点击牙面选取代型中心' : '点击模型选取排液孔平面位置'}
          <button onClick={() => setPlacing(null)}>取消</button></> : message + (!error ? '…' : '')}
      </div>}
    </main>
    <aside>
      <section>
        <h3>{names[arch]}口扫 · 当前病例</h3>
        <div className="mb-name" title={name}>{name || '未选择文件'}</div>
        {source?.geometry.colors && <p data-testid="mb-scan-color">口扫原色 · {info?.colorSource} · 勾选「查看口扫」可对照原色</p>}
        {report && !original && !viewingDie && <p data-testid="mb-structure">{printStructure(report)}</p>}
        {teeth && <p data-testid="mb-teeth">{teeth}</p>}
        {info?.teethWarning && <p role="status"><strong>{info.teethWarning}</strong></p>}
        {info?.colorWarning && <p role="status">{info.colorWarning}，口扫使用单色显示。</p>}
        {report?.baseNotice && <p role="status"><strong>{report.baseNotice}</strong></p>}
        {info && <p>原始 {info.original.toLocaleString()} 面 · 移除 {info.removed} 面 · 补 {info.patched} 面
          {info.repaired > 0 && <strong>已局部修复 {info.repaired} 个自交顶点，位移 ≤ 0.10 mm，请复核。</strong>}</p>}
      </section>
      {fit && <section data-testid="fit-detail">
        <h3>当前牙冠装配</h3>
        <p>{fit.error || (!fit.report ? '正在复核实际打印网格…' : <>
          牙模重叠 {volumeText(fit.report.jaw.volume)} mm³
          {fit.report.die && <> · 代型重叠 {volumeText(fit.report.die.volume)} mm³</>}
        </>)}</p>
        {!!contact?.mesh && !original && <label><input type="checkbox" checked={overlap}
          onChange={e => showOverlap(e.target.checked)} />红色显示与{viewingDie ? '代型' : '牙模'}的重叠区</label>}
        <p>终点体积可能包含设计接触，请结合部位复核。</p>
        {fit.report?.pathError && <strong>就位路径未完成。{fit.report.pathError}</strong>}
        {fit.report && !fit.report.motion && !fit.report.pathError &&
          <p>没有已确认的牙冠就位轴，仅核查终点重叠。</p>}
      </section>}
      <SeatingInspection approach={approach} die={viewingDie} />
      <fieldset disabled={!info}>
        <section>
          <h3>咬合平面 <button onClick={() => update({ tilt: [0, 0, 0], flip: false })}>自动方向</button></h3>
          {info && <p>{info.votes ? '平面拟合支持点 ' + info.votes : '请手动确认方向'} · 牙尖应朝上</p>}
          {['前后倾斜', '左右倾斜', '水平旋转'].map((label, i) => <Slider key={label} label={label}
            min={i === 2 ? -180 : -90} max={i === 2 ? 180 : 90} step={1} unit="°" value={s.tilt[i]}
            change={v => update({ tilt: s.tilt.map((n, k) => k === i ? v : n) })} />)}
          <label><input type="checkbox" checked={s.flip} onChange={e => update({ flip: e.target.checked })} />翻转上下方向</label>
        </section>
        <section>
          <h3>牙龈裁剪 <button onClick={() => update({ trim: defaults().trim, profile: defaults().profile, automatic: true })}>重置</button></h3>
          {!info?.closed && <div className="mb-tabs">
            <button aria-pressed={s.automatic} onClick={() => update({ automatic: true, profile: defaults().profile })}>自动修边</button>
            <button aria-pressed={!s.automatic} onClick={() => { showBoundary(true); update({ automatic: false }) }}>手动裁剪</button>
          </div>}
          <Slider label={info?.closed ? '水平裁剪' : '沿面裁剪'} min={info?.closed ? 0.1 : 0} max={6}
            value={s.trim} change={trim => update({ trim })} />
          {manual && <>
            <label>边界控制点 <select value={active} onChange={e => select(Number(e.target.value))}>
              {s.profile.map((_, i) => <option value={i} key={i}>第 {i + 1} 点</option>)}
            </select></label>
            <Slider label="局部偏移" min={-s.trim} max={6 - s.trim} value={s.profile[active]}
              change={v => update({ profile: s.profile.map((n, k) => k === active ? v : n) })} />
            <p>选中模型上的蓝点，再调节局部偏移。正值向牙列方向裁剪。</p>
          </>}
          {info && s.automatic && !info.closed && <p>侧壁碰撞时先调整侧壁，再尝试局部加裁最多 1.32 mm。外缘缺口或常规裁剪失败时尝试分层裁剪。</p>}
          {report?.sidewall && report.sidewall!=='standard' && <p>当前侧壁采用{report.sidewall==='guided' ? '分牙引导裁剪' : report.sidewall==='short' ? '短肩过渡' : '沿边界直降'}，请复核牙龈边界。</p>}
          {info?.peripheralOpening && <p>外缘有 {info.peripheralCount ?? 1} 处缺口，将沿牙龈裁去缺口，不填补牙面。</p>}
          {!teeth && report?.bandDepth && report.retained != null && <p><strong>已分层裁剪，参考面下 {report.bandDepth.toFixed(2)} mm，
            保留约 {(report.retained*100).toFixed(1)}% 扫描面积。请对照口扫复核牙列和牙龈。</strong></p>}
        </section>
        <section>
          <h3>{s.flush ? '无底座 · 随弓封平' : '底座外形'}</h3>
          {!s.flush && <div className="mb-tabs">
            <button aria-pressed={!s.plate} onClick={() => update({ plate: false })}>马蹄形</button>
            <button aria-pressed={s.plate} onClick={() => update({ plate: true })}>平板形</button>
          </div>}
          <Slider label={s.flush ? '封边高度' : '底座高度'} min={f.mode === 'die' ? 5 : 2} max={30} value={s.height}
            change={height => update({ height, thickness: Math.min(s.thickness, height - 1) })} />
          {!s.flush && <><Slider label="台阶厚度" min={0.5} max={s.height - 1} value={s.thickness} change={thickness => update({ thickness })} />
          <Slider label="外扩距离" min={0.5} max={6} value={s.outset} change={outset => update({ outset })} /></>}
        </section>
        <section>
          <h3>打印结构 · {f.mode === 'hollow' ? '空心' : f.mode === 'honeycomb' ? '贯穿蜂窝' : '实心'}</h3>
          <p>{raw ? '使用本次导入的原始口扫。此窗口的调整仅用于本次牙模导出。' : '范围、结构和壁厚统一在设计需求中设置。这里的调整会同步到病例。'}</p>
          {raw && error && (f.mode === 'hollow' || f.mode === 'honeycomb') &&
            <button type="button" className="mb-suggest" onClick={()=>finish({mode:'solid'})}>改用实心重新计算</button>}
          {(f.mode === 'hollow' || f.mode === 'honeycomb') && <p>壁厚 {f.wall.toFixed(2)} mm</p>}
          {report?.honeycomb && <p>蜂窝标称对边宽 {report.honeycomb.across.toFixed(1)} mm，边缘孔按牙弓外形收窄。
            {report.honeycomb.ports ? '侧孔直径 '+report.honeycomb.diameter.toFixed(2)+' mm。' :
              '当前未布置侧孔，请复核高度与壁厚。'}切换「底视」可检查孔位。</p>}
          {f.mode === 'hollow' && <>
            <Slider label="排液孔径" min={1.5} max={6} value={f.diameter} change={diameter => finish({ diameter })} />
            <Slider label="孔数" min={1} max={6} step={1} unit="个" value={f.drains.length}
              change={n => finish({ drains: Array.from({ length: n }, (_,i) => f.drains[i] ?? null) })} />
            {f.drains.map((v,i) => <div key={i} className="mb-drain">
              <span>孔 {i+1}　{(v ?? report?.outlets?.[i])?.map(a => a.toFixed(1)).join(', ') || '自动'}</span>
              <button onClick={() => choose(i)}>选点</button>
              <button disabled={!v} onClick={() => finish({ drains: f.drains.map((p,j) => i === j ? null : p) })}>自动</button>
            </div>)}
            <p>位置为模型 XY 坐标，单位 mm。切换底视图可检查孔位。</p>
          </>}
          {(f.mode === 'die' || f.extra) && <>
            <h3>{f.extra ? '额外代型' : '可拆卸代型'}</h3>
            {report?.dieError && <strong role="status">{report.dieError} 调整下方参数后会自动重算。</strong>}
            {byMargin ? <>
              <p>沿预备体边缘线分割。勾选「查看代型」可核对蓝色边缘线与实际切口。</p>
              {report?.relief && <p>打印方向分割前高差 {report.relief.originalRise.toFixed(3)} mm。
                沿就位道修整独立代型外肩，去除 {report.relief.shoulderVolume.toFixed(3)} mm³。
                已复核 {report.relief.protectedVertices} 个预备体核心点，保护轮廓外高差 {report.dieRiskRise?.toFixed(3)} mm。
                请检查边缘贴合与沟顶通路。</p>}
              {report?.marginDeviation != null && <p>边缘点距口扫表面最大 {report.marginDeviation < 0.001
                ? '< 0.001' : report.marginDeviation.toFixed(3)} mm</p>}
              <label><input type="checkbox" checked={!!f.adaptive}
                onChange={e => finish({adaptive:e.target.checked})} />自适应分割轮廓</label>
              {f.groove && <label><input type="checkbox" checked={!!f.variableGroove}
                onChange={e => finish({variableGroove:e.target.checked})} />局部可变宽度开沟</label>}
              {f.adaptive && <p>以轮廓外扩为上限，靠近高点时局部收窄。</p>}
              {f.variableGroove && f.groove && <p>沟宽以处方为上限，按局部空间和锥度收窄，目标保留 0.10 mm 侧壁支承。请复核最窄处能否打印。</p>}
              {contour && report && <p data-testid="contour-range">
                局部目标外扩 {contour.min.toFixed(3)}–{contour.max.toFixed(3)} mm
                {contour.adjusted ? '，分区高差 '+contour.originalRise.toFixed(3)+' → '+(report.dieRiskRise ?? 0).toFixed(3)+' mm' : '，未收窄'}
              </p>}
              {widths && <p data-testid="width-range">
                局部沟宽 {widths.min.toFixed(3)}–{widths.max.toFixed(3)} mm，
                {widths.limited} / {widths.samples} 个采样点收窄超过 0.001 mm
              </p>}
              {report && valid?.die && (contour || widths) && <ProfileMap report={report} boundary={valid.die.boundary} />}
              {report?.excludedOverhangs && <p>仅从额外代型排除 {report.excludedOverhangs} 个与底面分离的高位悬突，请复核邻牙。</p>}
              {report?.dieWarning && <strong>{report.excludedOverhangs && '分割前'}{report.dieWarning}</strong>}
              {report?.dieSuggestedOffset != null && report.dieSuggestedRise != null && <>
                <p>建议外扩后预计高差 {report.dieSuggestedRise.toFixed(3)} mm。
                  {report.dieSuggestedRise > 0.35 && '仍有高点，请复核。'}
                  {!f.variableGroove && f.groove && f.groove.width > report.dieSuggestedOffset && '沟宽超过建议外扩量，会切至外沿。'}</p>
                <button className="mb-suggest" disabled={!!busy} onClick={() => finish({offset:report.dieSuggestedOffset})}>
                  试用建议外扩 {report.dieSuggestedOffset.toFixed(2)} mm
                </button>
              </>}
              <Slider label="轮廓外扩" min={0.2} max={2} step={0.05} value={f.offset} change={offset => finish({ offset })} />
              <Slider label="侧壁锥度" min={0} max={8} step={0.5} unit="°" value={f.taper} change={taper => finish({ taper })} />
              {f.groove ? <>
                <p>开沟宽 {f.groove.width.toFixed(2)} mm，向龈端 {f.groove.gingival.toFixed(2)} mm，向颌面 {f.groove.top.toFixed(2)} mm。可在设计需求中修改。</p>
                {!f.variableGroove && f.groove.width > (contour?.min ?? f.offset) &&
                  <p><strong>沟宽超过局部外扩量，可能切至代型外沿。请复核或启用可变宽度开沟。</strong></p>}
                {valid?.die && report?.grooveVolume != null && <p>实际开沟去除 {report.grooveVolume.toFixed(3)} mm³</p>}
                {report?.grooveRefined && valid?.die && <p>已加密沟槽网格并重新通过实体检查。</p>}
                {!!report?.grooveChips && valid?.die && <p>已分离 {report.grooveChips} 块外侧游离料，已复核主体连通性。</p>}
                {audit && <div data-testid="groove-audit">
                  <p>沟内抽查 {audit.samples} 条射线，{audit.cutSamples} 条切到材料，槽内残留 {audit.residual} 条。</p>
                  {audit.roof > 0 && <strong>另有 {audit.roof} 条射线上方有遮挡，最高超出沟顶 {audit.maxRoof.toFixed(3)} mm。请查看代型定位。</strong>}
                </div>}
              </> : <p>未启用开沟。</p>}
            </> : <>
              <p>未提供确认的边缘线，采用倒角矩形分区，不开沟。请核对是否包含邻牙。</p>
              <button onClick={() => choose('die')}>{f.center ? '重新选点　' + f.center.map(a => a.toFixed(2)).join(', ') : '调整自动定位的代型中心'}</button>
              {f.center && <button onClick={() => finish({center:null})}>恢复自动定位</button>}
              <Slider label="宽度" min={5} max={16} value={f.width} change={width => finish({ width })} />
              <Slider label="深度" min={5} max={18} value={f.depth} change={depth => finish({ depth })} />
              <Slider label="旋转" min={-90} max={90} step={1} unit="°" value={f.angle} change={angle => finish({ angle })} />
            </>}
            {f.extra ? <p>独立复制分区，保留完整牙弓。</p> : <>
              <Slider label="单侧间隙" min={0.05} max={0.4} step={0.01} value={f.clearance} change={clearance => finish({ clearance })} />
              {report?.dieTravel != null && <p>沿打印 Z 轴拔出 {report.dieTravel.toFixed(2)} mm 未检出碰撞。
                {report.dieGap != null && <>侧面与柱底最小间隙 {report.dieGap.toFixed(6)} mm。</>}</p>}
              <p>底座高度至少 5 mm。请复核切口、D 形定位柱和实际打印公差。</p>
            </>}
          </>}
        </section>
      </fieldset>
    </aside>
    <footer>
      <div role="status">{report && !error ? <>
        <b>✓ 单一闭合实体 · 无非流形边及自交</b>
        <span>{report.size.map(n => n.toFixed(2)).join(' × ')} mm　{(report.volume / 1000).toFixed(2)} cm³　{report.faces.toLocaleString()} 面</span>
        {report.adjustment > 0 && <strong>局部额外裁剪最大 {report.adjustment.toFixed(2)} mm，请复核</strong>}
        {report.wall != null && <span>　内腔最小间距 {report.wall.toFixed(2)} mm（开孔与通道除外）</span>}
        {report.dieError && <strong>仅一体牙模通过检查，未生成代型。请复核右侧代型参数。</strong>}
        {report.baseNotice && <strong>当前为备用实心牙模，请先复核实际范围和结构。</strong>}
        {report.dieFaces != null && <span>　独立代型 {report.dieFaces.toLocaleString()} 面</span>}
      </> : <span>{error ? '检查未通过，已禁止导出' : message}</span>}</div>
      {error ? <button disabled={!!busy} onClick={job.retry}>重试</button> :
        <button disabled={!source} onClick={() => update({})}>重新计算</button>}
      {valid?.die && <button disabled={!!busy || !!error || placing != null} onClick={() => download(true)}>导出代型 STL</button>}
      <button className="mb-primary" disabled={!valid || !!busy || !!error || placing != null} onClick={() => download()}>
        {report?.baseNotice ? '导出'+names[arch]+'备用实心牙模' :
          report?.dieError ? '单独导出'+names[arch]+'一体牙模' : '导出'+names[arch]} STL</button>
    </footer>
  </section>
}

// A raw print needs no FDI identification, jaw-to-jaw transform or margin.
// Each worker only sees its own user-assigned original scan.
function useRawJaw(arch:Arch, files:File[], map:Assignment, plan:Plan, images?:File[]) {
  const file=files[map[arch]]
  const job=useMemo(()=>file ? { file, texture:scanTexture(file,images ?? []), tooth:0, sample:false,
    initial:printOptions({...plan,range:'全颌',die:'一体代型'},false,undefined,[]) } : undefined,
    [file,images,plan])
  return useBuilder(arch,files,job)
}

export function ScanPrint({files,images,map,plan,close}: {
  files:File[]; images?:File[]; map:Assignment; plan:Plan; close:()=>void
}) {
  const upper=useRawJaw('upper',files,map,plan,images)
  const lower=useRawJaw('lower',files,map,plan,images)
  const parts=[upper,lower].filter(job=>map[job.arch]>=0).map(job=>({arch:job.arch,job}))
  return <PrintDialog parts={parts} initial={parts[0].arch} close={close} title="完整口扫 · 一体牙模" raw />
}

export default function ModelBuilder({ models, initial, close }: {
  models: CaseModels; initial: Arch; close: () => void
}) {
  return <PrintDialog parts={models.parts} initial={initial} close={close} fit={models.fit}
    fitArch={models.arch} title={models.plan.range+' · '+models.plan.model+(models.archOnly ? ' · 仅一体牙模' : '')} />
}

function PrintDialog({parts,initial,close,fit,fitArch,title,raw}: {
  parts:{arch:Arch;job:Builder}[]; initial:Arch; close:()=>void; fit?:FitState; fitArch?:Arch; title:string; raw?:boolean
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [arch, setArch] = useState(initial)
  useEffect(() => {
    const el = dialog.current!
    el.showModal()
    return () => el.close()
  }, [])
  return createPortal(<dialog className="mb" ref={dialog} aria-label="调整配套牙模" onCancel={close}
    onDragOver={e => { e.stopPropagation(); e.preventDefault() }}
    onDrop={e => { e.stopPropagation(); e.preventDefault() }}>
    <header>
      <div><b>艾珀</b> 调整配套牙模 <small>{title}</small></div>
      <div className="mb-tabs">{parts.map(({arch: k}) =>
        <button key={k} aria-pressed={arch === k} onClick={() => setArch(k)}>{names[k]}</button>)}</div>
      <button onClick={close}>{raw ? '返回设计需求' : '返回联合设计'}　×</button>
    </header>
    {parts.map(({job, arch: k}) => <Jaw key={k} job={job} visible={arch === k} raw={raw}
      fit={k === fitArch ? fit : undefined} />)}
  </dialog>, document.body)
}
