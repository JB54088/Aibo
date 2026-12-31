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
export type Frame = {step:number; pose:number[]; values:Float32Array; minimum:number|null;
  worstStep?:number; missingT?:Float32Array};
export type Query = {motion:Excursion; guidance:Guidance; lowerBounds:number[]};
export type Surface = {
  xyz:Float32Array; triangles:Uint32Array; points:Float32Array; upper:boolean;
};

// Retain every player frame. Resolve contacts between adjacent frames at
// 0.05 mm of incisal travel on sliding paths and 0.125 mm over the first
// 2 mm of opening. The review also clips each chord against the scan.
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
  const scale=Math.min(7,550/Math.max(x1-x0,y1-y0));
  const width=Math.floor((x1-x0)*scale)+1, height=Math.floor((y1-y0)*scale)+1;
  // Pack cell lists consecutively. The last list contains wide triangles
  // that are cheaper to test once than to duplicate across the entire grid.
  const wide=width*height;
  const offsets=new Uint32Array(wide+2);
  function buildGrid(entries?:Uint32Array){
    const cursor=entries?offsets.slice():offsets;
    const add=(cell:number,face:number)=>{
      if(entries)entries[cursor[cell]++]=face;
      else cursor[cell+1]++;
    };
    for(let i=0;i<triangles.length;i+=3) {
      const a=triangles[i]*3, b=triangles[i+1]*3, c=triangles[i+2]*3;
      const left=Math.floor((Math.min(xyz[a],xyz[b],xyz[c])-x0)*scale);
      const right=Math.floor((Math.max(xyz[a],xyz[b],xyz[c])-x0)*scale);
      const top=Math.floor((Math.min(xyz[a+1],xyz[b+1],xyz[c+1])-y0)*scale);
      const bottom=Math.floor((Math.max(xyz[a+1],xyz[b+1],xyz[c+1])-y0)*scale);
      if((right-left+1)*(bottom-top+1)>2048){add(wide,i);continue}
      for(let y=top;y<=bottom;y++)for(let x=left;x<=right;x++)add(y*width+x,i);
    }
  }
  buildGrid();
  for(let i=1;i<offsets.length;i++)offsets[i]+=offsets[i-1];
  const entries=new Uint32Array(offsets[wide+1]), hasWide=Number(offsets[wide+1]>offsets[wide]);
  buildGrid(entries);
  const sign=upper?1:-1;
  // A plane is affine along a chord. Clip its projected chord by each
  // barycentric half-space, then test both extrema. Keep the union of
  // covered intervals too: two valid ends can straddle a hole in the scan.
  const tested=new Uint32Array(triangles.length/3);
  let serial=0;
  const intervals:number[]=[];
  return (pose:number[],step:number,samples:Float32Array=points,from?:{pose:number[];step:number}):Frame=>{
    const m=relativePose(pose,upper), p=from?relativePose(from.pose,upper):m;
    const values=new Float32Array(samples.length/3).fill(NaN);
    let missingT:Float32Array|undefined, minimum=Infinity, worstStep=step;
    for(let i=0;i<samples.length;i+=3) {
      const a=samples[i], b=samples[i+1], c=samples[i+2];
      const x=m[0]*a+m[1]*b+m[2]*c+m[3], y=m[4]*a+m[5]*b+m[6]*c+m[7];
      const sx=from?p[0]*a+p[1]*b+p[2]*c+p[3]:x, sy=from?p[4]*a+p[5]*b+p[6]*c+p[7]:y;
      if(Math.max(sx,x)<x0||Math.min(sx,x)>x1||Math.max(sy,y)<y0||Math.min(sy,y)>y1)continue;
      const z=sign*(m[8]*a+m[9]*b+m[10]*c+m[11]);
      const sz=from?sign*(p[8]*a+p[9]*b+p[10]*c+p[11]):z;
      const left=Math.max(0,Math.floor((Math.min(sx,x)-x0)*scale));
      const right=Math.min(width-1,Math.floor((Math.max(sx,x)-x0)*scale));
      const top=Math.max(0,Math.floor((Math.min(sy,y)-y0)*scale));
      const bottom=Math.min(height-1,Math.floor((Math.max(sy,y)-y0)*scale));
      const dedupe=left!==right||top!==bottom;
      if(dedupe&&++serial===0xffffffff){tested.fill(0);serial=1}
      let start=Infinity,end=Infinity,interior=Infinity,at=1,reach=0,n=0;
      const stride=right-left+1, cells=stride*(bottom-top+1);
      for(let cell=0;cell<cells+hasWide;cell++){
        const key=cell===cells?wide:(top+Math.floor(cell/stride))*width+left+cell%stride;
        for(let k=offsets[key];k<offsets[key+1];k++){
          const f=entries[k];
          if(dedupe){
            if(tested[f/3]===serial)continue;
            tested[f/3]=serial;
          }
          const ia=triangles[f]*3,ib=triangles[f+1]*3,ic=triangles[f+2]*3;
          const ax=xyz[ia],ay=xyz[ia+1];
          const ex=xyz[ib]-ax, ey=xyz[ib+1]-ay, fx=xyz[ic]-ax, fy=xyz[ic+1]-ay;
          const det=ex*fy-ey*fx;
          if(Math.abs(det)<1e-12)continue;
          const dx=x-ax,dy=y-ay;
          const u=(dx*fy-dy*fx)/det, v=(ex*dy-ey*dx)/det, w=1-u-v;
          const u0=from?((sx-ax)*fy-(sy-ay)*fx)/det:u;
          if(u < -1e-7&&u0 < -1e-7)continue;
          const v0=from?(ex*(sy-ay)-ey*(sx-ax))/det:v;
          if(v < -1e-7&&v0 < -1e-7)continue;
          const w0=1-u0-v0;
          if(w < -1e-7&&w0 < -1e-7)continue;
          let lo=0,hi=1;
          if(u0 < -1e-7)lo=u0/(u0-u);else if(u < -1e-7)hi=u0/(u0-u);
          if(v0 < -1e-7)lo=Math.max(lo,v0/(v0-v));else if(v < -1e-7)hi=Math.min(hi,v0/(v0-v));
          if(w0 < -1e-7)lo=Math.max(lo,w0/(w0-w));else if(w < -1e-7)hi=Math.min(hi,w0/(w0-w));
          if(lo>hi)continue;
          const az=xyz[ia+2],ez=xyz[ib+2]-az,fz=xyz[ic+2]-az;
          const d=z-sign*(az+u*ez+v*fz);
          if(hi===1)end=Math.min(end,d);
          if(!from)continue;
          const d0=sz-sign*(az+u0*ez+v0*fz);
          if(lo===0)start=Math.min(start,d0);
          const t=d0<=d?lo:hi, gap=d0+(d-d0)*t;
          if(t>0&&t<1&&gap<interior){interior=gap;at=t}
          if(lo<=reach+1e-9)reach=Math.max(reach,hi);
          else if(hi>reach){intervals[n++]=lo;intervals[n++]=hi}
        }
      }
      // Keep ties at actual frames. A plateau spanning a scheduled sample
      // contributes once there, not again at the following interval.
      const between=Math.fround(interior)<Math.fround(Math.min(start,end));
      const value=Math.fround(between?interior:end);
      if(!Number.isFinite(value))continue;
      const j=i/3;
      values[j]=value;
      if(value<minimum){
        minimum=value;
        worstStep=between&&from?from.step+(step-from.step)*at:step;
      }
      let missing=Number.isFinite(end)?NaN:1;
      if(Number.isFinite(start)&&Number.isFinite(end)&&reach<1){
        // Intervals arrive in face order. Stop when no other interval
        // extends the covered prefix and probe the first missed interval.
        while(reach<1){
          let next=1,extended=reach;
          for(let r=0;r<n;r+=2){
            if(intervals[r]<=reach+1e-9)extended=Math.max(extended,intervals[r+1]);
            else next=Math.min(next,intervals[r]);
          }
          if(extended<=reach){missing=(reach+next)/2;break}
          reach=extended;
        }
      }
      if(Number.isFinite(missing)){
        (missingT??=new Float32Array(values.length).fill(NaN))[j]=missing;
      }
    }
    return {step,pose,values,minimum:Number.isFinite(minimum)?minimum:null,worstStep,missingT};
  };
}

// Sweep in the opposing scan frame. Translation is exact; hinge and lateral
// arcs are piecewise linear between the existing simulated poses.
export function* reviewFrames(sample:ReturnType<typeof indexOpposition>,query:Query,points?:Float32Array){
  let from:{pose:number[];step:number}|undefined;
  for(const step of reviewSteps(query.motion)){
    const pose=jawPose(query,step);
    yield sample(pose,step,points,from);
    from={pose,step};
  }
}

export function mergeMinimum(acc:Float32Array, next:Float32Array) {
  for(let i=0;i<next.length;i++)
    if(Number.isFinite(next[i]) && (!Number.isFinite(acc[i]) || next[i]<acc[i])) acc[i]=next[i];
}
