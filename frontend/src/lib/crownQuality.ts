import type {CrownReview} from './crownReview.ts';

type Side='mesial'|'distal';
type Level='blocked'|'critical'|'review'|'pending'|'checked';
export type Quality={level:Level; title:string; findings:string[]; pending:string[]};

export function lowerBound(r:CrownReview|undefined,side:Side) {
  const f=r?.flanks?.find(x=>x.side===side);
  return f?.overRange && f.limit!=null && Number.isFinite(f.limit) && f.limit>0 ? -f.limit : null;
}

export function flankDistance(r:CrownReview|undefined,side:Side,preview?:number|null) {
  const v=preview===undefined?r?.[side]?.minimum:preview;
  if(v==null||!Number.isFinite(v))return '未测';
  const f=r?.flanks?.find(x=>x.side===side);
  const limit=preview===undefined ? lowerBound(r,side) :
    f?.limit!=null&&f.limit>0&&v<=-f.limit ? -f.limit : null;
  return (limit===null?v.toFixed(3):'≤ '+limit.toFixed(3))+' mm';
}

// A negative prescribed proximal contact is intentional. A scan triangle
// crossing alone cannot identify tissue, or prove a specified contact is bad.
// Classification prioritizes findings and never bypasses the export gate.
export function classifyReview(r:CrownReview):Quality {
  const issues=r.issues??[];
  const pending:string[]=issues.filter(s=>s==='牙模装配尚未完成核查'||s==='就位路径未完成核查');
  if(!r.complete)pending.unshift('完整检测待完成');
  const hard:string[]=[], severe:string[]=[];
  if(r.closed===false)hard.push('网格未封闭');
  if(r.selfIntersection)hard.push('牙冠网格自交');
  if(r.wall?.failed)severe.push('低于局部厚度要求 '+r.wall.failed+' 点');
  if((r.shadow?.rim??0)<-.0005)severe.push('固定颈缘存在干涉');
  if(r.antagonistCrossings)severe.push('对颌相交 '+r.antagonistCrossings+' 面');
  else if(r.opposingEstimate?.overRange)severe.push('对颌负间隙超过测距范围');
  else if((r.antagonist??0)<0||(r.staticGap?.min??0)<0)severe.push('对颌出现负间隙，检查配准和咬合面');
  if(r.paths?.some(p=>p.negatives>0))severe.push('运动路径存在负间隙');
  for(const f of r.flanks??[]){
    const label=f.side==='mesial'?'近中':'远中';
    if(f.overRange)severe.push(label+'超过测距范围');
    if(f.unclassifiedCrossings)severe.push(label+'与未分型组织相交 '+f.unclassifiedCrossings+' 面');
  }
  for(const side of ['mesial','distal'] as const){
    const d=r[side]?.minimum;
    if(d!=null&&d<Math.min(0,r.target.proximal)-.0005&&lowerBound(r,side)===null)
      severe.push((side==='mesial'?'近中':'远中')+'重叠超过设计值');
  }
  for(const text of issues)if(/^牙冠与(牙模|代型)(有重叠|在就位前接触)$/.test(text))severe.push(text);
  if(hard.length)return {level:'blocked',title:'禁止导出',findings:[...hard,...severe],pending};
  if(severe.length)return {level:'critical',title:'优先处理',findings:severe,pending};
  const findings=issues.filter(s=>!pending.includes(s));
  if(findings.length)return {level:'review',title:'需要复核',findings,pending};
  if(pending.length)return {level:'pending',title:'检测未完成',findings:[],pending};
  return {level:'checked',title:'自动检查完成',findings:[],pending:[]};
}
