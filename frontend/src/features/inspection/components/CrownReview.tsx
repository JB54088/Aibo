import {useEffect, useMemo, useState} from 'react';
import {excursions, type Excursion, type Guidance} from '../jawMotion';
import type {CoreClient} from '../../../services/coreClient';
import type {CrownReview,Feature,RimSuggestion} from '../crownReview';
import {classifyReview,flankDistance} from '../crownQuality';
import type {LiveOverlay} from '../liveContacts';
import {targetRows, type FitView, type Movement, type Targets} from '../refitComparison';
import {Stepper} from '../../../components/Workbench';
import '../styles/review.css';

type Input = {client:CoreClient|null; positions?:Float32Array; tooth:number; minimum:number;
  proximal:number; occlusal:number; opposing?:number; guidance:Guidance; full:boolean;
  busy:boolean; sources:unknown};

export function useCrownReview(input:Input) {
  const {client,positions,tooth,minimum,proximal,occlusal,opposing,guidance,full,busy,sources}=input;
  const [retry,setRetry]=useState(0);
  // Object identity prevents a late response from crossing an edit, case or parameter change.
  const key=useMemo(()=>({positions,tooth,minimum,proximal,occlusal,opposing,guidance,sources,retry}),
    [positions,tooth,minimum,proximal,occlusal,opposing,guidance,sources,retry]);
  const [state,setState]=useState<{key:typeof key; value?:CrownReview;error?:string;full:boolean}>();
  const current=state?.key===key && (!full||state.full) ? state : undefined;
  useEffect(()=>{
    if(!client||!positions||busy||current)return;
    let cancelled=false;
    const timer=window.setTimeout(async()=>{
      try{
        const value=await client.call<CrownReview>('crown_review',
          {tooth,minimum,proximal,occlusal,opposing,guidance,full});
        if(value.vertices*3!==positions.length)throw Error('网格已更新，请重新检测');
        if(!cancelled)setState({key,value,full});
      }catch(e){if(!cancelled)setState({key,error:e instanceof Error?e.message:String(e),full})}
    },full?0:180);
    return ()=>{cancelled=true;window.clearTimeout(timer)};
  },[key,client,busy,full,current]);
  return {review:busy?undefined:current?.value,error:current?.error,recheck:()=>setRetry(n=>n+1)};
}

export const mm=(d:number|null|undefined)=>d==null||!Number.isFinite(d)?'未测':d.toFixed(3)+' mm';

export function CrownFindings({report:r}:{report:CrownReview}){
  const {level,title,findings,pending}=classifyReview(r);
  const other=r.issues.filter(s=>!pending.includes(s)&&!findings.includes(s));
  const rest=[...findings.slice(2),...other];
  return <div className="crown-findings" data-testid="crown-quality" data-level={level}>
    <b>{title}</b>
    {findings.slice(0,2).map(s=><div key={s}>{s}</div>)}
    {pending.length>0&&<small>{pending.join(' · ')}</small>}
    {rest.length>0&&<details><summary>其余复核项（{rest.length}）</summary>
      {rest.map(s=><div key={s}>{s}</div>)}</details>}
  </div>;
}

export function FitComparison({report,targets,dirty,view,select,move,transferred,error}:{
  report?:CrownReview;targets:Targets;dirty:boolean;view:FitView|null;select:(view:FitView|null)=>void;
  move?:Movement|null;transferred?:boolean;error?:string;
}){
  const rows=targetRows(report,targets);
  const toggle=(key:FitView)=>select(key===view?null:key);
  return <div className="review fit-compare" data-testid="fit-comparison">
    <small>当前冠三维测距 · mm{dirty?' · 目标待应用':''}</small>
    {report?.opposingEstimate ? <small>开放扫描面局部估计，需复核。对颌有效 {report.opposingEstimate.valid}/{report.opposingEstimate.total} 点。</small>
      : !!report?.flanks?.length && <small>近中、远中为局部分割估计，需复核。</small>}
    <div className="fit-columns"><span>位置</span><span>目标</span><span>实测</span><span>差值</span></div>
    {rows.map(({key,name,target,measured,delta,limit})=>
      <button key={key} type="button" className="fit-columns" disabled={measured===null}
        aria-pressed={view===key} onClick={()=>toggle(key)} aria-label={name+'距离色图'}>
        <span>{name}</span><span>{target.toFixed(3)}</span><span>{limit!==null?'≤'+limit.toFixed(3):measured?.toFixed(3)??'未测'}</span>
        <span>{delta===null?'—':Math.abs(delta)<.0005?'0.000':(delta>0?'+':'')+delta.toFixed(3)}</span>
      </button>)}
    {error?<small>{error}</small>:!report?<small>等待当前网格复测</small>:
      view && view!=='movement'?<div className="contact-key"><span>偏紧</span><span>目标 ±0.02</span><span>偏松</span></div>:
      <small>点选测量行查看色图。差值为实测减目标。</small>}
    {move && <>
      <button className="line-action" data-testid="movement-map" aria-pressed={view==='movement'}
        onClick={()=>toggle('movement')}>重算前后外冠位移 · 最大 {mm(move.max)}</button>
      {view==='movement' && <small className="movement-legend">蓝色为零，黄色为最大值 · {move.count.toLocaleString()} 点 ≥ 0.001 mm</small>}
    </>}
    {move===null && <small>外冠网格对应关系变化，无法逐点比较。</small>}
    {transferred && <small role="status">已迁移雕刻，可作为一步撤销。</small>}
  </div>;
}

export function ContactPanel({report,error,side,change,recheck,adapt,disabled,status,preview,showFlank,toggleFlank}:{
  report?:CrownReview;error?:string;side:'mesial'|'distal';change:(side:'mesial'|'distal')=>void;
  preview?:LiveOverlay;
  showFlank:boolean;toggleFlank?:()=>void;
  recheck:()=>void;adapt?:()=>void;disabled:boolean;status:string|null
}) {
  const item=report?.[side];
  const local=report?.flanks?.find(f=>f.side===side);
  return <div className="inspect-body review">
    <div className="mode-row">{(['mesial','distal'] as const).map(s=>
      <button key={s} onClick={()=>change(s)} aria-pressed={s===side}>{s==='mesial'?'近中':'远中'}<br/>
        <strong>{flankDistance(report,s,preview?.request.side===s?preview.min:undefined)}</strong></button>)}</div>
    {local&&<div className="review survey-panel" data-testid="flank-evidence">
      <b>{local.source==='segment' ? `${local.tooth} 号分牙` : '连续牙弓'} · {local.confidence==='supported'?'局部估计':local.confidence==='limited'?'证据有限':'无法分割'}</b>
      <small>{local.faces} 面 · {local.area.toFixed(2)} mm² · {local.reason}</small>
      {local.crossings!=null&&<small>与候选扫描面相交或接触的冠面 {local.crossings} 个，其中未分型组织 {local.unclassifiedCrossings??0} 个。</small>}
      {toggleFlank&&<button className="line-action" data-testid="flank-map" aria-pressed={showFlank}
        onClick={toggleFlank}>{showFlank?'隐藏':'查看'}邻面分区（青色）</button>}
    </div>}
    {preview?<><p role="status">{preview.valid?'顶点距离预览，松开后复测接触面':'未测得有效距离，松开后重新检测'}</p>
      <div className="contact-key"><span>偏紧</span><span>目标 ±0.02</span><span>偏松</span></div></>:
      !report?<p role="status">{error||'正在复测当前牙冠…'}</p>:item?<><div className="map-label">
      <span>目标 {mm(report.target.proximal)}</span><span>相交约 {item.area.toFixed(2)} mm²</span></div>
      <div className="contact-key"><span>偏紧</span><span>目标 ±0.02</span><span>偏松</span></div>
      <small>{local?'局部法向估计，负值提示可能重叠。未测区域不着色。':'三维有符号距离，负值表示相交。远处不着色。'}悬停查看顶点值。</small></>:
      <p className="hint">{side==='distal'&&report.tooth%10===8?'末端牙无远中邻牙':'缺少可靠的邻牙分片，无法量化这一侧。'}</p>}
    {adapt && <button className="line-action" disabled={disabled||!!local||!(report?.mesial||report?.distal)}
      onClick={adapt}>按设计目标适配当前冠</button>}
    <small>{local||!adapt?'开放邻面仅用于测距复核，不据此自动切削。':'按已识别的邻牙和对颌局部调整，保护内壁，可撤销。'}</small>
    <button className="line-action" onClick={recheck} disabled={disabled}>重新检测邻接</button>
    {status&&<p role="status">{status}</p>}
  </div>;
}

const labels:Record<string,string>={
  mesiobuccal:'近中颊尖', distobuccal:'远中颊尖', mesiolingual:'近中舌尖', distolingual:'远中舌尖',
  cusp:'牙尖', buccal:'颊尖', lingual:'舌尖', distal:'远中尖', fossa:'中央窝',
  incisal_mesial:'近中切角', incisal_distal:'远中切角', mesial_contact:'近中接触区',
  distal_contact:'远中接触区', facial_contour:'颊唇侧轮廓', lingual_contour:'舌侧轮廓'
};
export function AnatomyPanel({features,disabled,status,index,setIndex,apply}:{
  features:Feature[];disabled:boolean;status:string|null; index:number; setIndex:(i:number)=>void;
  apply:(radius:number,amount:number)=>void
}){
  const [radius,setRadius]=useState(2);
  const [amount,setAmount]=useState(0.10);
  const f=features[index];
  if(!f)return <p className="hint">当前网格无法可靠定位解剖标志，请先撤销通道或重新生成。</p>;
  return <div className="inspect-body review">
    <div className="feature-grid">{features.map((item,i)=><button type="button" key={i}
       disabled={disabled} aria-pressed={i===index} onClick={()=>setIndex(i)}>{labels[item.name]??item.name}</button>)}</div>
    <Stepper label="表面半径" min={0.5} max={5} step={0.25} value={radius} change={setRadius}/>
    <Stepper label="每次位移" min={0.01} max={0.5} step={0.05} value={amount} change={setAmount}/>
    <div className="mode-row"><button disabled={disabled} onClick={()=>apply(radius,-amount)}>
      {f.name==='fossa'?'加深':f.axial?'降低':'内收'}</button>
      <button disabled={disabled} onClick={()=>apply(radius,amount)}>{f.name==='fossa'?'填浅':f.axial?'抬高':'外扩'}</button></div>
    <small>沿牙冠表面衰减，保护其他标志点、内壁和边缘。受壁厚限制时实际位移会减小。</small>
    {status&&<p role="status">{status}</p>}
  </div>;
}

export function RimPanel({proposal,limit,status,blocked,disabled,run}:{
  proposal?:RimSuggestion;limit?:number;status?:string;blocked:boolean;disabled:boolean;run:(maxTiltDeg:number,axis?:number[])=>void;
}){
  const [maxTilt,setMaxTilt]=useState(limit??15);
  return <div className="review survey-panel" data-testid="rim-panel">
    <b>固定颈缘 · 就位方向优化</b>
    {blocked?<small>为保留编辑，请先保存草稿，再在未编辑的基准冠上搜索。</small>:<>
      <label className="map-label">最大偏转
        <select aria-label="最大偏转" disabled={disabled} value={maxTilt} onChange={e=>setMaxTilt(+e.target.value)}>
          {[.5,1,2,3,5,10,15].map(n=><option key={n} value={n}>{n}°</option>)}
        </select>
      </label>
      <button className="line-action" data-testid="rim-search" disabled={disabled}
        onClick={()=>run(maxTilt)}>搜索可行方向</button>
      {proposal&&limit===maxTilt&&<>
        <small>已检查 {proposal.tested} 个方向。{proposal.message}</small>
        {proposal.axis&&<>
          <small>偏转 {proposal.tilt.toFixed(2)}° · 预计颈缘净余量 {mm(proposal.before)} → {mm(proposal.after)}
          <br/>边缘悬突 {mm(proposal.marginDepth)} · 以重建复测为准</small>
          {proposal.after!=null&&proposal.after<-.0005&&<small className="negative">仍有干涉，需继续复核。</small>}
          <button className="line-action" data-testid="rim-apply" disabled={disabled}
            onClick={()=>run(maxTilt,proposal.axis!)}>应用方向并重建复核</button>
        </>}
      </>}
    </>}
    {status&&<small role="status">{status}</small>}
  </div>;
}

export function ReviewPanel({r,error,retry,showShadow,toggleShadow,motion,toggleMotion,rimPanel}:{
  r?:CrownReview;error?:string;retry:()=>void;showShadow:boolean;toggleShadow:()=>void;
  motion?:Excursion;toggleMotion:(value:Excursion)=>void;rimPanel?:React.ReactNode;
}) {
  if(!r?.complete)return <div className="review" role="status">{error||'正在检查当前网格、壁厚、邻接与咬合…'}
    {error&&<button className="line-action" onClick={retry}>重新复核</button>}</div>;
  const w=r.wall!,s=r.staticGap,g=r.guidance;
  return <div className="review" data-testid="export-review">
    <strong>导出复核 · 版本 {r.revision}</strong>
    <div className="map-label"><span>最低厚度</span><b>{mm(w.min)}</b></div>
    <small>{w.zoned?'按边缘过渡及局部下限':'独立冠法线测厚'} · 低于要求 {w.failed} 点 · 有效 {w.valid}/{w.total}</small>
    <div className="map-label"><span>近中 / 远中{r.flanks?.length?'（估计）':''}</span><span>{flankDistance(r,'mesial')} / {flankDistance(r,'distal')}</span></div>
    {r.shadow && <><div className="map-label"><span>就位道采样净余量</span>
      <b>{mm(r.shadow.minimum!=null&&Math.abs(r.shadow.minimum)<.0005?0:r.shadow.minimum)}</b></div>
      <small>{r.shadow.local?'局部估计':'邻牙分片'} · 覆盖 {r.shadow.sides} 侧 · 负值表示超出邻间距目标</small>
      {r.shadow.rim!=null&&r.shadow.rim<-.0005&&
        <small className="negative">固定颈缘超出目标 {mm(-r.shadow.rim)}，请检查边缘线与就位方向。</small>}
      {r.shadowValues && <button className="line-action" data-testid="shadow-map" aria-pressed={showShadow}
        onClick={toggleShadow}>{showShadow?'隐藏':'查看'}就位道余量色图</button>}
      {showShadow&&<small>红色为干涉，青色为已测区域，原色为未测区域。紫色标出最小余量附近。<br/>
        XYZ · {r.shadow.point?.map(x=>x.toFixed(3)).join(' / ')} mm</small>}</>}
    {rimPanel}
    <div className="map-label"><span>对颌三维距离{r.opposingEstimate?'（估计）':''}</span><span>{r.opposingEstimate?.overRange?'≤'+mm(-r.opposingEstimate.limit):mm(r.antagonist)}</span></div>
    {r.opposingEstimate && <small>有效覆盖 {r.opposingEstimate.valid}/{r.opposingEstimate.total} 点。开放扫描面需人工复核。</small>}
    {r.antagonistCrossings!=null&&<small>与对颌相交或接触的冠面 {r.antagonistCrossings} 个</small>}
    <div className="map-label"><span>静态 Z 向间隙</span><span>{mm(s?.min)}</span></div>
    {s&&<small>静态覆盖 {s.valid}/{s.total}</small>}
    {g&&<small>模拟引导角 {g.angle}° · 抬高 {g.lift} mm{g.reverse?' · 已反向':''}</small>}
    {r.paths?.map(p=><div key={p.motion}><button className="line-action map-label" data-testid={'motion-map-'+p.motion}
      aria-pressed={motion===p.motion} onClick={()=>toggleMotion(p.motion)} disabled={p.min===null}>
      <span>{excursions[p.motion].label} {p.at?.toFixed(2)} mm</span>
      <b className={p.negatives?'negative':''}>{mm(p.min)}{p.negatives?' · '+p.negatives+' 点':''}</b></button>
      {motion===p.motion&&<small>全程 {p.samples} 个位置，共 {p.affected} 点出现负间隙。红色为干涉，橙色为 0 至 0.05 mm，青色更远，原色为投影不全或未测。
        <br/>最小间隙点 XYZ · {p.point?.map(x=>x.toFixed(3)).join(' / ')} mm
        {p.incompleteAtWorst&&p.negatives>0&&<b className="negative"> 此点在部分运动位置缺少投影，自动减量已锁定。</b>}</small>}
      {p.offAxis&&<small>行程 {p.offAxis.worstAt.toFixed(2)} mm 时缺少 {p.offAxis.missing}/{p.offAxis.total} 点投影。
        未投影点全程最近三维距离 {mm(p.offAxis.nearest)}（无符号）。
        {p.offAxis.measured<p.offAxis.samples&&'部分测点缺少三维读数。'}</small>}
    </div>)}
    {r.issues.length>0?<><CrownFindings report={r}/><p className="warn-box" role="status">{r.selfIntersection||!r.closed?
      '请撤销或修复后重新复核，当前网格无法导出。':'仅导出待复核草稿。'}</p></>:
      <p className="hint">自动检查完成，请人工确认。</p>}
    <button className="line-action" onClick={retry}>重新复核</button>
  </div>;
}
