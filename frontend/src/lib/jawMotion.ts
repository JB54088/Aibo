// Coordinates are in mm. In the demo +Z is superior, -Y anterior, +X patient left.
// These are kinematic preview settings, not measured joint positions.
export const steps = 60;
export const excursions = {
  open: {label:'开合', mm:15}, forward:{label:'前伸', mm:6},
  left:{label:'左侧移', mm:6}, right:{label:'右侧移', mm:6},
};
export type Excursion = keyof typeof excursions;
export type Guidance = {angle:number; lift:number; reverse:boolean};
export const initialGuidance:Guidance = {angle:10, lift:0, reverse:false};
export type Frame = {step:number; pose:number[]; values:Float32Array; minimum:number|null};
export type Query = {motion:Excursion; guidance:Guidance; lowerBounds:number[]};
export type Surface = {
  xyz:Float32Array; triangles:Uint32Array; points:Float32Array; upper:boolean;
};

// Retain every player frame. Resolve contacts between adjacent frames at
// 0.05 mm of incisal travel on sliding paths and 0.125 mm over the first
// 2 mm of opening. These remain discrete samples of a simulated trajectory.
function sweepSteps(refined:number):readonly number[] {
  const out:number[]=[];
  for(let i=0;i<=steps;i++){
    out.push(i);
    if(i<refined)out.push(i+.5);
  }
  return Object.freeze(out);
}
const opening=sweepSteps(Math.ceil(2*steps/excursions.open.mm)), sliding=sweepSteps(steps);
export const reviewSteps=(motion:Excursion)=>motion==='open'?opening:sliding;

// Row-major 3x4 rigid transform applied to the entire mandible. The opening
// parameter is vertical displacement at the reference incisal point, not at every tooth.
export function jawPose(q:Query, step:number) {
  const {motion,lowerBounds:b,guidance:{angle,lift,reverse}} = q;
  const d = step / steps * excursions[motion].mm;
  const front = reverse ? 1 : -1;
  const midX = (b[0]+b[3])/2, frontY = reverse ? b[4] : b[1];
  const depth = b[4]-b[1], arm = Math.max(70,depth+30);
  const pivotY = frontY-front*arm, pivotZ = b[5]+22;
  const drop = d*Math.tan(angle*Math.PI/180);
  if (motion === 'open') {
    // At the incisal reference point the vertical drop is L sin(a) - h (1-cos(a)).
    const a = -front*(Math.asin((d+22)/Math.hypot(arm,22))-Math.atan2(22,arm));
    const s = Math.sin(a), c = Math.cos(a);
    return [1,0,0,0, 0,c,-s,(1-c)*pivotY+s*pivotZ, 0,s,c,lift-s*pivotY+(1-c)*pivotZ];
  }
  if (motion === 'forward') return [1,0,0,0, 0,1,0,front*d, 0,0,1,lift-drop];
  const side = motion === 'left' ? 1 : -1;
  const halfWidth = Math.max(45,(b[3]-b[0])/2+15);
  const pivotX = midX-front*side*halfWidth;
  const a = side*(Math.asin((d-halfWidth)/Math.hypot(arm,halfWidth))+Math.atan2(halfWidth,arm));
  const s = Math.sin(a), c = Math.cos(a);
  return [c,-s,0,(1-c)*pivotX+s*pivotY, s,c,0,-s*pivotX+(1-c)*pivotY, 0,0,1,lift-drop];
}

// Query upper crowns in lower-local coordinates, lower crowns in upper-local
// coordinates. This is the exact inverse of the transform used by the renderer.
export function relativePose(m:number[], upper:boolean) {
  if (!upper) return m;
  const t = (i:number) => -(m[i]*m[3]+m[i+4]*m[7]+m[i+8]*m[11]);
  return [m[0],m[4],m[8],t(0), m[1],m[5],m[9],t(1), m[2],m[6],m[10],t(2)];
}

// Project along the opposing scan's local Z axis. Index projected triangles once,
// then evaluate their planes at the exact sample XY, without raster quantization.
// The occlusal envelope uses the highest lower / lowest upper intersection.
// Unlike a nearest-distance test this gives a signed directional clearance.
export function indexOpposition({xyz,triangles,points,upper}:Surface) {
  let x0=Infinity, y0=Infinity, x1=-Infinity, y1=-Infinity;
  for (let i=0;i<triangles.length;i++) {
    const v=triangles[i]*3;
    x0=Math.min(x0,xyz[v]); x1=Math.max(x1,xyz[v]);
    y0=Math.min(y0,xyz[v+1]); y1=Math.max(y1,xyz[v+1]);
  }
  if (![x0,x1,y0,y1].every(Number.isFinite) || !points.length || x0>=x1 || y0>=y1)
    throw Error('缺少可检测的对颌表面或牙冠外表面');
  // Limit memory on scans with unusual units and on long, thin triangles.
  const scale=Math.min(3,400/Math.max(x1-x0,y1-y0));
  const width=Math.floor((x1-x0)*scale)+1, height=Math.floor((y1-y0)*scale)+1;
  const bins: number[][] = Array.from({length:width*height},()=>[]);
  const wide:number[]=[];
  for(let i=0;i<triangles.length;i+=3) {
    const a=triangles[i]*3, b=triangles[i+1]*3, c=triangles[i+2]*3;
    const left=Math.floor((Math.min(xyz[a],xyz[b],xyz[c])-x0)*scale);
    const right=Math.floor((Math.max(xyz[a],xyz[b],xyz[c])-x0)*scale);
    const top=Math.floor((Math.min(xyz[a+1],xyz[b+1],xyz[c+1])-y0)*scale);
    const bottom=Math.floor((Math.max(xyz[a+1],xyz[b+1],xyz[c+1])-y0)*scale);
    if((right-left+1)*(bottom-top+1)>2048) {wide.push(i);continue}
    for(let y=top;y<=bottom;y++) for(let x=left;x<=right;x++) bins[y*width+x].push(i);
  }
  const sign=upper?1:-1;
  const surfaceZ=(list:number[],x:number,y:number, best:number)=>{
    for(let k=0;k<list.length;k++) {
      const i=list[k], a=triangles[i]*3, b=triangles[i+1]*3, c=triangles[i+2]*3;
      const ex=xyz[b]-xyz[a], ey=xyz[b+1]-xyz[a+1];
      const fx=xyz[c]-xyz[a], fy=xyz[c+1]-xyz[a+1];
      const det=ex*fy-ey*fx;
      if(Math.abs(det)<1e-12) continue;
      const dx=x-xyz[a], dy=y-xyz[a+1];
      const u=(dx*fy-dy*fx)/det, v=(ex*dy-ey*dx)/det;
      if(u < -1e-7 || v < -1e-7 || u+v>1.0000001) continue;
      const az=xyz[a+2];
      best=Math.max(best,sign*(az+u*(xyz[b+2]-az)+v*(xyz[c+2]-az)));
    }
    return best;
  };
  // Candidate crowns can reuse this index and probe only modified vertices.
  return (pose:number[], step:number, samples:Float32Array=points):Frame=>{
    const m=relativePose(pose,upper);
    const values=new Float32Array(samples.length/3).fill(NaN);
    let minimum=Infinity;
    for(let i=0;i<samples.length;i+=3) {
      const a=samples[i], b=samples[i+1], c=samples[i+2];
      const x=m[0]*a+m[1]*b+m[2]*c+m[3], y=m[4]*a+m[5]*b+m[6]*c+m[7];
      if (x<x0 || x>x1 || y<y0 || y>y1) continue;
      const bin=bins[Math.floor((y-y0)*scale)*width+Math.floor((x-x0)*scale)];
      let z=surfaceZ(bin,x,y,-Infinity);
      if(wide.length) z=surfaceZ(wide,x,y,z);
      if(!Number.isFinite(z)) continue;
      const gap=sign*(m[8]*a+m[9]*b+m[10]*c+m[11])-z;
      values[i/3]=gap;
      minimum=Math.min(minimum,gap);
    }
    return {step,pose,values,minimum:Number.isFinite(minimum)?minimum:null};
  };
}

export function mergeMinimum(acc:Float32Array, next:Float32Array) {
  for(let i=0;i<next.length;i++)
    if(Number.isFinite(next[i]) && (!Number.isFinite(acc[i]) || next[i]<acc[i])) acc[i]=next[i];
}
