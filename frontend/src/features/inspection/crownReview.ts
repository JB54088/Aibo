import {excursions, indexOpposition, relativePose, reviewFrames, reviewSteps, steps, type Excursion, type Guidance, type Surface} from './jawMotion.ts';
import type {CrownEditor, ImportedMesh, MarginTracerHandle} from '../../../generated/wasm/aier_core.js';
import {classifyReview,lowerBound} from './crownQuality.ts';
import type {AiContacts} from './aiContacts.ts';

export type Feature = {name:string; vertex:number; axial:boolean};
export type ReviewRequest = {
  tooth:number; proximal:number; occlusal:number; minimum:number;
  full:boolean; opposing?:number; guidance:Guidance;
};
type Neighbor = {minimum:number; area:number; values:Float32Array};
type MissingProjection = {
  total:number; missing:number; worstAt:number;
  samples:number; measured:number; nearest:number|null; nearestAt?:number; scanPoint?:number[];
};
export type FlankEvidence = {side:'mesial'|'distal'; faces:number; vertices:number; area:number;
  source?:'local_scan'|'segment'; tooth?:number; valid?:number; total?:number;
  confidence:'supported'|'limited'|'unavailable'; reason:string;
  status?:string; overRange?:boolean; limit?:number; crossings?:number|null;
  selectedCrossings?:number|null; unclassifiedCrossings?:number|null;
  highRatio?:number; includedExtraFaces?:number};
export type RimSuggestion = {axis:number[]|null; before:number|null; after:number|null;
  marginDepth:number|null; tilt:number; tested:number; feasible:number; message:string};
type MotionResult = {motion:Excursion; min:number|null; at:number|null; negatives:number; coverage:number;
  values:Float32Array; samples:number; affected:number;
  worstVertex?:number; point?:number[]; incompleteAtWorst?:boolean;
  offAxis?:MissingProjection};
export type CrownReview = {
  revision:number; tooth:number; closed:boolean; faces:number; vertices:number;
  selfIntersection?:[number,number];
  mesial:Neighbor|null; distal:Neighbor|null; antagonist:number|null;
  flanks?:FlankEvidence[];
  antagonistCrossings?:number;
  opposingEstimate?:{valid:number; total:number; limit:number; overRange:boolean};
  opposingValues?:Float32Array;
  shadow?:{minimum:number|null;sides:number;interrupted:boolean;local:boolean;
    point?:number[];rim:number|null};
  shadowValues?:Float32Array;
  target:Pick<ReviewRequest,'proximal'|'occlusal'|'minimum'>;
  wall?:{min:number|null; failed:number; valid:number; total:number; zoned:boolean; belowRatio:number};
  staticGap?:{min:number|null; valid:number; total:number};
  guidance?:Guidance; paths?:MotionResult[]; issues:string[]; complete:boolean;
};

// Use the same signed distances as the design solver. The minimum includes
// face samples. Contact area is a triangle-mean estimate at the zero contour.
function neighbor(raw:Float32Array, offset:number):Neighbor|null {
  if(!raw.length || !Number.isFinite(raw[0])) return null;
  const values=new Float32Array(offset+raw.length-1).fill(NaN);
  values.set(raw.subarray(1),offset);
  return {minimum:raw[0],area:0,values};
}

function contactArea(values:Float32Array, indices:Uint32Array, p:Float32Array) {
  let area=0;
  for(let i=0;i<indices.length;i+=3) {
    const a=indices[i],b=indices[i+1],c=indices[i+2];
    if(!(values[a]+values[b]+values[c]<=0)) continue;
    const u=3*a,v=3*b,w=3*c;
    const ax=p[v]-p[u],ay=p[v+1]-p[u+1],az=p[v+2]-p[u+2];
    const bx=p[w]-p[u],by=p[w+1]-p[u+1],bz=p[w+2]-p[u+2];
    area+=0.5*Math.hypot(ay*bz-az*by,az*bx-ax*bz,ax*by-ay*bx);
  }
  return area;
}

export function simulateReview(surface:Surface,lowerBounds:number[],guidance:Guidance,
  distances?:(points:Float64Array)=>Float64Array,offset=0) {
  const sample=indexOpposition(surface);
  const paths:MotionResult[]=[];
  const {points,upper}=surface;
  const incomplete=new Uint8Array(points.length/3);
  let scratch:Float64Array|undefined;
  for(const motion of Object.keys(excursions) as Excursion[]){
    const schedule=reviewSteps(motion);
    const values=new Float32Array(offset+points.length/3).fill(NaN);
    const missingAt=new Uint8Array(points.length/3);
    const record:MotionResult={motion,min:null,at:null,negatives:0,coverage:1,values,samples:schedule.length,affected:0};
    let previous:number[]|undefined, prevStep=0;
    for(const frame of reviewFrames(sample,{motion,guidance,lowerBounds})){
      const i=frame.step;
      let valid=0,negative=0;
      for(let j=0;j<frame.values.length;j++){
        const x=frame.values[j];
        if(!Number.isFinite(x)||Number.isFinite(frame.missingT?.[j]))incomplete[j]=missingAt[j]=1;
        else valid++;
        if(!Number.isFinite(x))continue;
        if(x<0)negative++;
        if(!(values[offset+j]<=x))values[offset+j]=x;
      }
      const total=frame.values.length,missing=total-valid;
      const travel=i*excursions[motion].mm/steps;
      if(missing){
        // Keep every unmeasured Z gap in the coverage warning. A separate
        // unsigned nearest-face query quantifies proximity at the scan edge.
        const info:MissingProjection=record.offAxis??={total,missing,worstAt:travel,
          samples:0,measured:0,nearest:null};
        if(missing>info.missing){info.missing=missing; info.worstAt=travel}
        info.samples+=missing;
        record.coverage=Math.min(record.coverage,valid/total);
        if(distances){
          const q=scratch??=new Float64Array(points.length);
          const m=relativePose(frame.pose,upper);
          const p=previous?relativePose(previous,upper):m;
          let n=0;
          const times=frame.missingT?new Float64Array(missing):undefined;
          for(let j=0;j<total;j++)if(!Number.isFinite(frame.values[j])||Number.isFinite(frame.missingT?.[j])){
            const x=points[3*j],y=points[3*j+1],z=points[3*j+2];
            const t=frame.missingT?.[j];
            const fraction=t!==undefined&&Number.isFinite(t)?t:1;
            if(times)times[n/3]=(prevStep+(i-prevStep)*fraction)*excursions[motion].mm/steps;
            for(let k=0;k<12;k+=4){
              const end=m[k]*x+m[k+1]*y+m[k+2]*z+m[k+3];
              q[n++]=fraction===1?end:end*fraction+(1-fraction)*(p[k]*x+p[k+1]*y+p[k+2]*z+p[k+3]);
            }
          }
          const d=distances(q.subarray(0,n));
          if(d.length!==missing)throw Error('动态咬合三维复核点数不一致');
          for(let j=0;j<d.length;j++)if(Number.isFinite(d[j])&&d[j]>=0){
            info.measured++;
            if(info.nearest===null||d[j]<info.nearest){
              info.nearest=d[j];
              info.nearestAt=times?.[j]??travel;
              info.scanPoint=Array.from(q.subarray(3*j,3*j+3));
            }
          }
        }
      }
      if(frame.minimum!==null && (record.min===null || frame.minimum<record.min)){
        record.min=frame.minimum;
        record.at=(frame.worstStep??i)*excursions[motion].mm/steps;
        record.negatives=negative;
        const index=frame.values.indexOf(Math.fround(frame.minimum));
        if(index>=0){
          record.worstVertex=offset+index;
          record.point=Array.from(points.subarray(3*index,3*index+3));
        }
      }
      previous=frame.pose;
      prevStep=i;
    }
    // A measured collision is evidence even if other projections are missing.
    // Partial positive tracks must never be painted as cleared.
    for(let j=0;j<missingAt.length;j++){
      if(values[offset+j]<0)record.affected++;
      else if(missingAt[j])values[offset+j]=NaN;
    }
    paths.push(record);
  }
  for(const p of paths)if(p.worstVertex!==undefined)p.incompleteAtWorst=!!incomplete[p.worstVertex-offset];
  return paths;
}

export function reviewCrown(editor:CrownEditor,tracer:MarginTracerHandle|null,
  sources:ImportedMesh[],revision:number,request:ReviewRequest,imported?:AiContacts|null):CrownReview {
  const {tooth,proximal,occlusal,minimum,full,opposing,guidance}=request;
  const result=editor.result();
  const positions=result.positions(),indices=result.indices(),closed=result.closed;
  result.free();
  const offset=editor.outer_offset,total=positions.length/3-offset;
  const ai=!tracer && imported?.tooth===tooth && sources.length===2 && (opposing===0 || opposing===1)
    ? imported.measure(editor,positions,indices,revision,sources[1-opposing],sources[opposing]) : undefined;
  const samples=(slot:number)=>tracer?editor.contact_samples(tracer,slot):ai?.samples[slot]??new Float32Array();
  const mesial=neighbor(samples(0),offset),distal=neighbor(samples(1),offset);
  const issues:string[]=[];
  const report:CrownReview={revision,tooth,closed,faces:indices.length/3,vertices:positions.length/3,
    mesial,distal,antagonist:null,target:{proximal,occlusal,minimum},issues,complete:false};
  if(tracer || ai){
    const flanks:FlankEvidence[]=tracer?JSON.parse(editor.local_flank_review?.(tracer,
      mesial?.minimum??NaN,distal?.minimum??NaN)??tracer.local_flanks()):ai!.flanks.map(f=>({...f}));
    if(flanks.length){
      report.flanks=flanks;
      if(mesial||distal)issues.push(ai?'导入分牙为局部法向估计，请复核邻面覆盖与接触':'连续牙弓邻面为局部分割估计，请复核分界与接触');
      for(const f of flanks){
        const name=f.side==='mesial'?'近中':'远中';
        if(f.overRange)issues.push(name+'超过测距范围，深度仅有下界');
        if(f.unclassifiedCrossings)issues.push(name+'与未分型组织相交 '+f.unclassifiedCrossings+' 面');
        const gap=report[f.side]?.minimum;
        if(f.selectedCrossings&&(gap==null||gap>0))
          issues.push(name+'候选面接触但无法确认穿插量，请核对边界与测点');
      }
    }
  }
  if(!closed)issues.push('网格未封闭');
  for(const [label,side] of [['近中',mesial],['远中',distal]] as const) {
    if(!side) {
      if(label==='近中'||tooth%10!==8)issues.push(label+'无可靠邻牙分片');
      continue;
    }
    side.area=contactArea(side.values,indices,positions);
    if(Math.abs(side.minimum-proximal)>=0.0005)issues.push(label+'偏离目标');
  }
  // One signed sample pass serves both the live target comparison and export.
  // Never infer a gap from a missing antagonist or an unregistered second scan.
  const opposite=opposing===undefined?undefined:sources[opposing];
  if(opposite && sources.length===2) {
    if(tracer || ai?.opposing){
      report.antagonistCrossings=tracer?editor.antagonist_crossings?.(tracer):ai?.opposing?.crossings;
      if(report.antagonistCrossings)issues.push('对颌相交 '+report.antagonistCrossings+' 面');
      if(ai?.opposing){
        const {valid,total,limit,overRange}=ai.opposing;
        report.opposingEstimate={valid,total,limit,overRange};
        if(overRange)issues.push('对颌三维负间隙超出局部量程，仅有下界');
        else if(valid)issues.push('对颌三维距离按开放扫描面局部法向估计，请复核');
      }
    }
    const side=neighbor(samples(2),offset);
    if(side && report.opposingEstimate?.overRange){
      report.opposingValues=side.values;
    }else if(side){
      report.antagonist=side.minimum;
      report.opposingValues=side.values;
      if(side.minimum<occlusal-0.0005)issues.push('对颌三维距离不足');
      if(side.minimum>occlusal+0.0005)issues.push('对颌三维距离大于目标');
    }else issues.push('对颌三维距离未测');
  }
  if(!full) return report;

  if(tracer){
    const samples=editor.current_shadow(tracer);
    if(samples.length){
      if(samples.length!==8+total)throw Error('就位道复核点数与当前冠不一致');
      const gaps=samples.slice(0,2).filter(Number.isFinite);
      const minimum=gaps.length?Math.min(...gaps):null;
      const rim=Number.isFinite(samples[7])?samples[7]:null;
      const point=minimum===null?undefined:Array.from(samples.subarray(4,7));
      report.shadow={minimum,sides:gaps.length,interrupted:!!samples[2],local:!!samples[3],point,rim};
      if(minimum!==null) {
        report.shadowValues=new Float32Array(positions.length/3).fill(NaN);
        report.shadowValues.set(samples.subarray(8),offset);
      }
      if(gaps.length<2||report.shadow.interrupted)issues.push('邻牙倒凹覆盖不完整');
      if(rim!==null&&rim<-.0005)issues.push('固定颈缘存在干涉，请复核边缘线与就位道');
      else if(minimum!==null&&minimum<-.0005)issues.push('沿就位道超出邻间距目标');
    }
  }
  const crossing=editor.self_intersection();
  if(crossing.length===2) {
    report.selfIntersection=[crossing[0],crossing[1]];
    issues.push('牙冠网格自交（面 '+crossing[0]+' 与 '+crossing[1]+'）');
  }
  const thickness=editor.thickness_map(minimum);
  const limits=editor.required_walls();
  const measured=thickness.values();
  const zoned=limits.length===total;
  let failed=0,valid=0,min=Infinity;
  for(let i=0;i<total;i++){
    const t=measured[offset+i],limit=zoned?limits[i]:minimum;
    if(!Number.isFinite(t)||t<=0||!Number.isFinite(limit))continue;
    valid++;
    min=Math.min(min,t);
    // DentCraft's builder permits 1 micrometre of numerical residual.
    if(t<limit-(zoned?0.001:0))failed++;
  }
  report.wall={min:valid?min:null,valid,total,failed,zoned,belowRatio:thickness.below_ratio};
  thickness.free();
  if(!valid || valid<total)issues.push('存在无法测厚区域');
  if(failed)issues.push('低于局部厚度要求');
  if(!zoned)issues.push('独立牙冠缺少内外壁分区');
  if(tracer && !editor.matches_template(tracer))
    issues.push('切割后需人工检查通道及边缘');
  if(!opposite || sources.length!==2) {
    issues.push('未配准双颌，缺少静态和动态咬合');
  } else {
    const upper=tooth<30;
    const heat=editor.occlusion_map(opposite,0,0,upper?-1:1,Math.min(2,Math.max(0.01,occlusal)));
    report.staticGap={min:heat.count?heat.min_value:null,valid:heat.count,total};
    heat.free();
    if(report.staticGap.valid<total||!report.staticGap.valid)issues.push('静态投影覆盖不完整');
    if(report.staticGap.min!==null&&report.staticGap.min<occlusal-0.0005)issues.push('静态间隙不足');
    report.guidance=guidance;
    report.paths=simulateReview({upper,xyz:opposite.positions(),triangles:opposite.indices(),
      points:positions.subarray(offset*3)},Array.from(sources[upper?opposing!:1-opposing!].bounds()),guidance,
      xyz=>opposite.surface_distances(xyz),offset);
    for(const path of report.paths){
      const label=excursions[path.motion].label;
      if(path.min===null||path.coverage<1)issues.push(label+'覆盖不完整');
      if(path.negatives)issues.push(label+'有负间隙');
    }
    if(guidance.lift!==0)issues.push('使用了试验抬高量');
  }
  report.complete=true;
  return report;
}

export function reviewTicket(r:CrownReview) {
  const compact=(key:'mesial'|'distal')=>{
    const side=r[key],limit=lowerBound(r,key);
    return !side?null:limit===null?{minimum:side.minimum,area:side.area}:
      {minimum:null,minimumAtMost:limit,rawEstimate:side.minimum,area:side.area};
  };
  const {opposingValues:_,shadowValues:_shadow,paths, ...summary}=r;
  return {...summary,quality:classifyReview(r),paths:paths?.map(({values:_,...path})=>path),mesial:compact('mesial'),distal:compact('distal'),unit:'mm',areaUnit:'mm²',
    status:r.selfIntersection||!r.closed?'禁止导出':r.complete&&!r.issues.length?'自动检查完成':'待复核草稿'};
}

export function motionOverlay(values:Float32Array){
  const colors=new Float32Array(values.length*3);
  for(let i=0;i<values.length;i++){
    const gap=values[i];
    colors.set(!Number.isFinite(gap)?[1,.95,.8]:gap<0?[.96,.045,.025]:
      gap<=.05?[1,.54,.04]:[.11,.62,.7],3*i);
  }
  return {values,colors};
}

export function contactOverlay(side:Neighbor|null,target:number) {
  return side?contactColors(side.values,target):null;
}

export function shadowOverlay(values:Float32Array,positions:Float32Array,point?:number[]) {
  if(positions.length!==values.length*3)return null;
  const colors=new Float32Array(positions.length);
  for(let i=0;i<values.length;i++){
    const j=3*i,d=values[i];
    // The worst face sample can be between vertices. Mark its neighbourhood
    // separately so the user can still locate it on a coarse triangle.
    const near=point && Math.hypot(positions[j]-point[0],positions[j+1]-point[1],positions[j+2]-point[2])<.28;
    colors.set(near?[.58,.03,.82]:!Number.isFinite(d)?[1,.95,.8]:
      d<-.0005?[.97,.065,.025]:[.14,.64,.70],j);
  }
  return {values,colors};
}

export function contactColors(values:Float32Array,target:number,previous?:{values:Float32Array;colors:Float32Array}) {
  const cached=previous?.values.length===values.length ? previous : null;
  const colors=cached?cached.colors.slice():new Float32Array(values.length*3);
  for(let i=0;i<values.length;i++){
    const d=values[i];
    if(cached && Object.is(cached.values[i],d))continue;
    const color=!Number.isFinite(d)||d>Math.max(0.4,target+0.20)?[1,0.95,0.8]:
      d<target-0.02?[0.90,0.08,0.04]:d>target+0.02?[0.08,0.48,1]:[0.04,0.78,0.32];
    colors.set(color,i*3);
  }
  return colors;
}
