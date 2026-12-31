import { useEffect, useRef, useState } from 'react';
import { fields, inactive, type Field, type Plan } from '../lib/prescription';
import type { DraftHeader } from '../services/crownDrafts';
import type { OpenStlResult } from '../workers/worker';
import type { CaseModels } from '../features/model-builder/hooks/useCaseModels';
import { names } from '../features/model-builder/casePlan';
import { printStructure } from '../features/model-builder/format';
import { Illustration } from './Requirements';
import { LOWER_ORDER, UPPER_ORDER, toothName } from './ToothChart';
import { Icon } from './Icon';

export type LocalCase = { id:string; name:string; tooth:number; opened:number; status:string };

function time(stamp:number) {
  return new Date(stamp).toLocaleString('sv-SE', {hour12:false});
}

// Small orthographic thumbnail of the actual active scan. Only the visible
// session has a mesh in memory. Listing saved crowns reads their headers only.
function ScanThumbnail({mesh}:{mesh:OpenStlResult}) {
  const ref=useRef<HTMLCanvasElement>(null);
  useEffect(()=>{
    const ctx=ref.current?.getContext('2d');
    if (!ctx) return;
    const {positions:p,normals:n,bounds:[x,y,z,X,Y,Z]}=mesh;
    const {width:w,height:h}=ctx.canvas;
    const scale=Math.min((w-5)/Math.max(X-x,1),(h-5)/Math.max(Z-z+(Y-y)*.17,1));
    const pixels=ctx.createImageData(w,h);
    const depth=new Float32Array(w*h).fill(-Infinity);
    const step=3*Math.max(1,Math.ceil(p.length/270000));
    for(let i=0;i<p.length;i+=step) {
      const u=Math.round(w/2+(p[i]-(X+x)/2)*scale);
      const v=Math.round(h/2-(p[i+2]-(Z+z)/2+.17*(p[i+1]-(Y+y)/2))*scale);
      const d=.17*p[i+2]-p[i+1];
      const light=133+90*Math.abs(.25*n[i]-.84*n[i+1]+.48*n[i+2]);
      for(const j of [u+v*w,u+v*w+1,u+(v+1)*w,u+(v+1)*w+1]) {
        if(d<=depth[j]) continue;
        depth[j]=d;
        pixels.data[j*4]=light;
        pixels.data[j*4+1]=light+5;
        pixels.data[j*4+2]=light+12;
        pixels.data[j*4+3]=255;
      }
    }
    ctx.putImageData(pixels,0,0);
  },[mesh]);
  return <canvas width={116} height={80} ref={ref} aria-hidden="true"/>;
}

export function CaseRail({current,mesh,drafts,locked,settings,active,resume}:{
  current:LocalCase; mesh:OpenStlResult; drafts:DraftHeader[]; locked:boolean;
  settings:()=>void; active:()=>void; resume:(id:string)=>void;
}) {
  const [query,setQuery]=useState('');
  const [expanded,setExpanded]=useState(false);
  const matches=(s:string)=>s.toLowerCase().includes(query.trim().toLowerCase());
  const show=matches([current.id,current.name,current.tooth,current.status].join(' '));
  const others=drafts.filter(d=>d.id!==current.id && matches(d.tooth+' 号牙冠 本机草稿 '+time(d.saved)+' '+d.id));
  return <>
    <button className="case-list-toggle" aria-label="本机案例" aria-expanded={expanded}
      onClick={()=>setExpanded(!expanded)}><Icon name="layers"/></button>
    {expanded && <button className="case-list-shade" aria-label="收起本机案例" onClick={()=>setExpanded(false)}/>}
    <aside className={'case-rail'+(expanded?' is-open':'')} aria-label="本机案例列表"
      onKeyDown={e=>{if(e.key==='Escape')setExpanded(false)}}>
      <button onClick={settings} disabled={locked}><Icon name="undo" size={17}/>返回设计需求</button>
      <label><Icon name="inspect" size={16}/><input type="search" aria-label="搜索案例" placeholder="案例名称或牙号"
        value={query} onChange={e=>setQuery(e.target.value)}/></label>
      <div className="case-list">
        {show && <button className="local-case" aria-current="true" title={current.name} disabled={locked}
          onClick={()=>{setExpanded(false); active()}}>
          <ScanThumbnail mesh={mesh}/>
          <span><strong>{current.name}</strong><small>{current.status}</small></span>
        </button>}
        {others.map(d=><button className="local-case" key={d.id} disabled={locked}
          title={'打开单冠草稿 · '+time(d.saved)} onClick={()=>{setExpanded(false);resume(d.id)}}>
          <Icon name="tooth" size={32}/>
          <span><strong>{d.tooth} 号牙冠</strong><time>{time(d.saved).slice(0,16)}</time><small>本机草稿</small></span>
        </button>)}
        {!show && !others.length && <p className="hint">没有匹配的本机案例</p>}
      </div>
    </aside>
  </>;
}

const toothShapes = [
  'M5 40L6 24Q9 1 12 1T18 24L19 40Q12 43 5 40Z',
  'M6 39L7 24Q10 4 12 4T17 24L18 39Q12 41 6 39Z',
  'M12 43Q3 39 5 30L9 6Q12 -4 15 6L19 30Q21 39 12 43Z',
  'M5 38Q2 32 6 23L8 6Q10 1 12 16Q15 3 16 7L18 23Q22 34 18 38L12 41Z',
  'M4 38Q2 31 6 24L9 8Q12 -1 15 8L18 24Q22 31 19 38L12 40Z',
  'M3 38Q0 32 4 23L4 8Q5 2 8 12L10 17Q12 -3 14 12L15 17Q20 0 20 11L19 24Q24 37 18 40L12 38L7 40Z',
  'M4 38Q0 35 4 23L5 10Q6 4 9 13L11 18Q11 8 13 10L15 17Q20 0 19 14L19 24Q23 33 18 38L12 37L7 39Z',
  'M5 38Q2 33 5 25L6 10Q8 7 11 16L12 19Q15 6 17 15L19 26Q23 32 18 38L12 37Z',
];

function Fdi({tooth}:{tooth:number}) {
  return <div className="case-fdi" role="img" aria-label={'目标牙位 '+tooth+' 号牙 '+toothName(tooth)}>
    <div>目标牙位<strong>FDI 标记法</strong></div>
    {[UPPER_ORDER,LOWER_ORDER].map((row,j)=><div className="case-fdi-row" key={j}>
      {row.map((code,i)=><span key={code} data-selected={code===tooth} title={toothName(code)}>
        <svg viewBox="0 0 24 44" fill="currentColor" aria-hidden="true">
          <g transform={'translate('+(i<8?24:0)+' '+(j?44:0)+') scale('+(i<8?-1:1)+' '+(j?-1:1)+')'}>
            <path d={toothShapes[code%10-1]}/>
            <path d="M4 26Q12 23 20 26" fill="none" stroke="white" opacity=".78"/>
          </g>
        </svg>{code}
      </span>)}
    </div>)}
  </div>;
}

function Identified({label,value}:{label:string;value:string}) {
  const [feedback,setFeedback]=useState('');
  useEffect(()=>{
    if(!feedback) return;
    const id=window.setTimeout(()=>setFeedback(''),2000);
    return ()=>window.clearTimeout(id);
  },[feedback]);
  async function copy() {
    try { await navigator.clipboard.writeText(value); setFeedback('已复制') }
    catch { setFeedback('请手动复制') }
  }
  return <div><dt>{label}</dt><dd className="case-id">
    <span title={value}>{value}</span>
    <button aria-label={'复制'+label} title={'复制'+label} onClick={copy}>
      <svg viewBox="0 0 20 20" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true">
        <rect x="3" y="6" width="10" height="11" rx="1"/><path d="M7 3h10v11"/>
      </svg>
    </button>
    {feedback && <small role="status">{feedback}</small>}
  </dd></div>;
}

function valueOf(plan:Plan, f:Field) {
  const raw=plan[f.key]?.trim();
  if (!raw || (f.range && !Number.isFinite(+raw))) return '未填写';
  if (!f.range) return raw;
  if (f.key==='angle') return raw+'°';
  return (+raw===+Number(raw).toFixed(2) ? Number(raw).toFixed(2) : raw)+' mm';
}

function PlanCard({model,plan,tooth,direct,adjust,locked}:{
  model:boolean; plan:Plan; tooth:number; direct:boolean; adjust?:(model:boolean)=>void; locked:boolean
}) {
  return <section className="case-plan" data-testid={model?'case-model-plan':'case-crown-plan'}>
    <div className="case-plan-heading">
      <h3>{model ? '【3D模型】 '+plan.range : '【单冠】 '+tooth}</h3>
      {adjust && <button type="button" disabled={locked} onClick={()=>adjust(model)}>
        <Icon name="edit" size={15}/>{model?'调整牙模参数':'调整单冠参数'}
      </button>}
    </div>
    <dl>
      {fields.filter(f=>!!f.modelOnly===model).map(f=>{
        const off=inactive(plan,f.key);
        return <div key={f.key} data-field={f.key} title={f.help}>
          <dt>{f.label}</dt>
          <dd>{off && f.key!=='bur' && !(direct&&f.key==='wall') ? '不适用' : valueOf(plan,f)}
            {off && direct && f.key==='wall' && <small>仅记录</small>}
            {off && f.key==='bur' && <small>未启用</small>}
          </dd>
        </div>;
      })}
    </dl>
  </section>;
}

function Guide({plan}:{plan:Plan}) {
  const dialog=useRef<HTMLDialogElement>(null);
  const [key,setKey]=useState<keyof Plan>('minimum');
  const field=fields.find(f=>f.key===key)!;
  return <>
    <button onClick={()=>dialog.current?.showModal()}><Icon name="eye" size={16}/>查看示意图</button>
    <dialog className="case-guide" aria-label="设计参数示意图" ref={dialog}>
      <div className="guide-title">
        <select aria-label="示意参数" value={key} onChange={e=>setKey(e.target.value as keyof Plan)}>
          {fields.map(f=><option key={f.key} value={f.key}>{f.label}</option>)}
        </select>
        <strong>{inactive(plan,key)?'未启用':valueOf(plan,field)}</strong>
        <button aria-label="关闭示意图" onClick={()=>dialog.current?.close()}><Icon name="close"/></button>
      </div>
      <Illustration field={field} onPick={setKey}/>
      <p>{field.help}</p>
    </dialog>
  </>;
}

// Read only the current validated output, including any fallback. The request
// above remains unchanged when one jaw has been manually adjusted or rejected.
function ArchResults({models}:{models:CaseModels}) {
  if(!models.issue && !models.parts.length) return null;
  return <section className="case-built" data-testid="case-model-results">
    <h2>牙模生成结果</h2>
    {models.issue && <p role="alert">{models.issue}</p>}
    {models.parts.map(({arch,job})=>{
      const valid=job.valid;
      const mode=valid?.settings.finish.mode;
      const structure=valid && printStructure(valid.report);
      return <div key={arch}>
        <strong>{names[arch]}</strong>
        {job.error || job.busy || !valid ? <span>{job.error || job.busy || '待计算'}</span> : <>
          <span>{mode==='honeycomb'?'贯穿蜂窝':mode==='hollow'?'空心':'实心'}
            {structure && ' · '+structure}
            {valid.die ? (mode==='die'?' · 可拆卸代型':' · 额外代型') : ' · 一体牙模'}
          </span>
          <span>{valid.report.size.map(n=>n.toFixed(2)).join(' × ')} mm</span>
          {(valid.report.baseNotice || valid.report.dieError) && <p role="status">{valid.report.baseNotice || valid.report.dieError}</p>}
        </>}
      </div>;
    })}
  </section>;
}

export function CaseDetails({current,models,plan,direct,paired,fullArch,size,triangles,locked,results,error,adjust}:{
  current:LocalCase; models:CaseModels; plan:Plan; direct:boolean; paired:boolean; fullArch:boolean;
  size:string; triangles:number; locked:boolean; results:()=>void; error:string|null;
  adjust?:(model:boolean)=>void;
}) {
  return <main className="case-details" data-testid="case-details" aria-label="案例详情" tabIndex={0}>
    <div className="case-summary">
      <Fdi tooth={current.tooth}/>
      <dl>
        <Identified label="案例编号" value={current.id}/>
        <Identified label="案例名称" value={current.name}/>
        <div><dt>设计产品</dt><dd>{paired||(!direct && fullArch)?'单冠与牙模':'单冠'}</dd></div>
        <div><dt>目标牙位</dt><dd>{current.tooth} · {toothName(current.tooth)}</dd></div>
        <div><dt>设计类型</dt><dd>{direct?'已有牙冠编辑':'单冠修复'}</dd></div>
        <div><dt>案例状态</dt><dd>{current.status}</dd></div>
        <div><dt>载入时间</dt><dd>{time(current.opened)}</dd></div>
        <div><dt>原始网格</dt><dd>{triangles.toLocaleString()} 面</dd></div>
        <div><dt>原始尺寸</dt><dd>{size} mm</dd></div>
        <div><dt>几何信息</dt><dd><button disabled={locked} onClick={results}>查看设计结果<Icon name="next" size={13}/></button></dd></div>
      </dl>
    </div>
    {error && <p role="alert">{error}</p>}
    <div className="case-section-heading"><h2>设计需求</h2><Guide plan={plan}/></div>
    {direct && <p className="case-source-note">可按病例调整以下设置。修改参数会保留已有牙冠及雕刻结果。</p>}
    <PlanCard model direct={direct} plan={plan} tooth={current.tooth} adjust={adjust} locked={locked}/>
    <PlanCard model={false} direct={direct} plan={plan} tooth={current.tooth} adjust={adjust} locked={locked}/>
    <ArchResults models={models}/>
  </main>;
}
