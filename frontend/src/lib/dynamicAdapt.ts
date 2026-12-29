import { restore_crown_draft, type CrownEditor, type ImportedMesh, type MarginTracerHandle } from '../../generated/wasm/aier_core.js';
import { excursions, indexOpposition, jawPose, steps, type Excursion, type Guidance, type Surface } from './jawMotion.ts';

export type DynamicRequest = { tooth:number; opposing:number; guidance:Guidance; occlusal:number };
const motions = Object.keys(excursions) as Excursion[];
const maxReduction = 0.35;

// Use the simulator's directional convention. Negative projection is a
// measured interference. Missing rays must never be treated as free space.
export function motionEnvelope(surface:Surface, lowerBounds:number[], guidance:Guidance) {
  const sample=indexOpposition(surface);
  const n=surface.points.length/3;
  const min=new Float32Array(n).fill(Infinity);
  const covered=new Uint8Array(n).fill(1);
  let zero:Float32Array|undefined;
  const paths=motions.map(motion=>{
    let worst=Infinity, count=0, energy=0, missing=0;
    for(let i=0;i<=steps;i++){
      const frame=sample(jawPose({motion,lowerBounds,guidance},i),i);
      zero??=frame.values;
      for(let j=0;j<n;j++){
        const d=frame.values[j];
        if(!Number.isFinite(d)){
          covered[j]=0;
          missing++;
          continue;
        }
        min[j]=Math.min(min[j],d);
        worst=Math.min(worst,d);
        if(d<0){ count++; energy+=d*d; }
      }
    }
    return {motion,worst,count,energy,missing};
  });
  const worst=Math.min(...paths.map(p=>p.worst));
  const affected=min.reduce((sum,d)=>sum+Number(d<0),0);
  const unobserved=covered.reduce((sum,c)=>sum+1-c,0);
  return {paths,min,zero:zero!,covered,worst,affected,unobserved};
}
type Envelope=ReturnType<typeof motionEnvelope>;

export function reliefDemand(before:Envelope, target:number, signed:Float32Array){
  const n=before.min.length;
  const out=new Float64Array(n);
  if(signed.length && signed.length!==n+1) throw Error('对颌三维距离与牙冠顶点不匹配');
  for(let i=0;i<n;i++){
    if(!before.covered[i]){ out[i]=-1; continue; }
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
export function improvedMotion(before:Envelope,after:Envelope){
  let improved=false;
  for(let j=0;j<before.paths.length;j++){
    const a=before.paths[j],b=after.paths[j];
    if(b.missing>a.missing || b.count>a.count || b.worst<Math.min(0,a.worst) || b.energy>a.energy)return false;
    if(b.count<a.count || (a.worst<0 && b.worst-a.worst>=0.0001)) improved=true;
  }
  for(let i=0;i<before.min.length;i++){
    if(before.covered[i] && !after.covered[i])return false;
    if(after.min[i]<Math.min(0,before.min[i]))return false;
  }
  return improved;
}

export function adaptDynamic(ed:CrownEditor,tracer:MarginTracerHandle,sources:ImportedMesh[],args:DynamicRequest){
  const {tooth,opposing,guidance,occlusal}=args;
  if(!Number.isInteger(tooth)||tooth<11||tooth>48||tooth%10<1||tooth%10>8||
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
  const surface={upper,xyz:opposite.positions(),triangles:opposite.indices()};
  const evaluate=(xyz:Float32Array)=>motionEnvelope({...surface,points:xyz.subarray(ed.outer_offset*3)},low,guidance);
  const before=evaluate(base);
  if(!Number.isFinite(before.worst))throw Error('对颌投影未覆盖此冠，请复核双颌配准');
  if(!before.affected)throw Error('可测区域未发现负间隙，保留原冠。请复核投影覆盖及静态接触');
  const signed=ed.contact_samples(tracer,2);
  const demand=reliefDemand(before,Math.max(0,occlusal),signed);
  if(!demand.some(x=>x>0))throw Error('干涉区域缺少完整的路径投影，保留原冠');
  // A failed preview must not pop a previous undo or change a painted mask.
  // The snapshot includes double precision positions, indices and wall data.
  const snapshot=ed.crown_draft();
  const neighbors=[0,1].map(s=>ed.contact_samples(tracer,s)[0]);
  let reason='干涉未改善或覆盖下降';
  for(const fraction of [1,0.5,0.25]){
    // Opening rotates the local query direction. A vertex at the scan edge
    // can slip out of the projection after an axial reduction. Freeze it and
    // recompute the transition around it before shrinking the whole solution.
    for(let attempt=0;attempt<2;attempt++){
      const requested=demand.map(h=>h<0?h:h*fraction);
      const trial=restore_crown_draft(snapshot);
      try {
        let preview;
        try{ preview=trial.dynamic_relief(requested,upper); }
        catch(error){ reason=String(error); break; }
        const candidate=preview.positions();
        preview.free();
        const after=evaluate(candidate);
        let lost=false;
        for(let j=0;j<before.covered.length;j++){
          if(before.covered[j]&&!after.covered[j]){ demand[j]=-1;lost=true; }
        }
        if(lost){ reason='调整后投影覆盖下降';continue; }
        if(!improvedMotion(before,after)){ reason='干涉未改善或投影覆盖下降'; break; }
        if(signed.length){
          const d=trial.contact_samples(tracer,2)[0];
          if(!Number.isFinite(d)||d<Math.min(signed[0],Math.max(occlusal,0))){
            reason='对颌三维间隙将进一步减小';break;
          }
        }
        if(neighbors.some((v,s)=>v!==undefined && !(Math.abs(trial.contact_samples(tracer,s)[0]-v)<0.0005))){
          reason='会改变已有邻接接触';break;
        }
        const status='模拟最小间隙 '+before.worst.toFixed(4)+' → '+after.worst.toFixed(4)+' mm，'+
          '负间隙顶点 '+before.affected+' → '+after.affected+'。'+
          (after.unobserved?after.unobserved+' 个点缺少完整投影，已锁定。':'')+
          (after.affected?'仍有干涉，请复核。':'请复核静态接触及运动。')+'可撤销。';
        // Synchronous Worker task. Replay the same deterministic constrained
        // solve on the editor once, leaving a single undo entry.
        return {result:ed.dynamic_relief(requested,upper),status};
      } finally {trial.free()}
    }
  }
  throw Error('未应用，保留原冠。'+reason);
}
