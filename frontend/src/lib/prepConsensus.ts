// A proposal never assigns an FDI. A detected plateau must agree with the
// requested region, the visible jaw and a family of surface-traced margins.
export type Point3 = [number, number, number];
type Surface = { positions: Float32Array; indices: Uint32Array; bounds: ArrayLike<number> };
type Candidate = { point: Point3; score: number };
const step = .25;
// Approximate posterior tooth zones along the normalised AP extent of a
// complete arch, from the anterior border. This only bounds the search and
// rules out ambiguous FDI assignments; it cannot establish a tooth identity.
const zones = [.285,.425,.59,.78,.93];
const directions = Array.from({length: 24}, (_, i) =>
  [Math.cos(i * Math.PI / 12), Math.sin(i * Math.PI / 12)]);

// Orthographic visibility along the scanner's occlusal Z direction. Sample
// actual triangles (including nonuniform scans), never bridge missing data.
function raster({positions: p, indices: f, bounds: b}: Surface, sign: number) {
  const w = Math.ceil((b[3] - b[0]) / step) + 1;
  const h = Math.ceil((b[4] - b[1]) / step) + 1;
  if (!(w > 0 && h > 0 && w * h < 400000)) return;
  const z = new Float32Array(w * h).fill(-Infinity);
  let pixelBudget = 32_000_000;
  for (let t = 0; t < f.length; t += 3) {
    const a=3*f[t], c=3*f[t+1], d=3*f[t+2];
    const x=(p[a]-b[0])/step, y=(p[a+1]-b[1])/step;
    const dx=(p[c]-p[a])/step, dy=(p[c+1]-p[a+1])/step;
    const ex=(p[d]-p[a])/step, ey=(p[d+1]-p[a+1])/step;
    const det = dx*ey-dy*ex;
    if (Math.abs(det)<1e-10) continue;
    const xl=Math.ceil(x+Math.min(0,dx,ex)), xr=Math.floor(x+Math.max(0,dx,ex));
    const yl=Math.ceil(y+Math.min(0,dy,ey)), yr=Math.floor(y+Math.max(0,dy,ey));
    pixelBudget -= (xr-xl+1)*(yr-yl+1);
    if (pixelBudget<0) return; // Excessively folded or broken input; keep manual selection.
    for (let j=yl;j<=yr;j++) for (let i=xl;i<=xr;i++) {
      const u=((i-x)*ey-(j-y)*ex)/det, v=(dx*(j-y)-dy*(i-x))/det;
      if(u<0 || v<0 || u+v>1) continue;
      const k=j*w+i;
      z[k]=Math.max(z[k],sign*((1-u-v)*p[a+2]+u*p[c+2]+v*p[d+2]));
    }
  }
  return {z,w,h};
}

// A preparation is an occlusal plateau surrounded by a steep descent.
// A single low or level area on a cusp, palate or cut surface is inadequate.
export function plateauSeeds(surface: Surface, tooth: number, pick?: Point3): Point3[] {
  const b=surface.bounds, number=tooth%10, quadrant=Math.floor(tooth/10);
  if (!Number.isInteger(tooth) || number<4 || number>8 || quadrant<1 || quadrant>4 ||
    (pick && (pick.length!==3 || !pick.every(Number.isFinite)))) return [];
  const sign=quadrant<3?-1:1, side=quadrant===2||quadrant===3?1:-1;
  const width=b[3]-b[0], depth=b[4]-b[1];
  if (!pick && (width<40 || width>100 || depth<32 || depth>85)) return [];
  const field=raster(surface, sign);
  if (!field) return [];
  const {w,h,z}=field;
  const centerY=zones[number-4];
  const molar=number>=6;
  const r=molar?2.25:1.5;
  const offsets=(radius:number)=>directions.map(([dx,dy])=>
    Math.round(radius*dx/step)+w*Math.round(radius*dy/step));
  const footprint=[offsets(r*.5), offsets(r)].flat();
  const rings=Array.from({length:10},(_,i)=>offsets(r+.45*i+.45));
  const pad=Math.ceil((r+4.5)/step);
  const candidates:Candidate[]=[];
  for(let j=pad;j<h-pad;j++) for(let i=pad;i<w-pad;i++){
    const k=j*w+i, center=z[k];
    if(!Number.isFinite(center)) continue;
    const x=b[0]+step*i, y=b[1]+step*j;
    if (pick) {
      if(Math.hypot(x-pick[0],y-pick[1],sign*center-pick[2])>7) continue;
    } else {
      const fx=side*((x-b[0])/width-.5), fy=(y-b[1])/depth;
      if(fx<.16 || fx>.46 || Math.abs(fy-centerY)>.145) continue;
    }
    let spread=0;
    for (const delta of footprint) {
      const e=z[k+delta]-center;
      spread+=e*e;
      if(spread>footprint.length*.46**2) break;
    }
    const rms=Math.sqrt(spread/footprint.length);
    if(!(rms<=.46))continue;
    let rim=0, drop=0, neighbours=0;
    for(let d=0;d<directions.length;d++){
      let loss=0, above=false;
      for(const ring of rings){
        const height=z[k+ring[d]];
        if(!Number.isFinite(height))break;
        loss=Math.max(loss,center-height);
        if(height>center+1)above=true;
      }
      if(above)neighbours++;
      if(loss>1.5)rim++;
      drop+=Math.min(loss,3);
    }
    if(rim<18 || neighbours<2) continue;
    const score=(rim+drop/3)/(2*directions.length)-rms;
    if(score>=.6) candidates.push({point:[x,y,sign*center],score});
  }
  candidates.sort((a,b)=>b.score-a.score);
  const peak=candidates[0];
  if(!peak || peak.score<.68) return [];
  const near=(a:Point3,b:Point3)=>Math.hypot(a[0]-b[0],a[1]-b[1]);
  // Use one physical plateau, not the height of its most prominent vertex.
  // Ambiguous nearby stumps must not silently swap the requested tooth.
  const onPlateau=(c:Candidate)=>near(c.point,peak.point)<(molar?4:3);
  const group=candidates.filter(onPlateau);
  if(group.length<12 || candidates.some(c=>c.score>peak.score-.10 && !onPlateau(c)))return [];
  const cx=group.reduce((v,c)=>v+c.point[0],0)/group.length;
  const cy=group.reduce((v,c)=>v+c.point[1],0)/group.length;
  if(!pick){
    // Conservative scanner-frame proposal only. Require an elevated anterior
    // arch and an opposing flank at the same depth in the *same* jaw.
    const fy=(cy-b[1])/depth;
    if(Math.abs(fy-centerY)>.078 || zones.some(y=>y!==centerY && Math.abs(fy-y)<=.078)) return [];
    let anterior=0, opposite=0;
    for(let j=0;j<h;j++) for(let i=0;i<w;i++){
      if(z[j*w+i]<sign*peak.point[2]+1) continue;
      if(Math.abs(i/w-.5)<.2 && j/h<.20) anterior++;
      if(side*(i/w-.5)<-.17 && Math.abs(j/h-fy)<.09) opposite++;
    }
    if(anterior<80 || opposite<80)return [];
  }
  const seeds:Point3[]=[];
  for(const [a,d] of [[0,0],[1,0],[-1,0],[0,1],[0,-1]]){
    const x=cx+a*.75, y=cy+d*.75;
    const i=Math.round((x-b[0])/step), j=Math.round((y-b[1])/step);
    const p:Point3=[b[0]+i*step,b[1]+j*step,z[j*w+i]*sign];
    if(!Number.isFinite(p[2]) || Math.abs(p[2]-peak.point[2])>.9) return [];
    seeds.push(p);
  }
  if (pick && Math.hypot(...pick.map((p,i)=>p-seeds[0][i]))>2.25) return [];
  return seeds;
}

export type TracedSeed = {point: Point3; curve: Float32Array; seat?: {depth:number;limit:number;tilt:number}};

// Symmetric mean closest-point discrepancy on uniformly sampled polylines.
// The medoid is an existing DentCraft contour. No averaged vertex is allowed
// to leave the scan, and the original margin survey still gates generation.
function samples(curve: Float32Array) {
  if (curve.length<9 || curve.length%3!==0) return;
  const count=curve.length/3, cumulative=[0];
  for(let i=0;i<count;i++){
    const a=3*i,b=3*((i+1)%count);
    cumulative.push(cumulative[i]+Math.hypot(curve[b]-curve[a],curve[b+1]-curve[a+1],curve[b+2]-curve[a+2]));
  }
  const length=cumulative[count];
  if(!(length>=12 && length<=55)) return;
  const points:Point3[]=[];
  let edge=0;
  for(let i=0;i<192;i++){
    const arc=length*i/192;
    while(edge<count-1 && cumulative[edge+1]<=arc) edge++;
    const f=(arc-cumulative[edge])/(cumulative[edge+1]-cumulative[edge]);
    const a=3*edge, b=3*((edge+1)%count);
    points.push([curve[a]*(1-f)+curve[b]*f, curve[a+1]*(1-f)+curve[b+1]*f, curve[a+2]*(1-f)+curve[b+2]*f]);
  }
  return points;
}

function discrepancy(a:Point3[],b:Point3[]) {
  let sum=0, outliers=0;
  for(const p of a){
    let best=Infinity;
    for(const q of b) best=Math.min(best,(q[0]-p[0])**2+(q[1]-p[1])**2+(q[2]-p[2])**2);
    if(best>.5**2)outliers++;
    sum+=Math.sqrt(best);
  }
  return outliers>.10*a.length ? Infinity : sum/a.length;
}

export function consensusSeed(traces: TracedSeed[]) {
  const valid=traces.flatMap(t=>{
    const points=samples(t.curve);
    return points?[{points,point:t.point,seat:t.seat}]:[];
  });
  if(valid.length<3)return null;
  const ranked=valid.map(({point,seat})=>({point,seat,votes:1,error:0}));
  for(let i=0;i<valid.length;i++)for(let j=0;j<i;j++){
    const a=valid[i].points,b=valid[j].points;
    const gap=Math.max(discrepancy(a,b),discrepancy(b,a));
    if(gap<=.18)for(const k of [i,j]) {ranked[k].votes++;ranked[k].error+=gap;}
  }
  // Only rank seating within the majority of mutually similar traces.
  // An isolated curve with perfect clearance must never win over the rim.
  const supported=ranked.filter(t=>t.votes>=Math.max(3,valid.length-1)
    && t.seat && t.seat.depth>=0 && t.seat.depth<=t.seat.limit && Number.isFinite(t.seat.tilt));
  if(supported.length) {
    supported.sort((a,b)=>a.seat!.depth-b.seat!.depth || a.seat!.tilt-b.seat!.tilt ||
      b.votes-a.votes || a.error-b.error);
    return supported[0].point;
  }
  ranked.sort((a,b)=>b.votes-a.votes || a.error-b.error);
  return ranked[0].votes>=3 ? ranked[0].point : null;
}
