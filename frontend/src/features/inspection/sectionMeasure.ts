// Section coordinates and distances are always in millimetres. The viewport
// transform is used only for picking and to keep the snap radius constant in pixels.
export type SectionPlane = {origin:number[];normal:number[];along?:number[]};
export type SectionMark = {a:number[];b:number[];mm:number};
export type Layer = 'prep'|'crown'|'inner'|'outer'|'minimum'|'uncertain'|'opposing';
export type XY = {x:number;y:number};
export type SectionPoint = XY & {layer?:Layer};
export type Edge = {layer:Layer; ax:number;ay:number;bx:number;by:number};
export type Snap = SectionPoint & {layer:Layer;edge:Edge};

function unit(v:number[]){
  const length=Math.hypot(v[0],v[1],v[2]);
  if(!(length>1e-12&&Number.isFinite(length)))throw Error('剖面方向无效');
  return [v[0]/length,v[1]/length,v[2]/length];
}
function dot(a:number[],b:number[]){
  return a[0]*b[0]+a[1]*b[1]+a[2]*b[2];
}

export function sectionBasis({origin,normal,along}:SectionPlane){
  const n=unit(normal);
  if(origin.length!==3||!origin.every(Number.isFinite))throw Error('剖面位置无效');
  // A drawn screen direction need not be exactly perpendicular to the
  // supplied plane normal. Re-orthogonalize it before measuring.
  const fallback=Math.hypot(n[0],n[1])>1e-8?[-n[1],n[0],0]:[n[2],0,-n[0]];
  let u=fallback;
  if(along){
    const component=dot(along,n);
    const candidate=n.map((c,i)=>along[i]-component*c);
    if(Math.hypot(...candidate)>1e-8)u=candidate;
  }
  const x=unit(u);
  // Screen Y points down.
  const y=unit([x[1]*n[2]-x[2]*n[1],x[2]*n[0]-x[0]*n[2],x[0]*n[1]-x[1]*n[0]]);
  const world=(p:XY)=>origin.map((c,i)=>c+p.x*x[i]+p.y*y[i]);
  const project=(p:ArrayLike<number>,i=0)=>{
    const a=p[i]-origin[0],b=p[i+1]-origin[1],c=p[i+2]-origin[2];
    return {x:a*x[0]+b*x[1]+c*x[2],y:a*y[0]+b*y[1]+c*y[2]};
  };
  return {world,project};
}
export type Basis=ReturnType<typeof sectionBasis>;

export function sectionMark(basis:Basis,a:XY,b:XY):SectionMark{
  return {a:basis.world(a),b:basis.world(b),mm:Math.hypot(a.x-b.x,a.y-b.y)};
}

// Split only triangles with an unambiguous wall assignment. Keep the
// mixed cervical seam on the original full crown trace, never call it a wall.
// The half-open plane rule and minimum line length mirror Rust slice_segments.
type Mesh={positions:Float32Array;indices:Uint32Array};
export function sliceLayers(mesh:Mesh,offset:number,plane:SectionPlane){
  if(!Number.isInteger(offset)||offset<=0||offset*3>=mesh.positions.length){
    return {inner:new Float32Array(),outer:new Float32Array()};
  }
  const inner:number[]=[],outer:number[]=[];
  sectionLines(mesh,plane,(_,a,b,c)=>{
    const lining=a<offset;
    if((b<offset)!==lining||(c<offset)!==lining)return null;
    return lining?inner:outer;
  });
  return {inner:Float32Array.from(inner),outer:Float32Array.from(outer)};
}

export function sliceSurface(mesh:Mesh,plane:SectionPlane):Float32Array{
  const all:number[]=[];
  sectionLines(mesh,plane,()=>all);
  return Float32Array.from(all);
}

// Order only the reference copy for two indexed draw calls (grey and amber).
// Keep residuals paired with their original triangle, including after sorting.
export function referenceGroups(indices:Uint32Array,faceErrors:Float32Array){
  if(!indices.length||indices.length!==faceErrors.length*3)throw Error('最小厚度面缺少误差记录');
  let count=0,total=0;
  for(let i=0;i<faceErrors.length;i++){
    const d=faceErrors[i];
    if(!Number.isFinite(d)||Math.abs(d)>.02)continue;
    total+=d*d;
    if(count!==i){
      faceErrors[i]=faceErrors[count];
      faceErrors[count]=d;
      for(let j=0;j<3;j++){
        const v=indices[3*i+j];
        indices[3*i+j]=indices[3*count+j];
        indices[3*count+j]=v;
      }
    }
    count++;
  }
  const usableRms=count?Math.sqrt(total/count):Infinity;
  if(usableRms>=.01)throw Error('可测区域精度不足，无法提供最小厚度参考面，请复核内冠与边缘线。');
  return {uncertainFaces:faceErrors.length-count,usableRms};
}

export function sliceReference(mesh:Mesh & {faceErrors:Float32Array},plane:SectionPlane){
  const minimum:number[]=[],uncertain:number[]=[];
  sectionLines(mesh,plane,face=>{
    const error=mesh.faceErrors[face];
    return Number.isFinite(error)&&Math.abs(error)<=.02?minimum:uncertain;
  });
  return {minimum:Float32Array.from(minimum),uncertain:Float32Array.from(uncertain)};
}

function sectionLines(mesh:Mesh,plane:SectionPlane,collect:(face:number,a:number,b:number,c:number)=>number[]|null){
  const {positions:p,indices}=mesh;
  const n=unit(plane.normal),o=plane.origin;
  const distances=new Float64Array(p.length/3);
  for(let i=0;i<distances.length;i++){
    distances[i]=(p[3*i]-o[0])*n[0]+(p[3*i+1]-o[1])*n[1]+(p[3*i+2]-o[2])*n[2];
  }
  const hit=new Float64Array(6);
  for(let i=0;i+2<indices.length;i+=3){
    const a=indices[i],b=indices[i+1],c=indices[i+2];
    if((distances[a]>0)===(distances[b]>0)&&(distances[a]>0)===(distances[c]>0))continue;
    const output=collect(i/3,a,b,c);
    if(!output)continue;
    let count=0;
    for(let j=0;j<3;j++){
      const v=indices[i+j],w=indices[i+(j+1)%3],dv=distances[v],dw=distances[w];
      if((dv>0)===(dw>0))continue;
      const t=dv/(dv-dw);
      for(let k=0;k<3;k++)hit[count++]=p[3*v+k]+(p[3*w+k]-p[3*v+k])*t;
    }
    if(count!==6)continue;
    const d2=(hit[0]-hit[3])**2+(hit[1]-hit[4])**2+(hit[2]-hit[5])**2;
    if(d2>1e-12&&Number.isFinite(d2))output.push(...hit);
  }
}

export function sectionEdges(basis:Basis,layer:Layer,segments?:Float32Array|null):Edge[]{
  const edges:Edge[]=[];
  if(!segments)return edges;
  for(let i=0;i+5<segments.length;i+=6){
    const a=basis.project(segments,i),b=basis.project(segments,i+3);
    const d=(a.x-b.x)**2+(a.y-b.y)**2;
    if(Number.isFinite(d)&&d>1e-12)edges.push({layer,ax:a.x,ay:a.y,bx:b.x,by:b.y});
  }
  return edges;
}

// Continuous segment projection, with stable tie-breaking in layer order.
// Prefer identified walls over the same geometry duplicated on the full trace.
export function sectionSnap(edges:Edge[],p:XY,radius:number):Snap|null{
  if(!(radius>=0))return null;
  let best=radius*radius,result:Snap|null=null;
  for(const edge of edges){
    const {ax,ay,bx,by,layer}=edge;
    const dx=bx-ax,dy=by-ay,d2=dx*dx+dy*dy;
    if(!(d2>1e-12))continue;
    const t=Math.max(0,Math.min(1,((p.x-ax)*dx+(p.y-ay)*dy)/d2));
    const x=ax+dx*t,y=ay+dy*t;
    const delta=(x-p.x)**2+(y-p.y)**2;
    if(!Number.isFinite(delta)||delta>best)continue;
    if(result&&best-delta<1e-14&&!(layer==='uncertain'&&result.layer==='minimum'))continue;
    best=delta;
    result={x,y,layer,edge};
  }
  // Do not jump to a more distant valid part of the reference at a gap.
  return result?.layer==='uncertain'?null:result;
}

// A chord crossing a second wall (or the unclassified cervical seam) does
// not represent the local section. Suppress it instead of reporting the
// distance to another disconnected branch on the far side.
function crossesWall(a:XY,b:XY,walls:Edge[]){
  const ux=b.x-a.x,uy=b.y-a.y;
  const length=Math.hypot(ux,uy);
  if(length<=1e-6)return false;
  const end=1e-6/length;
  for(const e of walls){
    const vx=e.bx-e.ax,vy=e.by-e.ay;
    const det=ux*vy-uy*vx;
    if(Math.abs(det)<1e-14)continue;
    const wx=e.ax-a.x,wy=e.ay-a.y;
    const t=(wx*vy-wy*vx)/det;
    if(t<=end||t>=1-end)continue;
    const s=(wx*uy-wy*ux)/det;
    if(s>=-1e-8&&s<=1+1e-8)return true;
  }
  return false;
}

// Build once per section. Only show local unsigned distances from an outer
// point. Endpoints with missing coverage and branch junctions are ambiguous.
export function sectionDistances(edges:Edge[]){
  const inner=edges.filter(e=>e.layer==='inner');
  const reference=edges.filter(e=>e.layer==='minimum'||e.layer==='uncertain');
  const full=edges.filter(e=>e.layer==='crown');
  const walls=full.length?full:edges.filter(e=>e.layer==='inner'||e.layer==='outer');
  const degree=new Map<string,number>();
  const key=(layer:Layer,x:number,y:number)=>layer+':'+Math.round(x*1e6)+','+Math.round(y*1e6);
  const add=(k:string)=>degree.set(k,(degree.get(k)??0)+1);
  for(const {layer,ax,ay,bx,by} of edges){
    if(layer!=='inner'&&layer!=='outer'&&layer!=='minimum')continue;
    add(key(layer,ax,ay));add(key(layer,bx,by));
  }
  const covered=(layer:Layer,p:XY)=>(degree.get(key(layer,p.x,p.y))??2)===2;
  function distance(p:XY,targets:Edge[]){
    const hit=sectionSnap(targets,p,Infinity);
    if(!hit||!covered(hit.layer,hit)||crossesWall(p,hit,walls))return;
    return Math.hypot(hit.x-p.x,hit.y-p.y);
  }
  return (p:SectionPoint|null)=>{
    if(p?.layer!=='outer'||!covered('outer',p))return null;
    const a=distance(p,inner),b=distance(p,reference);
    if(a===undefined&&b===undefined)return null;
    return {inner:a,minimum:b};
  };
}

export type SectionView=XY & {zoom:number};
export type FrameSize={width:number;height:number};
export function sectionFit(edges:Edge[]){
  let xmin=Infinity,xmax=-Infinity,ymin=Infinity,ymax=-Infinity;
  for(const e of edges){
    xmin=Math.min(xmin,e.ax,e.bx);xmax=Math.max(xmax,e.ax,e.bx);
    ymin=Math.min(ymin,e.ay,e.by);ymax=Math.max(ymax,e.ay,e.by);
  }
  if(!edges.length)return {x:0,y:0,width:1,height:1};
  return {x:(xmin+xmax)/2,y:(ymin+ymax)/2,width:xmax-xmin+1,height:ymax-ymin+1};
}

// A single scale for both axes is essential for true-length measurement.
// Store pan in mm, keeping the image centred on the same point on resize.
export function sectionCamera(size:FrameSize,fit:FrameSize,view:SectionView){
  const scale=Math.min(size.width/fit.width,size.height/fit.height)*view.zoom;
  const dx=size.width/2-view.x*scale,dy=size.height/2-view.y*scale;
  const screen=(p:XY)=>({x:dx+p.x*scale,y:dy+p.y*scale});
  const local=(p:XY)=>({x:(p.x-dx)/scale,y:(p.y-dy)/scale});
  const zoomAt=(origin:XY,factor:number):SectionView=>{
    const at=local(origin),zoom=Math.max(.1,Math.min(64,view.zoom*factor));
    const ratio=view.zoom/zoom;
    return {x:at.x+(view.x-at.x)*ratio,y:at.y+(view.y-at.y)*ratio,zoom};
  };
  return {scale,dx,dy,local,screen,zoomAt};
}
