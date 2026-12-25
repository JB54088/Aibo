import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { defaults, type Arch, type Options, type Finish, type XY } from './types'
import { useBuilder } from './useBuilder'
import Preview from './Preview'
import './modelBuilder.css'

function Slider({ label, value, min, max, step = 0.1, unit = 'mm', change }: {
  label: string; value: number; min: number; max: number; step?: number; unit?: string; change: (n: number) => void
}) {
  return <label className="mb-control">
    <span>{label}</span>
    <input type="range" min={min} max={max} step={step} value={value}
      onChange={event => change(event.target.valueAsNumber)} />
    <output>{value.toFixed(step === 1 ? 0 : step < 0.1 ? 2 : 1)} {unit}</output>
  </label>
}

const names = { upper: '上颌', lower: '下颌' }
function Jaw({ arch, visible, file }: { arch: Arch; visible: boolean; file?: File }) {
  const { open, source, settings: s, output, setSettings, valid, busy, error, download, name } = useBuilder(arch)
  const input = useRef<HTMLInputElement>(null)
  const [active, select] = useState(0)
  const [boundary, showBoundary] = useState(true)
  const [original, showOriginal] = useState(false)
  const [insert, showInsert] = useState(false)
  const [placing, setPlacing] = useState<number | 'die' | null>(null)
  const f = s.finish
  const update = (patch: Partial<Options>) => {
    showOriginal(false)
    showInsert(false)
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
  function load(scan: File) {
    select(0)
    showBoundary(true)
    showOriginal(false)
    showInsert(false)
    setPlacing(null)
    void open(scan)
  }
  useEffect(() => { if (file) load(file) }, [file])
  const report = valid?.report
  const info = source?.info
  const message = busy || error || (report ? '网格检查通过' : info ? '等待重新计算' : '等待导入')
  const result = original ? undefined : output
  const preview = (insert && result?.die) || result?.geometry || source?.geometry
  const manual = !info?.closed && !s.automatic
  const pick = () => input.current?.click()
  return <section className="mb-jaw" hidden={!visible}>
    <input type="file" ref={input} hidden accept=".ply,.stl,.obj"
      onChange={e => { if (e.target.files?.[0]) load(e.target.files[0]); e.target.value = '' }} />
    <main>
      {visible && preview ? <>
        <Preview key={name + (insert ? '-insert' : '')} geometry={preview}
          place={placing != null ? place : undefined}
          scanFaces={insert ? preview.indices.length / 3 : result?.report.scanFaces ?? preview.indices.length / 3}
          active={active} select={select} boundary={boundary} />
        <div className="mb-controls">
          <label><input type="checkbox" checked={boundary} onChange={e => showBoundary(e.target.checked)} />裁剪线</label>
          <label><input type="checkbox" checked={original} onChange={e => {
            showOriginal(e.target.checked); showInsert(false); setPlacing(null)
          }} />查看口扫</label>
          {valid?.die && <label><input type="checkbox" checked={insert} onChange={e => {
            showInsert(e.target.checked); showOriginal(false); setPlacing(null)
          }} />查看代型</label>}
        </div>
        <div className="mb-legend">
          <i />{!result ? '口扫表面' : insert ? '独立代型' : result.settings.finish.mode === 'die' ? '带定位孔模型'
            : result.settings.finish.mode === 'hollow' ? '空心模型' : <>口扫表面<i />实心底座</>}
          {result && !valid && <strong>上一次的预览</strong>}
        </div>
      </> : !preview && <button className="mb-drop" onClick={pick}>
        <svg width="92" height="72" viewBox="0 0 92 72" fill="none" stroke="currentColor" strokeWidth="2.4">
          <path d="M12 41 46 58 80 41v9L46 67 12 50z" fill="#dee8ff" />
          <path d="M20 33C10 13 32 6 46 6s36 7 26 27l-6 10-12-5c0-7 12-17-8-17S38 31 38 38l-12 5z" fill="#edf3ff"/>
          <path d="M46 58v9M24 24l12 3M32 9l5 13M46 6v14M60 9l-5 13M68 24l-12 3"/>
        </svg>
        <b>{busy || ('导入' + names[arch] + '口扫')}</b>
        <span>点击选择或拖入一份 STL、PLY、OBJ 文件</span>
        <small>按毫米读取 · 文件仅在本机处理</small>
      </button>}
      {(placing != null || busy || error || (source && !valid)) && <div role="status" className={'mb-notice' + (error && placing == null ? ' mb-error' : '')}>
        {placing != null ? <>{placing === 'die' ? '点击牙面选取代型中心' : '点击模型选取排液孔平面位置'}
          <button onClick={() => setPlacing(null)}>取消</button></> : message + (!error ? '…' : '')}
      </div>}
    </main>
    <aside>
      <section>
        <h3>{names[arch]}口扫 <button onClick={pick}>{name ? '更换文件' : '选择文件'}</button></h3>
        <div className="mb-name" title={name}>{name || '未选择文件'}</div>
        {info && <p>原始 {info.original.toLocaleString()} 面 · 移除 {info.removed} 面 · 补 {info.patched} 面
          {info.repaired > 0 && <strong>已局部修复 {info.repaired} 个自交顶点，位移 ≤ 0.10 mm，请复核。</strong>}</p>}
      </section>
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
            <button aria-pressed={!s.automatic} onClick={() => update({ automatic: false })}>手动裁剪</button>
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
          {info && s.automatic && !info.closed && <p>只在侧壁发生碰撞时局部增加裁剪，最多 1.32 mm。</p>}
        </section>
        <section>
          <h3>底座外形</h3>
          <div className="mb-tabs">
            <button aria-pressed={!s.plate} onClick={() => update({ plate: false })}>马蹄形</button>
            <button aria-pressed={s.plate} onClick={() => update({ plate: true })}>平板形</button>
          </div>
          <Slider label="底座高度" min={2} max={30} value={s.height}
            change={height => update({ height, thickness: Math.min(s.thickness, height - 1) })} />
          <Slider label="台阶厚度" min={0.5} max={s.height - 1} value={s.thickness} change={thickness => update({ thickness })} />
          <Slider label="外扩距离" min={0.5} max={6} value={s.outset} change={outset => update({ outset })} />
        </section>
        <section>
          <h3>打印结构</h3>
          <div className="mb-tabs">
            <button aria-pressed={f.mode === 'solid'} onClick={() => finish({ mode: 'solid' })}>实心</button>
            <button aria-pressed={f.mode === 'hollow'} onClick={() => finish({ mode: 'hollow' })}>空心</button>
            <button aria-pressed={f.mode === 'die'} onClick={() => finish({ mode: 'die' })}>代型</button>
          </div>
          {f.mode === 'hollow' && <>
            <Slider label="最小壁厚" min={1} max={4} value={f.wall} change={wall => finish({ wall })} />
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
          {f.mode === 'die' && <>
            <button onClick={() => choose('die')}>{f.center ? '重新选点　' + f.center.map(a => a.toFixed(2)).join(', ') : '在模型上选取代型中心'}</button>
            <Slider label="宽度" min={5} max={16} value={f.width} change={width => finish({ width })} />
            <Slider label="深度" min={5} max={18} value={f.depth} change={depth => finish({ depth })} />
            <Slider label="旋转" min={-90} max={90} step={1} unit="°" value={f.angle} change={angle => finish({ angle })} />
            <Slider label="单侧间隙" min={0.05} max={0.4} step={0.01} value={f.clearance} change={clearance => finish({ clearance })} />
            <p>单个倒角矩形分区，沿垂直方向拔出。底座高度至少 5 mm。请复核切口、D 形定位柱和实际打印公差。</p>
          </>}
        </section>
      </fieldset>
    </aside>
    <footer>
      <div role="status">{report && !error ? <>
        <b>✓ 单一闭合实体 · 无非流形边及自交</b>
        <span>{report.size.map(n => n.toFixed(2)).join(' × ')} mm　{(report.volume / 1000).toFixed(2)} cm³　{report.faces.toLocaleString()} 面</span>
        {report.adjustment > 0 && <strong>局部额外裁剪最大 {report.adjustment.toFixed(2)} mm，请复核</strong>}
        {report.wall != null && <span>　内腔最小间距 {report.wall.toFixed(2)} mm（排液孔除外）</span>}
        {report.dieFaces != null && <span>　独立代型 {report.dieFaces.toLocaleString()} 面</span>}
      </> : <span>{error ? '检查未通过，已禁止导出' : message}</span>}</div>
      <button disabled={!source} onClick={() => update({})}>重新计算</button>
      {valid?.die && <button disabled={!!busy || !!error || placing != null} onClick={() => download(true)}>导出代型 STL</button>}
      <button className="mb-primary" disabled={!valid || !!busy || !!error || placing != null} onClick={() => download()}>导出{names[arch]} STL</button>
    </footer>
  </section>
}

export default function ModelBuilder({ close }: { close: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [arch, setArch] = useState<Arch>('upper')
  const [files, setFiles] = useState<Partial<Record<Arch, File>>>({})
  useEffect(() => {
    const el = dialog.current!
    el.showModal()
    return () => el.close()
  }, [])
  return createPortal(<dialog className="mb" ref={dialog} aria-label="打印模型" onCancel={close}
    onDragOver={e => { e.stopPropagation(); e.preventDefault() }}
    onDrop={e => {
      e.stopPropagation()
      e.preventDefault()
      const f = e.dataTransfer.files[0]
      if (f) setFiles({ ...files, [arch]: f })
    }}>
    <header>
      <div><b>艾珀</b> 打印模型 <small>Dental Model Builder</small></div>
      <div className="mb-tabs">{(Object.keys(names) as Arch[]).map(k =>
        <button key={k} aria-pressed={arch === k} onClick={() => setArch(k)}>{names[k]}</button>)}</div>
      <button onClick={close}>返回设计需求　×</button>
    </header>
    <Jaw arch="upper" visible={arch === 'upper'} file={files.upper} />
    <Jaw arch="lower" visible={arch === 'lower'} file={files.lower} />
  </dialog>, document.body)
}
