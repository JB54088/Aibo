import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Icon } from '../../../components/Icon';
import { sectionBasis, sectionCamera, sectionDistances, sectionEdges, sectionFit, sectionMark, sectionSnap,
  type Layer, type SectionMark, type SectionPlane, type SectionPoint, type SectionView, type XY,
} from '../sectionMeasure';
import '../styles/sectionMeasure.css';
import type { HeatmapPack } from '../../../workers/worker';

export type {SectionPlane,SectionMark} from '../sectionMeasure';

// Keep invalid samples out of both interpolation and display. The native solver
// uses NaN for unmeasured occlusion vertices and 99 for rays missing the other jaw.
export function displayMap(map:HeatmapPack) {
  const values = map.values;
  const colors = map.colors;
  if (map.mode === 'occlusion') {
    // Occlusion colours are derived separately so changing the display
    // mode does not dispatch another measurement to the worker.
    for (let i=0; i<values.length; i++) if (values[i]>=99) values[i]=NaN;
    return {values,colors,limit:map.threshold};
  }
  const limit = Math.max(1,map.threshold*2);
  for (let i=0; i<values.length; i++) {
    const v = values[i];
    let r = 1, g = 0.95, b = 0.8;
    if (!Number.isFinite(v) || v <= 0) {
      values[i] = NaN;
    } else if (v <= limit) {
      r = Math.min(1, (1-v/limit)*2); g = Math.min(1, v/limit*2); b = 0.015;
    }
    colors[3*i] = r; colors[3*i+1] = g; colors[3*i+2] = b;
  }
  return {values, colors, limit};
}

type Measurement={a:SectionPoint;b:SectionPoint};
type Props={
  plane:SectionPlane;
  prep:Float32Array|null;
  crown:Float32Array;
  inner?:Float32Array|null;
  outer?:Float32Array|null;
  minimum?:Float32Array|null;
  uncertain?:Float32Array|null;
  minimumVisible?:boolean;
  opposing?:Float32Array|null;
  onMeasure?:(marks:SectionMark[])=>void;
};
const layers:Record<Layer,{name:string;color:string}>={
  prep:{name:'预备体',color:'#315ed8'},
  crown:{name:'牙冠',color:'#13a176'},
  inner:{name:'内冠',color:'#13a176'},
  outer:{name:'外冠',color:'#13a176'},
  minimum:{name:'最小厚度',color:'#4b5159'},
  uncertain:{name:'参考面待复核',color:'#ed7c18'},
  opposing:{name:'对颌',color:'#758599'},
};
const layerName=(p:SectionPoint)=>p.layer?layers[p.layer].name:'自由点';
const length=(m:Measurement)=>Math.hypot(m.a.x-m.b.x,m.a.y-m.b.y);
const onReference=(m:Measurement)=>m.a.layer==='minimum'||m.b.layer==='minimum';
const cursorIn=(svg:SVGSVGElement,e:{clientX:number;clientY:number})=>{
  const rect=svg.getBoundingClientRect();
  return {x:e.clientX-rect.left,y:e.clientY-rect.top};
};

export function Profile({plane,prep,crown,inner,outer,minimum,uncertain,minimumVisible=true,opposing,onMeasure}:Props){
  const svg=useRef<SVGSVGElement>(null);
  const [size,setSize]=useState({width:230,height:168});
  const [expanded,setExpanded]=useState(false);
  const [marks,setMarks]=useState<Measurement[]>([]);
  const [anchor,setAnchor]=useState<SectionPoint|null>(null);
  const [cursor,setCursor]=useState<SectionPoint|null>(null);
  const [view,setView]=useState<SectionView>();
  const drag=useRef<{id:number;start:XY;view:SectionView;moving:boolean}|null>(null);
  const basis=useMemo(()=>sectionBasis(plane),[plane]);
  const showReference=minimumVisible&&!!minimum?.length;
  const showUncertain=minimumVisible&&!!uncertain?.length;
  const drawing=useMemo(()=>{
    const sources={prep,crown,inner,outer,minimum:showReference?minimum:null,
      uncertain:showUncertain?uncertain:null,opposing};
    const traces=(['outer','inner','uncertain','minimum','crown','prep','opposing'] as const).map(layer=>{
      const edges=sectionEdges(basis,layer,sources[layer]);
      // Use the complete crown for the cervical seam. Classified traces have
      // the same colour and take precedence when snapping, even when zoomed in.
      const path=edges.map(({ax,ay,bx,by})=>'M'+ax+','+ay+'L'+bx+','+by).join('');
      return {layer,edges,path};
    }).filter(t=>t.edges.length);
    const edges=traces.flatMap(t=>t.edges);
    const design=traces.find(t=>t.layer==='crown')?.edges;
    // A full opposing jaw may be present. Open on the selected crown; the
    // complete untruncated scan remains accessible by zooming and panning.
    const fit=sectionFit(design??edges);
    return {traces,edges,fit,distances:sectionDistances(edges)};
  },[basis,prep,crown,inner,outer,minimum,showReference,uncertain,showUncertain,opposing]);

  const {fit}=drawing;
  const camera=useMemo(()=>sectionCamera(size,fit,view??{x:fit.x,y:fit.y,zoom:1}),[size,fit,view]);
  const visible=useMemo(()=>showReference?marks:marks.filter(m=>!onReference(m)),[showReference,marks]);
  const hover=anchor?null:drawing.distances(cursor);
  const preview=useMemo(()=>{
    if(!anchor||!cursor)return null;
    const m={a:anchor,b:cursor};
    return length(m)>.0005?m:null;
  },[anchor,cursor]);
  const publish=useRef(onMeasure);
  publish.current=onMeasure;
  useEffect(()=>{
    const output=visible.map(m=>sectionMark(basis,m.a,m.b));
    if(preview)output.push(sectionMark(basis,preview.a,preview.b));
    publish.current?.(output);
  },[basis,visible,preview]);
  useEffect(()=>()=>publish.current?.([]),[]);
  useEffect(()=>{
    setMarks([]);setAnchor(null);setCursor(null);setView(undefined);drag.current=null;
  },[basis,crown]);
  useEffect(()=>{
    setCursor(null);
    if(!showReference)setAnchor(a=>a?.layer==='minimum'?null:a);
  },[showReference]);
  useEffect(()=>{
    // Hiding a layer preserves its marks. A newly computed reference is
    // different geometry, so old measurements against it are invalid.
    setMarks(list=>list.some(onReference)?list.filter(m=>!onReference(m)):list);
    setAnchor(a=>a?.layer==='minimum'?null:a);
    setCursor(p=>p?.layer==='minimum'?null:p);
  },[minimum,uncertain]);
  useEffect(()=>{
    const el=svg.current;
    if(!el)return;
    const resize=()=>{
      const {width,height}=el.getBoundingClientRect();
      if(width>0&&height>0)setSize({width,height});
    };
    resize();
    const observer=new ResizeObserver(resize);
    observer.observe(el);
    return ()=>observer.disconnect();
  },[expanded,drawing.edges.length>0]);
  useEffect(()=>{
    const el=svg.current;
    if(!el)return;
    const wheel=(event:WheelEvent)=>{
      event.preventDefault();
      if(drag.current)return;
      const delta=event.deltaY*(event.deltaMode===0?1:20);
      setCursor(null);
      const at=cursorIn(el,event);
      setView(old=>sectionCamera(size,fit,old??{x:fit.x,y:fit.y,zoom:1})
        .zoomAt(at,Math.exp(-Math.max(-200,Math.min(200,delta))*.002)));
    };
    el.addEventListener('wheel',wheel,{passive:false});
    return ()=>el.removeEventListener('wheel',wheel);
  },[expanded,fit,size]);
  useEffect(()=>{
    if(!expanded&&!anchor)return;
    const cancel=(e:KeyboardEvent)=>{
      if(e.key!=='Escape')return;
      e.preventDefault();e.stopPropagation();
      if(anchor)setAnchor(null);
      else setExpanded(false);
      setCursor(null);drag.current=null;
    };
    window.addEventListener('keydown',cancel,true);
    return ()=>window.removeEventListener('keydown',cancel,true);
  },[anchor,expanded]);

  type Pointer=React.PointerEvent<SVGSVGElement>;
  const pick=(e:Pointer):SectionPoint=>{
    const p=camera.local(cursorIn(e.currentTarget,e));
    if(e.altKey)return p;
    const hit=sectionSnap(drawing.edges,p,(e.pointerType==='touch'?12:7)/camera.scale);
    return hit?{x:hit.x,y:hit.y,layer:hit.layer}:p;
  };
  const begin=(e:Pointer)=>{
    if(drag.current||e.button!==0||!e.isPrimary)return;
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current={id:e.pointerId,start:cursorIn(e.currentTarget,e),
      view:view??{x:fit.x,y:fit.y,zoom:1},moving:false};
  };
  const move=(e:Pointer)=>{
    const d=drag.current;
    if(!d){setCursor(pick(e));return}
    if(d.id!==e.pointerId)return;
    const p=cursorIn(e.currentTarget,e),dx=p.x-d.start.x,dy=p.y-d.start.y;
    if(!d.moving&&Math.hypot(dx,dy)<4)return;
    d.moving=true;setCursor(null);
    setView({x:d.view.x-dx/camera.scale,y:d.view.y-dy/camera.scale,zoom:d.view.zoom});
  };
  const end=(e:Pointer)=>{
    const d=drag.current;
    if(!d||d.id!==e.pointerId)return;
    drag.current=null;
    if(d.moving)return;
    const point=pick(e);
    if(anchor){
      const m={a:anchor,b:point};
      if(length(m)<=.0005)return;
      setMarks(list=>[...list,m]);setAnchor(null);
    }else setAnchor(point);
    setCursor(null);
  };
  const zoom=(factor:number)=>{
    setCursor(null);
    setView(camera.zoomAt({x:size.width/2,y:size.height/2},factor));
  };
  const undo=()=>{
    setCursor(null);
    if(anchor)setAnchor(null);
    else setMarks(list=>list.filter(m=>m!==visible.at(-1)));
  };
  const clear=()=>{setMarks([]);setAnchor(null);setCursor(null)};
  const toggle=()=>{drag.current=null;setCursor(null);setExpanded(!expanded)};
  const marker=(p:SectionPoint,r:number)=>{
    const {x,y}=camera.screen(p);
    return <circle cx={x} cy={y} r={r} fill="#da3159" stroke="white" strokeWidth={1}/>;
  };
  const labels:XY[]=[];
  const renderMark=({a,b}:Measurement,i:number,draft=false)=>{
    const from=camera.screen(a),to=camera.screen(b);
    if(Math.max(from.x,to.x)<0||Math.min(from.x,to.x)>size.width||
      Math.max(from.y,to.y)<0||Math.min(from.y,to.y)>size.height)return null;
    const text=length({a,b}).toFixed(3)+' mm';
    const width=8+text.length*6.4;
    const x=Math.min(size.width-width/2,Math.max(width/2,(from.x+to.x)/2));
    const mid=(from.y+to.y)/2;
    // Keep the numbers legible when several short measurements share a cusp.
    let y=mid-14;
    for(let step=0;step<10;step++){
      const candidate=mid+(step%2?1:-1)*(14+19*Math.floor(step/2));
      if(candidate>=10&&candidate<=size.height-10&&
        labels.every(p=>Math.abs(p.x-x)>width||Math.abs(p.y-candidate)>18)){
        y=candidate;break;
      }
    }
    labels.push({x,y});
    return <g key={i} className="section-mark" opacity={draft ? .84 : 1}>
      <line x1={from.x} y1={from.y} x2={to.x} y2={to.y} stroke="#da3159" strokeWidth={1.4}
        strokeDasharray={draft?'4 3':undefined}/>
      {marker(a,3)}{marker(b,3)}
      <rect x={x-width/2} y={y-9} width={width} height={18} rx={4} fill="#fff" stroke="#f3b6c3"/>
      <text x={x} y={y+4} textAnchor="middle" fill="#b22342" data-testid={draft?'section-preview':'section-label'}>{text}</text>
    </g>;
  };
  const current=preview??visible.at(-1);
  const panel=<div className={'section-reader'+(expanded?' expanded':'')} data-testid="section-profile">
    <div className="section-actions">
      <strong>剖面测距</strong>
      <button type="button" aria-label="缩小剖面" title="缩小" onClick={()=>zoom(.7)}>−</button>
      <button type="button" aria-label="放大剖面" title="放大" onClick={()=>zoom(1/.7)}>+</button>
      <button type="button" aria-label="重置剖面视图" title="重置视图" onClick={()=>{setView(undefined);setCursor(null)}}><Icon name="reset" size={14}/></button>
      <button type="button" data-testid="section-expand" onClick={toggle} aria-expanded={expanded}
        aria-label={expanded?'收起剖面':'展开剖面'} title={expanded?'收起剖面':'展开剖面'}><Icon name={expanded?'close':'full'} size={15}/></button>
    </div>
    {drawing.edges.length?<svg ref={svg} className="section-canvas" data-testid="section-canvas" role="img"
      aria-label="剖面交线" onPointerDown={begin} onPointerMove={move} onPointerUp={end}
      onPointerLeave={()=>setCursor(null)} onLostPointerCapture={()=>{drag.current=null}}
      onPointerCancel={()=>{drag.current=null;setCursor(null)}}>
      <g transform={`translate(${camera.dx} ${camera.dy}) scale(${camera.scale})`}>
        {drawing.traces.slice().reverse().map(({layer,path})=><path key={layer} d={path}
          data-layer={layer} stroke={layers[layer].color} strokeWidth="1.5" vectorEffect="non-scaling-stroke" fill="none"/>)}
      </g>
      {visible.map((m,i)=>renderMark(m,i))}
      {preview&&renderMark(preview,visible.length,true)}
      {anchor&&!preview&&marker(anchor,3)}
      {cursor?.layer&&!preview&&marker(cursor,4)}
    </svg>:<p className="hint">剖面未穿过目标模型，请重新画线</p>}
    <div className="section-key">
      {drawing.traces.map(({layer})=>layer!=='inner'&&layer!=='outer'&&
        <span key={layer}><i style={{background:layers[layer].color}}/>{layers[layer].name}</span>)}
    </div>
    <div className="section-actions">
      <output data-testid="section-reading">
        {anchor&&!preview?layerName(anchor)+' → 选终点':current?
          <>{layerName(current.a)} → {layerName(current.b)} <b>{length(current).toFixed(3)} mm</b></>:
          cursor?.layer?'吸附 · '+layerName(cursor):'点选两点测距'}
      </output>
      <button type="button" aria-label="撤销剖面标注" data-testid="section-undo" title="撤销" onClick={undo}
        disabled={!visible.length&&!anchor}><Icon name="undo" size={15}/></button>
      <button type="button" data-testid="section-clear" onClick={clear} disabled={!marks.length&&!anchor}>清除</button>
    </div>
    <div className="section-help">
      {hover?<div data-testid="section-distances">
        <small>剖面最近距离 · 无符号，非三维最薄值</small>
        {hover.inner!==undefined&&<span>至内冠 <b>{hover.inner.toFixed(3)} mm</b></span>}
        {hover.minimum!==undefined&&<span>至参考面 <b>{hover.minimum.toFixed(3)} mm</b></span>}
      </div>:<small>点击吸附轮廓，Alt 自由取点。滚轮缩放，拖动平移。</small>}
    </div>
    {showUncertain&&<small className="section-warning" data-testid="section-uncertain">
      橙线误差超过 0.02 mm 或未知，不吸附，不建议测量。
    </small>}
    {expanded&&<small>标注为剖面内两点直线距离，三维最薄处请用厚度检测复核。</small>}
  </div>;
  return expanded?createPortal(panel,document.fullscreenElement??document.body):panel;
}
