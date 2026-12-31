import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Icon, type IconName } from './Icon';

export const tools = {
  model: '模型编辑',
  margin: '边缘线编辑',
  axis: '就位道编辑',
  sink: '边缘线下沉',
  thickness: '厚度检测',
  contacts: '邻接检测',
  anatomy: '解剖编辑',
  occlusion: '咬合检测',
  slice: '剖面图解',
  sculpt: '雕刻',
  deform: '变形',
  channel: '螺丝通道',
  shape: '牙冠形态',
  transform: '位置调整',
  result: '设计结果',
  export: '数据下载',
};
export type Tool = keyof typeof tools;
export const groups: { name: string; icon: IconName; hint: string; sections: [string, Tool[]][] }[] = [
  {
    name: '数据修整',
    icon: 'edit',
    hint: '模型编辑 · 边缘线 · 就位道 · 下沉',
    sections: [['数据修整', ['model', 'margin', 'axis', 'sink']]],
  },
  {
    name: '冠编辑',
    icon: 'tooth',
    hint: '雕刻 · 变形 · 螺丝通道',
    sections: [
      ['检测工具', ['thickness', 'contacts', 'occlusion', 'slice']],
      ['冠编辑', ['sculpt', 'deform', 'channel', 'shape', 'transform']],
    ],
  },
];
const icons: Record<Tool, IconName> = {
  model: 'edit',
  margin: 'margin',
  axis: 'axis',
  sink: 'layers',
  thickness: 'layers',
  contacts: 'inspect',
  anatomy: 'tooth',
  occlusion: 'inspect',
  slice: 'cut',
  sculpt: 'edit',
  deform: 'tooth',
  channel: 'target',
  shape: 'sliders',
  transform: 'axis',
  result: 'file',
  export: 'download',
};
export type Detector = 'thickness' | 'occlusion' | 'slice' | 'contacts';
const refineGlyphs: Partial<Record<Tool, ReactNode>> = {
  model: <>
    <path d="M2 4q10 3.5 20 0v4Q12 12 2 8zm0 12q10 4 20 0v4q-10 4-20 0z" />
    <path d="M2 11q10 4 20 0" fill="none" stroke="currentColor" strokeDasharray="1.5 1.4" strokeWidth="1.5" />
  </>,
  margin: <>
    <path d="M6 12c1-2 11-2 12 0l-1.6 8q-4.4 3-8.8 0z" opacity=".4" />
    <path d="M6 11 7 4q5-3 10 0l1 7q-6 3-12 0Z" />
    <ellipse cx="12" cy="11" rx="10" ry="3.2" fill="none" stroke="currentColor" strokeWidth="1.1" />
  </>,
  axis: <>
    <ellipse cx="12" cy="18" rx="10" ry="3.5" opacity=".22" />
    <path d="M5 15C-7 23 31 23 19 15M14 2q6-1 6 5" fill="none" stroke="currentColor" strokeWidth="1.3" />
    <path d="M8.5 1h7v11h3L12 19l-6.5-7h3z" />
  </>,
  sink: <>
    <path d="M2 22q5-9 14-19l3 3Q10 20 2 22Z" />
    <path d="m12 7 4 4m3 3v7m-3-3 3 3 3-3" fill="none" stroke="currentColor" strokeWidth="2" />
  </>,
};

export function ToolPanel({
  group, tool, select, open, children, direct, hasCrown, actions, collapse,
  overview, detection, detect, detectionBody, undercut, groove, pendingTransform, refineOptions,
}: {
  group: number;
  tool: Tool | null;
  select: (g: number) => void;
  open: (t: Tool | null) => void;
  children: ReactNode;
  direct: boolean;
  hasCrown: boolean;
  pendingTransform: boolean;
  actions: ReactNode;
  refineOptions?: ReactNode;
  collapse: () => void;
  overview: boolean;
  detection: Detector | null;
  detect: (t: Detector | null) => void;
  detectionBody: ReactNode;
  undercut: ReactNode;
  groove: ReactNode;
}) {
  const [grooveOpen, setGrooveOpen] = useState(false);
  const [folded, setFolded] = useState('');
  const checksRef = useRef<HTMLElement>(null);
  useEffect(() => {
    if (detection !== 'occlusion') return;
    setFolded(previous => previous === '检测工具' ? '' : previous);
    setGrooveOpen(false);
    const frame = requestAnimationFrame(() => checksRef.current?.scrollIntoView({block:'nearest'}));
    return () => cancelAnimationFrame(frame);
  }, [detection]);
  const trim = !overview && group === 0;
  const detail = tool === 'export' || tool === 'result';
  const refining = trim && !detail;
  const heading = (name: string, buttons?: ReactNode) => (
    <div className="trim-heading">
      <strong>{name}{refining && name === groups[0].name && refineOptions}</strong>
      {buttons}
      {refining && name === groups[0].name ?
        <button type="button" className="refine-collapse" title="收起工具" aria-label="折叠工具" onClick={collapse}>
          <Icon name="next" size={17} />
        </button> :
        <button type="button" aria-expanded={folded !== name} title="收起或展开" aria-label={'切换' + name}
          onClick={() => setFolded(folded === name ? '' : name)}>
          <Icon name="next" size={16} />
        </button>}
    </div>
  );
  const row = (t: Tool, active: boolean, click: () => void, body: ReactNode, reason = '') => (
    <div key={t} className={active ? 'trim-item expanded' : 'trim-item'} title={reason || undefined}>
      <button type="button" className="trim-row" aria-expanded={active} disabled={!!reason}
        aria-label={tools[t]} onClick={click}>
        {refining && refineGlyphs[t] ?
          <svg width="26" height="26" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
            {refineGlyphs[t]}
          </svg> : <Icon name={icons[t]} size={20} />}
        {tools[t]}
        {t === 'sink' && <small>Beta</small>}
        <Icon name="next" size={13} />
      </button>
      {active && <div className="trim-content">{body}</div>}
    </div>
  );
  const detectors: Detector[] = trim ? ['occlusion'] : direct ? ['thickness', 'occlusion', 'slice']
    : ['thickness', 'contacts', 'occlusion', 'slice'];
  const checks = (
    <section ref={checksRef} className="float-card tool-body check-card" aria-label="检测工具">
      {heading('检测工具')}
      {folded !== '检测工具' && detectors.map(t => row(t, detection === t, () => {
        setGrooveOpen(false);
        detect(detection === t ? null : t);
      }, detectionBody, !trim && !hasCrown && t !== 'occlusion' ? '请先生成牙冠'
        : pendingTransform ? '请先应用或放弃修改'
        : tool === 'channel' && t !== 'slice' ? '请先退出螺丝通道预览' : ''))}
    </section>
  );
  const editRow = (t: Tool) => row(t, tool === t, () => open(tool === t ? null : t), children);
  return (
    <aside className={'right-dock trim-dock' + (refining ? ' refine-dock' : '')}
      aria-label={overview ? '工作台工具' : groups[group].name + '工具'}>
      {detail ? (
        <div className="float-card tool-body">
          <button className="tool-heading" onClick={() => open(null)}>
            <Icon name="back" size={16} />{tools[tool]}<span>返回</span>
          </button>
          {children}
        </div>
      ) : overview ? <>
        <div className={'float-card categories launchers' + (detection ? ' compact' : '')}>
          {groups.map(({name,icon,hint}, i) =>
            <button key={name} onClick={() => {setGrooveOpen(false); select(i)}} aria-label={name}
              disabled={i === 0 ? direct : !hasCrown}>
              <i><Icon name={icon} size={22} /></i>
              <span><strong>{name}</strong><small>{hint}</small></span><Icon name="next" size={14} />
            </button>
          )}
          <button disabled={direct} aria-label="模型开沟" aria-expanded={grooveOpen}
            onClick={() => {setGrooveOpen(!grooveOpen); detect(null)}}>
            <i><Icon name="cut" size={22} /></i><span><strong>模型开沟</strong></span><Icon name="next" size={14} />
          </button>
          {grooveOpen && <div className="groove-options">{groove}</div>}
        </div>
        {checks}
      </> : <>
        {!trim && checks}
        <section className="float-card tool-body edit-card">
          {heading(groups[group].name, actions)}
          {folded !== groups[group].name && <>
            {(trim ? groups[0].sections[0][1] : groups[1].sections[1][1].slice(0, 3)).map(editRow)}
            {!trim && <details className="extra-edit" open={tool === 'anatomy' || tool === 'shape' || tool === 'transform' || undefined}>
              <summary>高级调整</summary>
              {!direct && editRow('anatomy')}
              {!direct && editRow('shape')}{editRow('transform')}
            </details>}
          </>}
        </section>
        {trim && (tool === 'model' || (tool === 'margin' && detection === 'occlusion')) && checks}
        {trim && tool === 'axis' && <section className="float-card tool-body">
          {heading('检测工具')}{folded !== '检测工具' && undercut}
        </section>}
      </>}
      {!refining && <button className="dock-hide" aria-label="折叠工具" onClick={collapse}><Icon name="next" size={14}/></button>}
    </aside>
  );
}

export function Stepper({label,value,min,max,step = 0.01,change,test}: {
  label: string; value: number; min: number; max: number; step?: number;
  change: (n: number) => void; test?: string;
}) {
  const [text, setText] = useState<string | null>(null);
  const update = (n: number) => {
    if (Number.isFinite(n)) change(Number(Math.min(max, Math.max(min, n)).toFixed(2)));
  };
  return <div className="step-field">
    <span>{label}</span>
    <div>
      <button aria-label={'减少' + label} disabled={value <= min} onClick={() => update(value - step)}>−</button>
      <input type="number" step={step} min={min} max={max} value={text ?? value.toFixed(2)} aria-label={label} data-testid={test}
        onChange={e => {setText(e.target.value); if (e.target.value) update(e.target.valueAsNumber)}}
        onBlur={() => setText(null)} onKeyDown={e => {if (e.key === 'Enter') e.currentTarget.blur()}} />
      <small>mm</small>
      <button aria-label={'增加' + label} disabled={value >= max} onClick={() => update(value + step)}>+</button>
    </div>
  </div>;
}

export function BrushControls({radius, strength, setRadius, setStrength, model = false, radiusOnly, disabled}: {
  radius:number; strength:number; setRadius:(n:number)=>void; setStrength:(n:number)=>void; model?:boolean;
  radiusOnly?:boolean; disabled?:boolean;
}) {
  const prefix = model ? 'recon-' : 'sculpt-';
  return <>
    <label className="brush-field">半径<input type="range" min="0.3" max={model ? 8 : 6} step="0.1"
      aria-label="笔刷半径" data-testid={prefix+'radius'} disabled={disabled} value={radius} onChange={e=>setRadius(+e.target.value)}/>
      <output>{radius.toFixed(1)} mm</output></label>
    {!radiusOnly && <label className="brush-field">强度<input type="range" min="0.05" max="1" step="0.05"
      aria-label="笔刷强度" data-testid={prefix+'strength'} disabled={disabled} value={strength} onChange={e=>setStrength(+e.target.value)}/>
      <output>{Math.round(strength*100)}%</output></label>}
  </>;
}

export function BrushIcon({index}: {index:number}) {
  return <svg width="26" height="17" viewBox="0 0 32 19" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden="true">
    <path d={[
      'M3 16Q16 1 29 16M11 9C10 -1 22 -1 21 9','M3 13Q16 -1 29 13M11 7C10 17 22 17 21 7',
      'M3 16Q16 -5 29 16M9 10Q16 8 23 10','M3 16L12 6H20L29 16',
      'M2 16Q8 1 12 7T20 7T30 16M9 3Q12 1 16 6Q20 1 23 3',
      'M2 16C10 16 11 10 16 10S22 16 30 16M16 11V2M12 6L16 2L20 6',
      'M10 10L20 2Q22 1 23 4L15 14ZM10 10Q6 10 5 17Q15 18 15 14M17 17H28',
      'M12 16L6 10L15 1L24 10L18 16ZM10 6L20 16M18 16H28',
    ][index]}/>
  </svg>;
}

export function MarginHelp() {
  const [open, setOpen] = useState(false);
  const [hint, setHint] = useState(true);
  const container = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!open) return;
    const closeOutside = (event: PointerEvent) => {
      if (!container.current?.contains(event.target as Node)) setOpen(false);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setOpen(false);
        trigger.current?.focus();
      }
    };
    document.addEventListener('pointerdown', closeOutside);
    document.addEventListener('keydown', escape);
    return () => {
      document.removeEventListener('pointerdown', closeOutside);
      document.removeEventListener('keydown', escape);
    };
  }, [open]);
  return (
    <div className="margin-help" ref={container}>
      {hint && <div className="shortcut-nudge">
        <button type="button" aria-label="查看边缘线快捷操作" onClick={()=>{setHint(false); setOpen(true)}}>快捷操作说明</button>
        <button type="button" aria-label="关闭快捷提示" onClick={()=>setHint(false)}><Icon name="close" size={10}/></button>
      </div>}
      <button ref={trigger} aria-label="快捷操作说明" aria-expanded={open}
        onClick={() => {setHint(false); setOpen(!open)}} title="快捷操作说明">
        <span aria-hidden="true">?</span>
      </button>
      {open && <section className="float-card" aria-label="边缘线快捷操作">
        <strong>快捷操作说明</strong>
        <button aria-label="关闭说明" onClick={() => { setOpen(false); trigger.current?.focus(); }}>
          <Icon name="close" size={16} />
        </button>
        <dl>
          <dt>查看剖面</dt><dd>悬停在牙面，黄箭头指示光标，红点标记边缘线</dd>
          <dt>点模式</dt><dd>拖动蓝点，精调一个控制点</dd>
          <dt>线模式</dt><dd>从蓝线上按下，沿牙面画到附近任意一段蓝线旁松开。自动接线，无需对准起点。</dd>
          <dt>自动吸附</dt><dd>点模式在按钮旁勾选。线模式默认自由描画，可在「边缘线详情」单独开启吸附。</dd>
          <dt>模型图层</dt><dd>图层展开时，X 切换上颌，N 切换下颌，F 切换预备体。</dd>
          <dt>模型设置</dt><dd>点「原始模型文件」旁的滑杆，可重新定位、追加模型或设置视角。</dd>
          <dt>翻转视图</dt><dd>左键拖动牙面，按住 Alt 可从蓝点开始翻转</dd>
          <dt>平移和缩放</dt><dd>右键拖动平移，滚轮缩放</dd>
          <dt>取消拖动</dt><dd>松手前按 Esc</dd>
          <dt>撤销和重做</dt><dd>Ctrl + Z 和 Ctrl + Y</dd>
        </dl>
      </section>}
    </div>
  );
}

function JawIcon({ lower, printed }: { lower:boolean; printed:boolean }) {
  return <svg width="38" height="26" viewBox="0 0 40 26" aria-hidden="true">
    <g transform={lower ? 'translate(0 26) scale(1 -1)' : undefined}>
      <path d="M3 5Q20 9 37 5L36 13Q20 22 4 13Z"
        fill={printed ? '#a9bfeb' : '#e5a39a'} stroke={printed ? '#7a92c4' : '#bd8d8a'} strokeWidth=".8"/>
      {[-3,-2,-1,0,1,2,3].map(i=>
        <path key={i} transform={'translate('+(20+i*4.7)+' '+(14-i*i*.39)+') rotate('+(-i*5)+')'}
          d="M-2.35 -1 Q0 -3 2.35 -1 L2 5 Q0 6.8 -2 5Z"
          fill="#fffdfa" stroke="#8795ad" strokeWidth=".75"/>)}
      <path d="M5 17Q20 24 35 17" fill="none" stroke="#9caac2" strokeWidth=".7"/>
    </g>
  </svg>
}

export function Layer({
  label,
  value,
  onChange,
  shortcut,
  kind,
  icon = 'arch',
}: {
  label: string;
  value: number;
  onChange: (v: number) => void;
  shortcut?: string;
  kind?: string;
  icon?: IconName;
}) {
  const jaw = icon === 'arch' && /^(上颌|下颌)/.test(label);
  const title = (value ? '隐藏' : '显示') + label;
  const previous = useRef(100);
  if (value) previous.current = value;
  return (
    <div className={'layer ' + (value === 0 ? 'dim' : '')} title={label} data-layer={kind}>
      <button
        aria-label={title} aria-keyshortcuts={shortcut}
        title={title+(shortcut ? ' ('+shortcut+')' : '')}
        onClick={() => onChange(value ? 0 : previous.current)}
      >
        <Icon name={value ? 'eye' : 'hide'} size={16} />
        {shortcut && <kbd aria-hidden="true">{shortcut}</kbd>}
      </button>
      <div className="layer-icon" aria-hidden="true">
        {jaw ? <JawIcon lower={label.startsWith('下颌')} printed={kind?.startsWith('print-') ?? false}/> :
          kind === 'crown' || kind==='minimum' ? <b>{label.split(' ')[0]}</b> : <Icon name={icon} size={21} />}
      </div>
      <span className={jaw || shortcut || kind==='crown' || kind==='minimum' || kind==='inner' || icon==='cube' ? 'sr-only' : undefined}
        title={label}>{label}</span>
      <input
        type="range"
        aria-label={label + '不透明度'}
        min={0}
        max={100}
        value={value}
        style={{ background: 'linear-gradient(to right,#5379ff ' + value + '%,#dbe3fa ' + value + '%)' }}
        onChange={(e) => onChange(+e.target.value)}
      />
    </div>
  );
}
export const views = ['正视图', '后视图', '顶视图', '低视图', '左视图', '右视图'];
export function Views({ onView }: { onView: (n: number) => void }) {
  return (
    <div className="views">
      {views.map((v, i) => (
        <button key={v} title={v} aria-label={v} onClick={() => onView(i)}>
          <svg width="21" height="19" viewBox="0 0 26 22" aria-hidden="true"
            style={{ transform: 'rotate(' + [0, 180, 0, 180, 90, -90][i] + 'deg)' }}>
            <path fill="none" stroke="currentColor" strokeWidth="3.4" strokeLinecap="round"
              d={i === 2 || i === 3 ? 'M4 5C4 22 22 22 22 5' : 'M3 12Q13 18 23 12M4 7Q13 12 22 7'} />
          </svg>
        </button>
      ))}
    </div>
  );
}
