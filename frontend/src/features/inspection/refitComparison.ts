import {contactColors, type CrownReview} from './crownReview.ts';
import {lowerBound} from './crownQuality.ts';

type Mesh={positions:Float32Array; indices:Uint32Array};
export type FitView='mesial'|'distal'|'antagonist'|'movement';
export type Targets={proximal:string;occlusal:string};
export type Movement={values:Float32Array;max:number;count:number};

// Compare template vertices only. Rebuilding a lining can shift every outer
// index, while a new retessellation can silently reuse the same vertex count.
export function outerMovement(before:Mesh,oldOffset:number,after:Mesh,offset:number):Movement|null {
  const n=after.positions.length/3;
  if(!Number.isInteger(n)||!Number.isInteger(oldOffset)||!Number.isInteger(offset)||
    oldOffset<0||offset<0||offset>=n||n-offset!==before.positions.length/3-oldOffset)return null;
  const next=(a:Uint32Array,k:number,base:number)=>{
    while(k<a.length&&(a[k]<base||a[k+1]<base||a[k+2]<base))k+=3;
    return k;
  };
  const a=before.indices,b=after.indices;
  let i=next(a,0,oldOffset),j=next(b,0,offset);
  if(i===a.length||a.length%3||b.length%3)return null;
  while(i<a.length && j<b.length) {
    for(let k=0;k<3;k++)if(a[i+k]-oldOffset!==b[j+k]-offset||b[j+k]>=n)return null;
    i=next(a,i+3,oldOffset);
    j=next(b,j+3,offset);
  }
  if(i!==a.length||j!==b.length)return null;
  const p=before.positions,q=after.positions;
  const values=new Float32Array(n).fill(NaN);
  let max=0,count=0;
  for(let k=offset;k<n;k++){
    const u=3*(k-offset+oldOffset),v=3*k;
    const d=Math.hypot(p[u]-q[v],p[u+1]-q[v+1],p[u+2]-q[v+2]);
    if(!Number.isFinite(d))return null;
    values[k]=d;
    if(d>=0.001)count++;
    max=Math.max(max,d);
  }
  return {values,max,count};
}

export function targetRows(report:CrownReview|undefined,targets:Targets) {
  const row=(key:Exclude<FitView,'movement'>,name:string,value?:number|null)=>{
    const target=key==='antagonist'?+targets.occlusal:+targets.proximal;
    const measured=value!=null&&Number.isFinite(value)?value:null;
    const limit=key==='antagonist'?null:lowerBound(report,key);
    return {key,name,measured,target,limit,delta:measured===null||limit!==null?null:measured-target};
  };
  return [row('mesial','近中',report?.mesial?.minimum),row('distal','远中',report?.distal?.minimum),
    row('antagonist','对颌',report?.antagonist)];
}

export function fitOverlay(view:FitView|null,report:CrownReview|undefined,targets:Targets,move?:Movement|null) {
  if(!view)return null;
  if(view!=='movement'){
    const values=view==='antagonist'?report?.opposingValues:report?.[view]?.values;
    const target=view==='antagonist'?+targets.occlusal:+targets.proximal;
    return values?{values,colors:contactColors(values,target)}:null;
  }
  if(!move)return null;
  const {values,max}=move;
  const colors=new Float32Array(values.length*3);
  for(let i=0;i<values.length;i++){
    if(!Number.isFinite(values[i])){colors.set([1,.95,.80],3*i);continue}
    const t=values[i]/Math.max(.001,max);
    colors.set([.06+.94*t,.40+.38*t,.90-.84*t],3*i);
  }
  return {values,colors};
}
