import { useEffect, useMemo, useRef, useState } from 'react';
import { Icon } from '../../../components/Icon';
import { Stepper } from '../../../components/Workbench';
import { occlusionMap } from '../occlusion';
import { excursions, initialGuidance, mergeMinimum, steps, type Excursion, type Frame } from '../jawMotion';
import { jawIndices, jawScene, type JawCase, type ViewAngle } from '../../../viewer/jawScene';
import '../styles/motion.css';

const modes=Object.keys(excursions) as Excursion[];
const views={front:'正面',side:'侧面',close:'牙位特写'};
type Viewer=ReturnType<typeof jawScene>;
type Props={model:JawCase; threshold:number; back:()=>void; overview:()=>void; download:()=>void;
  guidance:typeof initialGuidance; onGuidance:(next:typeof initialGuidance)=>void};

export default function JawSimulator(props:Props) {
  // The simulator owns a read-only snapshot for the duration of this session.
  const [data]=useState(props.model);
  const [motion,setMotion]=useState<Excursion>(data.sample && data.tooth===46?'forward':'open');
  const {guidance,onGuidance:setGuidance}=props;
  const [threshold,setThreshold]=useState(Math.min(2,Math.max(0.01,props.threshold)));
  const [angle,setAngle]=useState<ViewAngle>('front');
  const [playing,setPlaying]=useState(true);
  const [speed,setSpeed]=useState(1);
  const [step,setStep]=useState(0);
  const [all,setAll]=useState(false);
  const [enlarged,setEnlarged]=useState(false);
  const [error,setError]=useState('');
  const [hit,setHit]=useState<ReturnType<Viewer['pick']>>(null);
  const scene=useRef<Viewer|null>(null);
  const main=useRef<HTMLCanvasElement>(null), detail=useRef<HTMLCanvasElement>(null);
  const marker=useRef<HTMLElement>(null);
  const worker=useRef<Worker|null>(null);
  const serial=useRef(0), direction=useRef(1);
  const [frames,setFrames]=useState<Frame[]>([]);
  const ready=frames.length===steps+1;
  const path=excursions[motion];
  const distance=(i:number)=>i*path.mm/steps;
  const current=frames[step];
  const limit=Math.max(2.2,threshold+0.5);

  useEffect(()=>{
    try {
      scene.current=jawScene(main.current!,detail.current!,marker.current!,data);
      const w=new Worker(new URL('../../../workers/jawWorker.ts',import.meta.url),{type:'module'});
      worker.current=w;
      w.onerror=()=>setError('运动计算失败，请返回检查模型后重试。');
      w.onmessage=({data:reply}:{data:{id:number;frame:Frame;error?:string}})=>{
        if(reply.id!==serial.current) return;
        if(reply.error) {setError(reply.error);return}
        setFrames(old=>[...old,reply.frame]);
      };
    } catch(e) {setError(String(e))}
    return ()=>{
      worker.current?.terminate();
      worker.current=null;
      serial.current=0;
      scene.current?.dispose();
      scene.current=null;
    };
  },[data]);

  useEffect(()=>{
    scene.current?.frame(angle,guidance.reverse);
  },[angle,guidance.reverse]);

  useEffect(()=>{
    if(!worker.current) return;
    const id=++serial.current;
    setFrames([]);
    setStep(0);
    setAll(false);
    direction.current=1;
    const query={motion,guidance,lowerBounds:data.lowerBounds};
    if(id===1) {
      // Only copies cross the worker boundary. Never transfer an editor buffer.
      const triangles=jawIndices(data,data.upper).slice();
      const points=data.crown.positions.slice(3*data.outerOffset);
      worker.current.postMessage({id,query,surface:{triangles,points,xyz:data.scan.positions,upper:data.upper}},
        [triangles.buffer,points.buffer]);
    } else worker.current.postMessage({id,query});
  },[motion,guidance,data]);

  useEffect(()=>{
    if(!playing || !ready || error) return;
    let last=performance.now(),raf=0;
    const interval=1000/(20*speed);
    const tick=(time:number)=>{
      if(time-last>=interval){
        const n=Math.min(4,Math.floor((time-last)/interval));
        last=time-(time-last)%interval;
        const sign=direction.current;
        setStep(i=>Math.max(0,Math.min(steps,i+sign*n)));
      }
      raf=requestAnimationFrame(tick);
    };
    raf=requestAnimationFrame(tick);
    return ()=>cancelAnimationFrame(raf);
  },[playing,ready,speed,error]);
  useEffect(()=>{
    if(step===0) direction.current=1;
    if(step===steps) direction.current=-1;
  },[step]);

  const worst=useMemo(()=>{
    if(!ready) return null;
    const values=frames[0].values.slice();
    let closest:Frame|undefined, incomplete:Frame|undefined, missing=0;
    for(const f of frames){
      mergeMinimum(values,f.values);
      if(f.minimum!==null && f.minimum<(closest?.minimum??Infinity)) closest=f;
      let count=0;
      for(const gap of f.values) if(!Number.isFinite(gap)) count++;
      if(count>missing){missing=count; incomplete=f}
    }
    return {values,closest,incomplete,missing};
  },[frames,ready]);
  const gaps=all && worst ? worst.values : current?.values;
  const measure=useMemo(()=>{
    if(!gaps) return null;
    const raw=new Float32Array(data.crown.positions.length/3).fill(NaN);
    raw.set(gaps,data.outerOffset);
    let negative=0;
    for(const v of gaps) if(v<0) negative++;
    const map=occlusionMap(raw,threshold,false,limit);
    // Keep an unmeasured point distinct from positive clearance outside
    // the colour scale. Do not colour the lining or invent a signed value.
    for(let i=0;i<gaps.length;i++) if(!Number.isFinite(gaps[i])){
      map.colors.set([0.58,0.12,0.85],3*(i+data.outerOffset));
    }
    const closest=map.near && map.min!==null ? raw.indexOf(map.min) : -1;
    return {...map,raw,negative,closest};
  },[data,gaps,threshold,limit]);
  useEffect(()=>{
    if(current && measure) scene.current?.update(current.pose,measure.colors,measure.closest);
  },[current,measure]);
  const hover=hit && measure ? hit.w.x*measure.raw[hit.a]+hit.w.y*measure.raw[hit.b]+hit.w.z*measure.raw[hit.c] : NaN;
  function seek(i:number) {
    setPlaying(false); setStep(Math.min(steps,Math.max(0,i)));
  }
  function reset(){
    seek(0);setAll(false);setGuidance(initialGuidance);setAngle('front');
    scene.current?.frame('front',false);
  }

  return <div className={'simulator'+(enlarged?' large-map':'')}>
    <header className="sim-header">
      <button onClick={props.overview}><Icon name="back" size={16}/>工作台</button>
      <h1>动态咬合</h1><span className="sim-tag">{data.tooth} 号单冠</span>
      <small>参数模拟 · 非患者实测轨迹</small>
      <button onClick={props.download} className="sim-export" title="下载原始设计，运动不写入牙冠"><Icon name="download" size={15}/>下载牙冠</button>
      <button className="sim-primary" onClick={props.back}>返回冠编辑</button>
    </header>
    <div className="sim-body">
      <div className="sim-work">
        <section className="sim-stage" aria-label="上下颌运动视图">
          <canvas ref={main} aria-label="上下颌三维模型"/>
          <div className="sim-switch sim-views">
            {(Object.keys(views) as ViewAngle[]).map(k=><button key={k} aria-pressed={angle===k}
              onClick={()=>{setAngle(k);scene.current?.frame(k,guidance.reverse)}}>{views[k]}</button>)}
          </div>
          <div className="sim-meta">{data.sample?'双颌示例':'双颌扫描'} · 下颌运动</div>
          {guidance.lift!==0 && <span className="sim-offset">试验抬高 +{guidance.lift.toFixed(2)} mm</span>}
          {(!ready || error) && <div className="sim-loading" role="status">{error || '正在计算运动路径 '+frames.length+' / '+(steps+1)}</div>}
          <span className="sim-tip">左键翻转 · 滚轮缩放 · 右键平移 · 侧移按患者左右</span>
        </section>
        <section className="sim-player" aria-label="运动控制">
          <div className="sim-modes">
            {modes.map(k=><button key={k} aria-pressed={motion===k} onClick={()=>{
              if(k===motion) return;
              setMotion(k);setPlaying(true);
            }}>{k==='left'||k==='right' ? <b aria-hidden="true">{k==='left'?'L':'R'}</b> :
              <Icon name={k==='open'?'axis':'arrow'} size={17}/>}{excursions[k].label}</button>)}
          </div>
          <div className="sim-timeline">
            <button className="sim-primary sim-play" disabled={!ready} onClick={()=>setPlaying(!playing)} aria-label={playing?'暂停运动':'播放运动'}>
              <svg width="16" height="16" viewBox="0 0 16 16" fill="currentColor"><path d={playing?'M3 2h3v12H3zm7 0h3v12h-3z':'M3 1l11 7-11 7z'}/></svg>
            </button>
            <button disabled={!ready||!step} onClick={()=>seek(step-1)} aria-label="上一帧"><Icon name="back" size={16}/></button>
            <input aria-label="运动行程" type="range" min={0} step={path.mm/steps} max={path.mm} value={distance(step)}
              disabled={!ready} onPointerDown={()=>setPlaying(false)} onChange={e=>seek(Math.round(+e.target.value*steps/path.mm))}/>
            <button disabled={!ready||step===steps} onClick={()=>seek(step+1)} aria-label="下一帧"><Icon name="next" size={16}/></button>
            <output>{distance(step).toFixed(2)} mm</output>
            <select aria-label="播放速度" value={speed} onChange={e=>setSpeed(+e.target.value)}>
              {[0.5,1,2].map(n=><option key={n} value={n}>{n}×</option>)}
            </select>
            <button onClick={reset} title="回到原始配准和默认引导参数" aria-label="复位"><Icon name="reset" size={16}/>复位</button>
          </div>
          <div className="sim-track">
            <span>{path.label} · {playing&&ready?'往复播放':'已暂停'}</span>
            <button disabled={!worst?.closest} onClick={()=>{if(worst?.closest){seek(worst.closest.step);setAll(false)}}}>
              {worst?.closest ? '定位最小间隙 '+worst.closest.minimum!.toFixed(3)+' mm' : '未定位最小间隙'}<Icon name="target" size={14}/>
            </button>
          </div>
        </section>
      </div>
      <aside className="sim-panel">
        <section>
          <h2><Icon name="inspect" size={18}/>牙冠接触图 <span>{data.tooth} 号</span>
            <button type="button" className="sim-zoom" aria-pressed={enlarged}
              aria-label={enlarged?'缩小接触图':'放大接触图'} title={enlarged?'缩小接触图':'放大接触图'}
              onClick={()=>setEnlarged(!enlarged)}><Icon name={enlarged?'close':'full'} size={16}/></button>
          </h2>
          <div className="sim-switch">
            <button aria-pressed={!all} onClick={()=>setAll(false)}>当前帧</button>
            <button aria-pressed={all} disabled={!ready} onClick={()=>setAll(true)}>全程最小间隙</button>
          </div>
          <div className="sim-detail">
            <canvas ref={detail} aria-label="牙冠咬合面间隙图" onPointerMove={e=>setHit(scene.current?.pick(e.clientX,e.clientY)??null)} onPointerLeave={()=>setHit(null)}/>
            <i ref={marker} hidden className={'sim-marker'+(measure?.negative?' overlap':'')} aria-hidden="true"/>
            <output>{Number.isFinite(hover) ? hover.toFixed(3)+' mm' : measure?.near?'圆圈标出最小间隙':'悬停测距'}</output>
          </div>
          <div className="gap-palette"/>
          <div className="gap-ticks"><span>−0.10</span><span>0</span><span>{threshold.toFixed(2)}</span><span>{limit.toFixed(2)} mm</span></div>
          <div className="sim-result">
            <span>{all?'全程最小':'最小间隙'}</span>
            <strong>{measure?.min==null?'—':measure.min.toFixed(3)+' mm'}</strong>
          </div>
          <div className="sim-stat"><span>间隙 0 至 {threshold.toFixed(2)} mm</span><b>{measure?measure.near-measure.negative:'—'} 点</b></div>
          <div className="sim-stat"><span>干涉 · 负间隙</span><b className={measure?.negative?'sim-blue':''}>{measure?.negative??'—'} 点</b></div>
          {measure && gaps && <div className="sim-stat"><span>对颌 Z 轴投影覆盖</span><b>{(100*measure.valid/gaps.length).toFixed(1)}%</b></div>}
          {worst?.incomplete&&<div className="sim-track"><span>紫色为投影缺失</span>
            <button type="button" onClick={()=>{seek(worst.incomplete!.step);setAll(false)}}>
              定位缺失最多帧 · {worst.missing} 点<Icon name="target" size={14}/>
            </button></div>}
          {ready && <div className="sim-stat"><span>{guidance.lift ? '试验起点' : '零位间隙'}</span><b>{frames[0].minimum == null ? '无读数' : frames[0].minimum.toFixed(3)+' mm'}</b></div>}
          <Stepper label="接近阈值" value={threshold} min={0.01} max={2} step={0.05} change={setThreshold}/>
          <p className="sim-explain" role="status">
            {!ready?'正在计算…':!measure?.valid?'无有效投影，请检查对颌覆盖和配准。':
              measure.negative?'蓝色为模拟干涉，请核对相应位置。':measure.near?'有阈值内测点，无负间隙。':'阈值内无测点，浅绿为较远区域。'}
            {!data.outerOffset && ' 导入冠按整冠采样，包含内表面。'}
            {all?' 各点取此路径 61 帧中的有效最小值。':' 白色为超出色标范围。'}
          </p>
        </section>
        <section className="sim-settings">
          <details>
            <summary><Icon name="sliders" size={16}/>运动参数<Icon name="next" size={14}/></summary>
            <label>前伸与侧移引导角 <output>{guidance.angle}°</output>
              <input aria-label="引导角" type="range" min={0} max={30} value={guidance.angle}
                onChange={e=>setGuidance({...guidance,angle:+e.target.value})}/></label>
            <Stepper label="试验抬高" min={0} max={1.5} step={0.10} value={guidance.lift}
              change={lift=>{setPlaying(false);setGuidance({...guidance,lift})}}/>
            <label><input type="checkbox" checked={guidance.reverse} onChange={e=>setGuidance({...guidance,reverse:e.target.checked})}/>反转模型前后与左右方向</label>
            <p>默认前方为 −Y，患者左侧为 +X。开合按估算铰轴旋转，行程为前牙参考点位移。间隙沿对颌局部 Z 轴投影。试验抬高只改变模拟起点，不写入原模型。</p>
          </details>
        </section>
      </aside>
    </div>
  </div>;
}
