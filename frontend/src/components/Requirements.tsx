import { useEffect, useRef, useState } from 'react';
import { checkScans, scanWarnings, type ScanResult } from '../features/model-builder/scanPreflight';
import ScanPrintEntry from '../features/model-builder/components/ScanPrintEntry';
import {
  defaults,
  fields,
  inactive,
  validate,
  type Field,
  type Key,
  type Plan,
} from '../lib/prescription';
import ToothChart, { toothName, TOOTH_NAMES } from './ToothChart';
import type { DraftHeader } from '../services/crownDrafts';
import { Icon } from './Icon';

const diagram = new URL('../assets/parameters.jpg', import.meta.url).href;
function Detail({ item }: { item: Field }) {
  const model = fields.indexOf(item) < 6 || item.key === 'process';
  const point: Partial<Record<Key, number[]>> = {
    die: [250, 114],
    range: [150, 126],
    base: [226, 204],
    model: [295, 175],
    wall: [368, 178],
    printer: [335, 68],
    process: [335, 68],
    block: [142, 137],
    groove: [185, 148],
    width: [180, 151],
    gingival: [186, 173],
    top: [186, 119],
    proximal: [132, 95],
    occlusal: [231, 54],
  };
  const [x, y] = point[item.key] ?? [220, 100];
  return (
    <svg viewBox="0 0 460 255" className="detail" aria-label={item.label + '位置示意'} role="img">
      <defs>
        <pattern id="honey" width="26" height="30" patternUnits="userSpaceOnUse">
          <path d="M13 0 26 7.5V22.5L13 30 0 22.5V7.5Z" stroke="#9aacca" fill="#e7efff" />
        </pattern>
      </defs>
      <g fill="#fdf2d6" stroke="#687b9d" strokeWidth="2.1" strokeLinejoin="round">
        {model ? (
          <>
            <path d="M68 165L173 117 390 143 284 195Z" fill="#d0daef" />
            <path d="M68 165 284 195 390 143V184L284 233 68 204Z" fill="#e1e6ee" />
            <path d="M83 144 187 98 378 125 278 176Z" fill="#dae3fa" />
            <path d="M83 144 278 176 378 125V166L278 213 83 181Z" fill="url(#honey)" />
            {[0, 1, 2, 3, 4].map((i) => (
              <g
                key={i}
                transform={'translate(' + (103 + 47 * i) + ' ' + (96 + 7 * i - (i === 3 ? 32 : 0)) + ')'}
              >
                <path
                  d="M0 39C3 24 -13 -4 9 1Q18 7 27 1C51 -4 35 24 37 39Q18 50 0 39Z"
                  fill={i === 3 ? '#ccdbff' : '#fff6de'}
                />
                {i === 3 && <path d="M8 44v26h21V44" fill="#dbe6fd" />}
              </g>
            ))}
            <path d="M154 33H350V56H154ZM320 56l15 18 15-18" fill="#eff3fb" />
          </>
        ) : (
          <>
            <path
              d="M64 204H395L389 152Q354 139 328 149L280 160V102H189V162Q110 137 69 149Z"
              fill="#d4dcea"
            />
            <path d="M78 161C83 146 39 72 83 79Q97 87 109 78C150 70 119 135 119 161Q101 166 78 161ZM334 160C335 142 307 70 346 78Q361 87 377 78C414 75 376 140 380 160Z" />
            <path
              d="M170 145Q151 143 145 116C124 52 187 59 212 70Q230 79 254 68C314 42 329 101 302 142L285 146 273 102Q230 96 189 102Z"
              fill="#fff0c9"
            />
            <path d="M154 16Q163 53 202 43L232 38Q298 62 306 16" fill="#eef2fa" />
            <path d="M179 146h11v28h-11zM279 146h11v28h-11z" fill="#ffddbb" />
            <path d="M127 95h20M231 41v28M183 122v53" stroke="#416eff" strokeDasharray="3 2" />
          </>
        )}
      </g>
      <circle cx={x} cy={y} r="13" fill="#ff913d33" stroke="#ff913d" />
      <circle cx={x} cy={y} r="5" fill="#ff882f" />
    </svg>
  );
}
export function Illustration({ field, onPick }: { field: Field; onPick: (k: Key) => void }) {
  return field.point ? (
    <div className="diagram">
      <img src={diagram} alt="牙冠剖面、颈缘放大及车针半径示意图" />
      {fields.map(
        (f) =>
          f.point && (
            <button
              type="button"
              aria-label={'定位' + f.label}
              key={f.key}
              title={f.label}
              className={'pin ' + (field === f ? 'on' : '')}
              style={{
                left: (100 * f.point[0]) / 954 + '%',
                top: (100 * (f.point[1] - 80.136)) / 612.864 + '%',
              }}
              onClick={() => onPick(f.key)}
            />
          ),
      )}
    </div>
  ) : (
    <Detail item={field} />
  );
}
interface Props {
  drafts: DraftHeader[];
  manageDraft: (id:string,remove?:boolean)=>void;
  plan: Plan;
  change: (v: Plan) => void;
  tooth: number;
  choose: (n: number) => void;
  file: string;
  scanFiles?: File[];
  scanImages?: File[];
  referenceIssue?: string;
  fixedTooth?: number;
  aiSummary?: string;
  upload: () => void;
  importFolder: (files:File[]) => void;
  modelTab: boolean;
  setModelTab: (on: boolean) => void;
  demo: (arch?: boolean) => void;
  submit: () => void;
  mode: 'crown' | 'prep';
  switchMode: (m: 'crown' | 'prep') => void;
  pending: boolean;
  checkingGroove: boolean;
  error: string | null;
  hasMesh: boolean;
  ready: boolean;
  cancel?: () => void;
}
export default function Requirements({
  drafts,manageDraft,
  plan,
  change,
  tooth,
  choose,
  file,
  scanFiles,
  scanImages,
  referenceIssue,
  fixedTooth,
  aiSummary,
  upload,
  importFolder,
  modelTab,
  setModelTab,
  demo,
  submit,
  mode,
  switchMode,
  pending,
  checkingGroove,
  error,
  hasMesh,
  ready,
  cancel,
}: Props) {
  const [key, setKey] = useState<Key>('minimum');
  const [draftKey, selectDraft] = useState('');
  const currentDraft = drafts.find(row=>row.id === draftKey) ?? drafts[0];
  const [zoom, setZoom] = useState(false);
  const [review, setReview] = useState(false);
  const [checked, setChecked] = useState<{files: File[]; result: ScanResult}>();
  useEffect(() => {
    if (scanFiles?.length) {
      return checkScans(scanFiles, result => setChecked({ files: scanFiles, result }));
    }
    setChecked(undefined);
  }, [scanFiles]);
  const inspecting = !!scanFiles?.length && checked?.files !== scanFiles;
  const warnings = checked && checked.files === scanFiles ? scanWarnings(scanFiles, checked.result, tooth) : [];
  useEffect(() => {
    setReview(false);
    setKey(modelTab ? 'die' : 'minimum');
  }, [modelTab]);
  const [attempt, setAttempt] = useState(false);
  const field = fields.find((f) => f.key === key)!;
  const box = useRef<HTMLDivElement>(null);
  const folder = useRef<HTMLInputElement>(null);
  const direct = mode === 'crown';
  const issue = validate(plan, direct);
  const toothHint = !direct && scanFiles?.length
    ? '可直接生成一体牙模。联合设计请先选择牙号。'
    : !direct && modelTab ? '请导入口扫，单独制作牙模无需选择牙号。' : '请在牙位图中选择要设计的牙号。';
  const pick = (k: Key) => {
    setModelTab(fields.slice(0, 6).some((f) => f.key === k));
    setKey(k);
    if (!zoom) {
      const control = document.getElementById('req-' + k);
      if (!control) requestAnimationFrame(() => document.getElementById('req-' + k)?.focus());
      control?.focus({ preventScroll: true });
      control?.scrollIntoView({ block: 'nearest' });
    }
  };
  const control = (f: Field) => {
    const recordOnly = direct && inactive(plan,f.key) && (f.key==='bur'||f.key==='wall');
    const disabled = !recordOnly && inactive(plan, f.key);
    const step = (sign: number) => {
      if (!f.range || disabled) return;
      const [min, max] = f.range;
      const delta = f.key === 'angle' ? 1 : 0.01;
      const val = Math.max(min, Math.min(max, (+plan[f.key] || 0) + sign * delta));
      change({ ...plan, [f.key]: val.toFixed(f.key === 'angle' ? 0 : 2) });
      setKey(f.key);
    };
    const props = {
      id: 'req-' + f.key,
      disabled,
      value: plan[f.key],
      onFocus: () => setKey(f.key),
      'aria-label': f.label,
      onChange: (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) =>
        change({ ...plan, [f.key]: e.target.value }),
    };
    return (
      <div
        key={f.key}
        className={'req-field ' + (key === f.key ? 'current ' : '') + (disabled ? 'off' : '')}
        onClick={() => setKey(f.key)}
      >
        <label htmlFor={props.id}>{f.label}{recordOnly && '（仅记录）'}</label>
        <div>
          {f.options ? (
            <select {...props}>
              {f.options.map((v) => (
                <option key={v}>{v}</option>
              ))}
            </select>
          ) : (
            <>
              {f.range && (
                <button
                  type="button"
                  disabled={disabled}
                  aria-label={'减少' + f.label}
                  onClick={() => step(-1)}
                >
                  −
                </button>
              )}
              <input
                {...props}
                type={f.range ? 'number' : 'text'}
                min={f.range?.[0]}
                max={f.range?.[1]}
                step="any"
                onBlur={() => {
                  const n = Number(plan[f.key]);
                  if (f.range && plan[f.key] !== '' && Number.isFinite(n) && n === +n.toFixed(2))
                    change({ ...plan, [f.key]: n.toFixed(2) });
                }}
              />
              {f.range && <small>{f.key === 'angle' ? '°' : 'mm'}</small>}
              {f.range && (
                <button
                  type="button"
                  disabled={disabled}
                  aria-label={'增加' + f.label}
                  onClick={() => step(1)}
                >
                  ＋
                </button>
              )}
            </>
          )}
        </div>
      </div>
    );
  };
  const guide = (
    <>
      <div className="guide-title">
        <strong>参数示意图</strong>
        <button
          type="button"
          aria-label={zoom ? '关闭示意图' : '放大示意图'}
          onClick={() => setZoom(!zoom)}
        >
          <Icon name={zoom ? 'close' : 'full'} />
        </button>
      </div>
      <Illustration field={field} onPick={pick} />
      <div className="field-note" aria-live="polite">
        <strong>{field.label}</strong>
        <b>
          {plan[key]}
          {field.range ? (key === 'angle' ? '°' : ' mm') : ''}
        </b>
        <p>{field.help}</p>
        <small>
          {direct && inactive(plan,key)
            ? '仅记录，当前设置下不参与计算'
            : direct && !field.modelOnly
            ? ['proximal','occlusal'].includes(key) ? '间距复核目标，不自动调整已有冠'
              : ['minimum','edge'].includes(key) ? '已绑定内壁时用于厚度复核及后续编辑保护'
              : ['groove','width','gingival','top'].includes(key) ? '仅作用于带边缘线的独立代型'
              : '仅记录，不改变已有冠'
            : field.modelOnly
            ? field.key === 'printer' ? '记录输出设备 · 不缩放模型' : '配套牙模 · 参与生成'
            : inactive(plan, key)
              ? '当前设置下不参与计算'
            : ['groove','width','gingival','top'].includes(key)
              ? '冠颈部干涉核查 · 有边缘线的独立代型同步开沟'
            : field.key === 'angle'
              ? '牙冠参数 · 近似过渡'
              : '牙冠参数 · 参与生成'}
          {field.range ? '　' + field.range.join(' – ') + (key === 'angle' ? '°' : ' mm') : ''}
        </small>
      </div>
    </>
  );
  return (
    <form
      className="requirements"
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        setAttempt(true);
        if (!tooth || referenceIssue) return;
        if (issue) {
          const f = fields.find((f) => issue.startsWith(f.label));
          if (f) pick(f.key);
          return;
        }
        if (!file) {
          upload();
          return;
        }
        if (!direct && !review) {
          setReview(true);
          box.current?.scrollTo(0, 0);
          return;
        }
        if (!inspecting) submit();
      }}
    >
      <div className="req-scroll" ref={box}>
        <div className="req-wrap">
          <div className="section-title">
            <h1>{review ? '预览提交' : '设计需求'}</h1>
            <div className="req-actions">
              {!direct && !review && (
                <button
                  type="button"
                  onClick={() => {
                    change({ ...defaults });
                    setModelTab(false);
                    setKey('minimum');
                  }}
                >
                  <Icon name="reset" size={15} />
                  恢复默认
                </button>
              )}
              <button type="button" onClick={() => setZoom(true)}>
                <Icon name="eye" size={17} />
                查看示意图
              </button>
            </div>
          </div>
          {referenceIssue && (
            <div className="scan-preflight" role="alert">
              <strong>未使用 scanInfo</strong>　{referenceIssue}
              <div>仍可用原始口扫生成一体牙模。联合设计请重新选择网格或附上有效病例记录。</div>
            </div>
          )}
          {(inspecting || warnings.length > 0) && (
            <div className={'scan-preflight' + (inspecting ? ' checking' : '')} role="status" data-testid="scan-preflight">
              {inspecting ? '正在检查口扫网格连通性…' : (
                <>
                  <strong>牙模预检</strong>　请在制作牙模前核对口扫。
                  {warnings.map((warning, index) => <div key={index}>{warning}</div>)}
                </>
              )}
            </div>
          )}
          {review ? (
            <div className="case-review">
              <section>
                <h2>影像文件</h2>
                <p>{file}</p>
              </section>
              {[fields.slice(6), fields.slice(0, 6)].map((items, i) => (
                <section key={i}>
                  <h2>
                    {i ? '3D 模型 · ' + plan.range : '单冠 · ' + tooth + ' 号牙　' + toothName(tooth)}
                  </h2>
                  <dl>
                    {items
                      .filter((f) => !inactive(plan, f.key))
                      .map((f) => (
                        <div key={f.key}>
                          <dt>{f.label}</dt>
                          <dd>
                            {plan[f.key]}
                            {f.range ? (f.key === 'angle' ? '°' : ' mm') : ''}
                          </dd>
                        </div>
                      ))}
                  </dl>
                </section>
              ))}
            </div>
          ) : (
            <>
              <div className="setup">
                <div className="seg">
                  {(['prep', 'crown'] as const).map((m) => (
                    <button
                      type="button"
                      key={m}
                      onClick={() => switchMode(m)}
                      className={mode === m ? 'selected' : ''}
                    >
                      {m === 'prep' ? '单冠设计' : '已有牙冠编辑'}
                    </button>
                  ))}
                </div>
                <label>
                  目标牙位
                  <select aria-label="目标牙位" value={tooth} disabled={!!fixedTooth} onChange={(e) => choose(+e.target.value)}>
                    <option value={0} disabled>
                      请选择牙号
                    </option>
                    {TOOTH_NAMES.map(([n, t]) => (
                      <option value={n} key={n}>
                        {n} · {t}
                      </option>
                    ))}
                  </select>
                </label>
                <button
                  type="button"
                  className="file-choice"
                  onClick={upload}
                  title={file || (direct ? '可同时选择一个牙冠 STL 和已配准的上下颌 PLY' : '支持上下颌 PLY 内嵌 RGB 或同名 .ply.png 纹理，可附带 .scanInfo')}
                >
                  <Icon name={file ? 'file' : 'upload'} />
                  <span>{file || (direct ? '选择牙冠文件' : '导入扫描模型')}</span>
                </button>
                  <input type="file" hidden multiple data-testid="case-folder" ref={el => {
                    if (el) el.setAttribute('webkitdirectory','');
                    folder.current = el;
                  }} onChange={e => {
                    importFolder(Array.from(e.target.files ?? []));
                    e.target.value = '';
                  }} />
                  <button type="button" className="link" disabled={pending} onClick={() => folder.current?.click()}
                    title="一次选择一个病例。自动匹配上下颌、最终牙冠及相关附件。">
                    {direct?'选择 AI 病例文件夹':'选择口扫文件夹'}
                  </button>
                  {!direct && <button type="button" className="link" disabled={pending}
                    onClick={() => folder.current?.click()} title="选择包含最终冠及上下颌的文件夹，自动进入已有牙冠编辑">导入 AI 病例</button>}
                  <button type="button" className="link" disabled={pending} onClick={() => demo()}>
                    单牙示例
                </button>
                {!direct && (
                  <button
                    type="button"
                    className="link"
                    disabled={pending}
                    title="按所选牙号生成双颌模拟扫描"
                    onClick={() => demo(true)}
                  >
                    双颌示例
                  </button>
                )}
                <a className="occlusion-demo" href="?demo=motion" target="_blank" rel="noopener"
                  title="在新页面生成 46 号示例牙冠并模拟下颌运动">
                  <Icon name="axis" size={16}/>动态咬合示例
                </a>
                <a className="occlusion-demo" href="?demo=occlusion" target="_blank" rel="noopener"
                  title="在新页面生成 16 号示例牙冠并检查咬合">
                  <Icon name="inspect" size={16}/>咬合检测示例
                </a>
              </div>
              {direct && <div className="scan-preflight" data-testid="import-policy">
                <strong>{aiSummary || '已有牙冠'}</strong>　单冠设置用于记录和复核，修改参数不会重新生成牙冠。牙模单独计算。
              </div>}
              {currentDraft && <div className="saved-crowns">
                <strong>本机草稿</strong>
                <select aria-label="本机单冠草稿" value={currentDraft.id} onChange={e=>selectDraft(e.target.value)}>
                  {drafts.map(row=><option key={row.id} value={row.id}>{row.tooth} 号牙 · {row.paired?'双颌病例':'单冠'} · {new Date(row.saved).toLocaleString('zh-CN')}</option>)}
                </select>
                <button type="button" className="link" data-testid="resume-crown" disabled={!ready||pending} onClick={()=>manageDraft(currentDraft.id)}>继续编辑</button>
                <button type="button" className="link" disabled={!ready||pending} onClick={()=>manageDraft(currentDraft.id,true)}>删除草稿</button>
                <small>{currentDraft.paired?'含原始双颌、牙冠、附件、参数与编辑记录。牙模重新计算。':'仅含牙冠、参数和保护区。'}清除浏览器数据会移除草稿。</small>
              </div>}
              {!direct && !!scanFiles?.length && <ScanPrintEntry files={scanFiles} images={scanImages}
                checks={checked?.files === scanFiles ? checked.result : undefined}
                tooth={tooth} plan={plan} pending={pending || inspecting} />}
              <div className="design-grid">
                <aside className="case-chart">
                  <div className="guide-title">
                    <strong>选择牙位</strong>
                    <small>FDI</small>
                  </div>
                  <ToothChart
                    value={tooth}
                    onChange={(n) => {
                      choose(n);
                      if (!modelTab) setKey('minimum');
                    }}
                    disabled={pending || !!fixedTooth}
                  />
                </aside>
                    <section className="plan-list">
                      <div className="plan-tabs">
                        <button
                          type="button"
                          className={!modelTab ? 'chosen' : ''}
                          onClick={() => {
                            setModelTab(false);
                            setKey('minimum');
                          }}
                        >
                          {direct ? '单冠参数' : tooth ? tooth + ' 号牙' : '单冠参数'}
                        </button>
                        <button
                          type="button"
                          className={modelTab ? 'chosen' : ''}
                          onClick={() => {
                            setModelTab(true);
                            setKey('die');
                          }}
                        >
                          3D 模型
                        </button>
                      </div>
                      <div className="plan-scroll" key={String(modelTab)}>
                        {modelTab && plan.die==='可拆卸代型' && plan.model!=='实心' && (
                          <div className="scan-preflight" role="status">
                            定位孔需要实心座面。请选择要保留的结构。
                            <div>
                              <button type="button" className="link" onClick={()=>change({...plan,model:'实心'})}>
                                保留可拆卸代型，改用实心</button>
                              <button type="button" className="link" onClick={()=>change({...plan,die:'额外代型'})}>
                                保留{plan.model}，另做额外代型</button>
                            </div>
                          </div>
                        )}
                        {modelTab && (
                          <div className="plan-builder">
                            <Icon name="cube" size={20} />
                            <span>{direct?'独立生成配套牙模':'牙冠与牙模一起生成'}<small>{direct
                              ? '一体代型不分件。实心模型不使用外壳壁厚。'
                              : '导入后可直接生成一体牙模。分割代型请选牙号，点击「下一步」。'}</small></span>
                          </div>
                        )}
                        {(modelTab
                          ? fields.slice(0, 6)
                          : [
                              'groove',
                              'width',
                              'gingival',
                              'top',
                              'process',
                              'minimum',
                              'occlusal',
                              'proximal',
                              'block',
                              'smooth',
                              'extra',
                              'cement',
                              'height',
                              'edge',
                              'angle',
                              'bur',
                            ].map((k) => fields.find((f) => f.key === k)!)
                        )
                          .filter((f) => f.key === 'bur' || (direct && f.key==='wall') || !inactive(plan, f.key))
                          .map(control)}
                      </div>
                    </section>
                    <aside className="guide">{guide}</aside>
              </div>
            </>
          )}
        </div>
      </div>
      <footer className="req-footer">
        <div className="req-wrap">
          <span className={error || issue || (attempt && !file) ? 'issue' : ''} role="status">
            {error ||
              (referenceIssue ? '本次仅可生成一体牙模，请检查病例记录。' : '') ||
              (!tooth ? toothHint : '') ||
              issue ||
              (checkingGroove ? '正在复核当前牙冠的开沟净距…' : !ready
                ? '正在加载设计核心…'
                : pending
                  ? '正在读取数据…'
                  : !file
                    ? '请选择 STL、PLY 或 OBJ 文件。可同时选择双颌 PLY、同名纹理和 scanInfo。'
                    : direct
                      ? '只有主动编辑才会改变牙冠。原始文件保留在本机。'
                      : review
                        ? hasMesh ? '只调整开沟或配套牙模会保留牙冠编辑。修改牙冠几何参数会重新生成。' :
                          '确认后定位 ' + tooth + ' 号预备体，检查边缘线后生成单冠和配套牙模。'
                        : '已选 ' + tooth + ' 号牙 · ' + toothName(tooth))}
          </span>
          {review && (
            <button type="button" className="back" disabled={checkingGroove} onClick={() => setReview(false)}>
              上一步
            </button>
          )}
          {!review && cancel && (
            <button type="button" className="back" onClick={cancel}>
              取消
            </button>
          )}
          <button type="submit" className="primary-action" disabled={!ready || pending || !tooth || !!referenceIssue || ((review || direct) && inspecting)}>
            {direct
              ? hasMesh ? '应用设置并保留牙冠' : '进入编辑'
              : !review
                ? '下一步'
                : hasMesh
                  ? '应用设计需求'
                  : '确认并定位 ' + tooth + ' 号牙'}
            <Icon name="arrow" />
          </button>
        </div>
      </footer>
      {zoom && (
        <div className="shade" onClick={() => setZoom(false)}>
          <div
            className="guide zoom"
            role="dialog"
            aria-label="参数示意图"
            onClick={(e) => e.stopPropagation()}
          >
            {guide}
          </div>
        </div>
      )}
    </form>
  );
}
