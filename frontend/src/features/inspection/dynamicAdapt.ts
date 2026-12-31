import { restore_crown_draft, type CrownEditor, type ImportedMesh, type MarginTracerHandle } from '../../../generated/wasm/aier_core.js';
import { excursions, indexOpposition, reviewFrames, type Excursion, type Frame, type Guidance, type Surface } from './jawMotion.ts';

export type DynamicRequest = { tooth:number; opposing:number; guidance:Guidance; occlusal:number; passes?:1|3 };
const motions = Object.keys(excursions) as Excursion[];
const maxReduction = 0.35;
type VertexStats={
  minima:Float32Array;
  negatives:Uint16Array;
  dropouts:Uint16Array;
  energies:Float64Array;
};
type Reference={paths:VertexStats[];zero:Float32Array};

// Use the simulator's directional convention. Negative projection is a
// measured interference. Missing rays must never be treated as free space.
function summarize(n:number, frames:(motion:Excursion)=>Iterable<Frame>,
  prior?:Reference, changed?:number[]) {
  const min=new Float32Array(n).fill(Infinity);
  const covered=new Uint8Array(n).fill(1);
  const zero=prior?prior.zero.slice():new Float32Array(n);
  const paths=motions.map((motion,path)=>{
    const ref=prior?.paths[path];
    const minima=ref?ref.minima.slice():new Float32Array(n).fill(Infinity);
    const negatives=ref?ref.negatives.slice():new Uint16Array(n);
    const dropouts=ref?ref.dropouts.slice():new Uint16Array(n);
    const energies=ref?ref.energies.slice():new Float64Array(n);
    if(changed)for(const j of changed){
      minima[j]=Infinity;
      negatives[j]=dropouts[j]=energies[j]=0;
    }
    for(const {step,values,missingT} of frames(motion)){
      for(let k=0;k<values.length;k++){
        const j=changed?changed[k]:k;
        const d=values[k];
        if(path===0&&step===0)zero[j]=d;
        if(!Number.isFinite(d)){
          dropouts[j]++;
          continue;
        }
        if(missingT&&Number.isFinite(missingT[k]))dropouts[j]++;
        minima[j]=Math.min(minima[j],d);
        if(d<0){ negatives[j]++; energies[j]+=d*d; }
      }
    }
    let worst=Infinity, count=0, energy=0, missing=0;
    for(let j=0;j<n;j++){
      min[j]=Math.min(min[j],minima[j]);
      worst=Math.min(worst,minima[j]);
      count+=negatives[j];energy+=energies[j];missing+=dropouts[j];
      if(dropouts[j])covered[j]=0;
    }
    return {motion,worst,count,energy,missing,minima,negatives,dropouts,energies};
  });
  const worst=Math.min(...paths.map(p=>p.worst));
  const affected=min.reduce((sum,d)=>sum+Number(d<0),0);
  const unobserved=covered.reduce((sum,c)=>sum+1-c,0);
  return {paths,min,zero,covered,worst,affected,unobserved};
}
type Envelope=ReturnType<typeof summarize>;

export function motionEnvelope(surface:Surface, lowerBounds:number[], guidance:Guidance) {
  const sample=indexOpposition(surface);
  return summarize(surface.points.length/3,motion=>reviewFrames(sample,{motion,lowerBounds,guidance}));
}

// Every trial has the same topology, antagonist and trajectory. Keep only
// per-vertex reductions (64 bytes per vertex for all four paths) and project
// changed vertices. Re-aggregate in ID order for identical full/sparse sums.
export function indexEnvelope(surface:Surface,lowerBounds:number[],guidance:Guidance) {
  const sample=indexOpposition(surface), {points}=surface, n=points.length/3;
  const before=summarize(n,motion=>reviewFrames(sample,{motion,lowerBounds,guidance}));
  function evaluate(candidate:Float32Array){
    if(candidate.length!==points.length)throw Error('动态复核顶点数量不匹配');
    const changed:number[]=[];
    for(let j=0;j<points.length;j+=3){
      if(points[j]!==candidate[j]||points[j+1]!==candidate[j+1]||points[j+2]!==candidate[j+2])
        changed.push(j/3);
    }
    if(!changed.length)return before;
    const queries=new Float32Array(changed.length*3);
    for(let k=0;k<changed.length;k++){
      const j=changed[k]*3;
      queries[3*k]=candidate[j];queries[3*k+1]=candidate[j+1];queries[3*k+2]=candidate[j+2];
    }
    return summarize(n,motion=>reviewFrames(sample,{motion,lowerBounds,guidance},queries),
      before,changed);
  }
  return {before,evaluate};
}

export function reliefDemand(before:Envelope, target:number, signed:Float32Array){
  const n=before.min.length;
  const out=new Float64Array(n);
  if(signed.length && signed.length!==n+1) throw Error('对颌三维距离与牙冠顶点不匹配');
  for(let i=0;i<n;i++){
    if(!before.covered[i]||(signed.length&&!Number.isFinite(signed[i+1]))){ out[i]=-1; continue; }
    // A small positive offset only at measured penetrations avoids floating
    // point recontact. Dynamic motion does not use a blanket static spacer.
    const lift=before.min[i]<0 ? -before.min[i]+0.005 : 0;
    const d=signed.length ? Math.min(before.zero[i],signed[i+1]) : before.zero[i];
    out[i]=Math.min(maxReduction,Math.max(0,lift,target-d));
  }
  return out;
}

// A smaller projected overlap cannot be bought by discarding a ray, adding
// interference on a different path, or losing an existing static contact.
function worsenedVertex(before:Envelope,after:Envelope,i:number){
  if(before.covered[i] && !after.covered[i])return true;
  for(let j=0;j<before.paths.length;j++){
    const a=before.paths[j],b=after.paths[j];
    if(b.dropouts[i]>a.dropouts[i]||b.negatives[i]>a.negatives[i]||b.energies[i]>a.energies[i]||
       b.minima[i]<Math.min(0,a.minima[i]))return true;
  }
  return false;
}

export function improvedMotion(before:Envelope,after:Envelope){
  let improved=false;
  for(let j=0;j<before.paths.length;j++){
    const a=before.paths[j],b=after.paths[j];
    if(b.missing>a.missing || b.count>a.count || b.worst<Math.min(0,a.worst) || b.energy>a.energy)return false;
    if(b.count<a.count || (a.worst<0 && b.worst-a.worst>=0.0001)) improved=true;
  }
  for(let i=0;i<before.min.length;i++){
    if(worsenedVertex(before,after,i))return false;
    if(before.min[i]<0&&after.min[i]-before.min[i]>=0.0001)improved=true;
  }
  return improved;
}

// Residuals are signed by the existing insertion-path solver. Check both
// sides (including face probes) independently, preserving all known data.
export function shadowPreserved(before:Float64Array,after:Float64Array){
  if(!before.length)return true;
  if(before.length!==after.length||(!before[2]&&after[2]))return false;
  for(const j of [0,1,7]){
    const old=before[j], next=after[j];
    if(Number.isFinite(old)&&(!Number.isFinite(next)||next<Math.min(0,old)))return false;
    if(!Number.isFinite(old)&&next<0)return false;
  }
  return true;
}

type Flank = {side:string; crossings:number|null; unclassifiedCrossings:number|null};

// Only compare counts on this unchanged topology. Once the static surfaces
// are clear, no later pass may introduce even a single crossing face.
export function antagonistPreserved(before:number|undefined,after:number|undefined){
  if(before===undefined)return after===undefined||after===0;
  return after!==undefined&&Number.isSafeInteger(after)&&after>=0&&after<=before;
}

// A signed minimum can be unchanged while a previously unclassified
// neighbour intersects additional crown faces. Never trade one side's
// crossings for the other, or hide them by losing the source geometry.
export function crossingsPreserved(before:Flank[],after:Flank[]){
  return before.every((a,i)=>{
    const b=after[i];
    if(!b||b.side!==a.side)return false;
    for(const key of ['crossings','unclassifiedCrossings'] as const){
      const old=a[key], next=b[key];
      if(old!==null&&(next===null||!Number.isSafeInteger(next)||next<0||next>old))return false;
      if(old===null&&next!==null&&next>0)return false;
    }
    return true;
  });
}

export function adaptDynamic(ed:CrownEditor,tracer:MarginTracerHandle,sources:ImportedMesh[],args:DynamicRequest){
  const {tooth,opposing,guidance,occlusal,passes=1}=args;
  if(!Number.isInteger(tooth)||tooth<11||tooth>48||tooth%10<1||tooth%10>8||
     (passes!==1&&passes!==3)||
     !Number.isFinite(occlusal)||occlusal<-.5||occlusal>2||
     !Number.isFinite(guidance.angle)||guidance.angle<0||guidance.angle>30||typeof guidance.reverse!=='boolean')
    throw Error('请核对牙位、间隙及运动参数');
  if(guidance.lift!==0)throw Error('请将试验抬高归零后再调整');
  if(sources.length!==2 || ![0,1].includes(opposing) || !ed.outer_offset || !ed.matches_template(tracer))
    throw Error('需要配准双颌和带内外壁分区的当前生成冠');
  const upper=tooth<30, opposite=sources[opposing];
  const low=Array.from(sources[upper?opposing:1-opposing].bounds());
  const high=Array.from(sources[upper?1-opposing:opposing].bounds());
  if(!(low[2]+low[5]<high[2]+high[5]))throw Error('请核对上下颌方向及配准');
  const result=ed.result();
  const base=result.positions(),closed=result.closed;
  result.free();
  if(!closed||ed.self_intersection().length)throw Error('当前冠未封闭或存在自交，保留原冠');
  const start=ed.outer_offset*3;
  const surface={upper,xyz:opposite.positions(),triangles:opposite.indices(),points:base.subarray(start)};
  const {before,evaluate}=indexEnvelope(surface,low,guidance);
  if(!Number.isFinite(before.worst))throw Error('对颌投影未覆盖此冠，请复核双颌配准');
  if(!before.affected)throw Error('可测区域未发现负间隙，保留原冠。请复核投影覆盖及静态接触');
  // A failed preview must not pop a previous undo or change a painted mask.
  // The snapshot includes double precision positions, indices and wall data.
  const snapshot=ed.crown_draft();
  const neighbors=[0,1].map(s=>ed.contact_samples(tracer,s));
  const checkFlanks=(editor:CrownEditor,minima:number[]):Flank[]=>JSON.parse(editor.local_flank_review(
    tracer,minima[0],minima[1]));
  let flanks=checkFlanks(ed,neighbors.map(v=>v[0]??NaN));
  let crossings=ed.antagonist_crossings(tracer);
  let signed=ed.contact_samples(tracer,2), shadow=ed.current_shadow(tracer);
  const n=before.min.length;
  const demands=new Float64Array(n*passes);
  let current=before, accepted=0, depth=0;
  let reason='干涉未改善或覆盖下降';
  pass: while(accepted<passes&&current.affected){
    // Only the first pass targets the static spacer. Further passes work
    // exclusively on measured residual interference and its transition.
    const demand=accepted===0?reliefDemand(current,Math.max(0,occlusal),signed)
      :reliefDemand(current,0,new Float32Array());
    if(!current.min.some((d,i)=>d<0&&demand[i]>0)){
      reason='干涉区域缺少完整的路径投影';break;
    }
    const requested=demands.subarray(0,n*(accepted+1));
    for(const fraction of [1,0.5,0.25]){
      // A reduced vertex can slip out of the rotating opening projection.
      // Freeze it, or a threatened contact, before reducing the entire step.
      for(let attempt=0;attempt<2;attempt++){
        for(let j=0;j<n;j++)requested[accepted*n+j]=demand[j]<0?-1:demand[j]*fraction;
        const trial=restore_crown_draft(snapshot);
        try {
          let preview;
          try{ preview=trial.dynamic_relief_series(requested,upper); }
          catch(error){ reason=String(error); break; }
          const candidate=preview.positions().subarray(start);
          preview.free();
          const after=evaluate(candidate);
          let lost=false;
          for(let j=0;j<n;j++){
            if(worsenedVertex(current,after,j)){ demand[j]=-1;lost=true; }
          }
          if(lost){ reason='调整后投影覆盖下降或局部干涉加重';continue; }
          if(!improvedMotion(current,after)){ reason='干涉未改善或投影覆盖下降'; break; }
          const nextSigned=trial.contact_samples(tracer,2);
          if(signed.length&&(!Number.isFinite(nextSigned[0])||nextSigned[0]<Math.min(signed[0],Math.max(occlusal,0)))){
            reason='对颌三维间隙将进一步减小';break;
          }
          const nextShadow=trial.current_shadow(tracer);
          let conflict=false;
          if(!shadowPreserved(shadow,nextShadow)){
            conflict=true;reason='会加重邻牙倒凹或丢失覆盖';
            for(let j=0;j<n;j++)if(shadow[8+j]<=.02||nextShadow[8+j]<=.02)demand[j]=-1;
          }
          const minima=[NaN,NaN];
          for(const [s,values] of neighbors.entries()){
            if(!values.length)continue;
            const next=trial.contact_samples(tracer,s);
            minima[s]=next[0];
            if(Math.abs(next[0]-values[0])<0.0005)continue;
            conflict=true;reason='会改变已有邻接接触';
            for(let j=0;j<n;j++){
              if(values[j+1]<=values[0]+.02||next[j+1]<=next[0]+.02)demand[j]=-1;
            }
          }
          if(conflict)continue;
          const nextCrossings=trial.antagonist_crossings(tracer);
          if(!antagonistPreserved(crossings,nextCrossings)){
            reason='静态对颌相交面增多或相交复核数据丢失';break;
          }
          const nextFlanks=flanks.length?checkFlanks(trial,minima):flanks;
          if(!crossingsPreserved(flanks,nextFlanks)){
            reason='局部分牙交叉面增多或复核数据丢失';break;
          }
          for(let j=2;j<candidate.length;j+=3)depth=Math.max(depth,Math.abs(candidate[j]-base[start+j]));
          current=after;signed=nextSigned;shadow=nextShadow;flanks=nextFlanks;crossings=nextCrossings;accepted++;
          continue pass;
        } finally {trial.free()}
      }
    }
    break;
  }
  if(!accepted)throw Error('未应用，保留原冠。'+reason);
  const lockedConflicts=current.min.reduce((n,d,i)=>n+Number(d<0&&!current.covered[i]),0);
  const status='模拟最小间隙 '+before.worst.toFixed(4)+' → '+current.worst.toFixed(4)+' mm，'+
    '负间隙顶点 '+before.affected+' → '+current.affected+'。'+
    '已调整 '+accepted+' 轮，最大累计减量 '+depth.toFixed(3)+' mm。'+
    (current.unobserved?current.unobserved+' 个点缺少完整投影，已锁定，其中 '+lockedConflicts+' 点出现负间隙。':'')+
    (current.worst<0&&!current.covered[current.min.indexOf(current.worst)]?'最深干涉点缺少完整投影，请核对配准和对颌扫描范围。':'')+
    (!signed.length?'缺少静态对颌三维读数。':'')+
    (crossings===undefined?'缺少静态对颌相交复核。':crossings?'静态对颌仍有 '+crossings+' 个相交面。':'')+
    (neighbors.some(v=>!v.length)?'邻接测量不完整。':'')+
    (shadow.length&&(!Number.isFinite(shadow[0])||!Number.isFinite(shadow[1])||shadow[2])?'邻牙倒凹覆盖不完整。':'')+
    (current.affected?'仍有干涉，请复核。':'请复核静态接触及运动。')+'可撤销。';
  // Commit exactly the verified prefix of passes as one undo entry.
  return {result:ed.dynamic_relief_series(demands.subarray(0,n*accepted),upper),status};
}
