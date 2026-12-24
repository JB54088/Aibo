import type { Plan } from './prescription';
import type { OpenStlResult } from '../workers/worker';

type Point = [number, number, number];
export interface CaseReference {
  tooth: number;
  axis: Point;
  center: Point;
  margin: number[];
  mesial: Point;
  modelOrigin?: Point;
  parameters: Partial<Plan>;
}

// Case XML contains project identifiers and paths. Keep only the geometry and
// recognized design fields, never resolve external resources from the file.
export async function readReference(file: File): Promise<CaseReference> {
  if (file.size > 8_000_000) throw Error('病例记录文件过大');
  const xml = await file.text();
  if (/<!DOCTYPE|<!ENTITY/i.test(xml)) throw Error('病例记录含外部声明，无法加载');
  const doc = new DOMParser().parseFromString(xml,'application/xml');
  const list = [...doc.querySelectorAll('ScanTooth')].filter(el =>
    el.querySelector('ReconstructionType')?.textContent?.trim() === 'AnatomicCrown');
  if (doc.querySelector('parsererror') || list.length !== 1)
    throw Error('请选择只含一颗解剖冠的 scanInfo，或仅导入模型');
  const el = list[0];
  const tooth = Number(el.querySelector('Number')?.textContent);
  if (!/^[1-4][1-8]$/.test(String(tooth))) throw Error('病例记录的牙号无效');
  const point = (p:Element|null):Point => {
    const xyz = ['x','y','z'].map(k=>Number(p?.querySelector(k)?.textContent || NaN));
    if (!xyz.every(Number.isFinite)) throw Error('病例记录缺少有效三维坐标');
    return xyz as Point;
  };
  const transform = Array.from({length:16},(_,i)=>
    Number(doc.querySelector('MatrixToScanDataFiles > _'+Math.floor(i/4)+i%4)?.textContent));
  if (doc.querySelector('MatrixToScanDataFiles') &&
      transform.some((v,i)=>!Number.isFinite(v) || Math.abs(v-Number(i%5===0))>1e-6))
    throw Error('病例与扫描使用不同坐标系，请先配准或只载入双颌扫描。');
  const center=point(el.querySelector('Center'));
  const axis=point(el.querySelector('Axis'));
  const mesial=point(el.querySelector('AxisMesial'));
  const margin=[...el.querySelectorAll('PreparationMargin > Vec3')].flatMap(point);
  if (margin.length<9 || margin.length>30000 || Math.hypot(...axis)<0.5)
    throw Error('病例记录的边缘线或轴向无效');
  const origin=[0,1,2].map(k=>Number(el.querySelector('ToothModelMatrix > _3'+k)?.textContent));
  const fields:Record<string,[keyof Plan,number,number]> = {
    CrownBorderHorizontalSize:['edge',0.05,1], CrownBorderAngle:['angle',5,89],
    DistanceToAntagonist:['occlusal',0.01,2], DistanceToNeighbor:['proximal',-0.3,0.3],
    CementGapThickness:['cement',0,0.3], CementGapStart:['height',0,3],
    CementGapBorderSmoothing:['smooth',0,2], MinThickness:['minimum',0.3,3],
  };
  const parameters:Partial<Plan>={};
  for(const param of el.querySelectorAll('Parameter')){
    const name=param.querySelector('Type')?.textContent?.trim() ?? '';
    const v=Number(param.querySelector('Value')?.textContent || NaN);
    if(!Object.hasOwn(fields,name)) continue;
    const [key,min,max]=fields[name];
    if(Number.isFinite(v) && v>=min && v<=max) parameters[key]=String(v);
  }
  return {tooth,axis,center,mesial,margin,parameters,
    modelOrigin:origin.every(Number.isFinite)? origin as Point : undefined};
}

// The scanner stores texture coordinates per triangle corner, including UV
// seams. Sample them at the actual PLY indices without changing CAD topology.
export async function scanColors(files:File[], images:File[], scan:OpenStlResult) {
  const colors=new Float32Array(scan.positions.length);
  const linear=Float32Array.from({length:256},(_,i)=>i<=10 ? i/3294.6 : ((i/255+0.055)/1.055)**2.4);
  let offset=0;
  for(const file of files) {
    const image=images.find(f=>f.name.toLowerCase()===file.name.toLowerCase()+'.png');
    if(!image) throw Error('请同时选择各颌对应的 .ply.png 纹理');
    const data=await file.arrayBuffer();
    const header=new TextDecoder('ascii').decode(data.slice(0,4096)).match(/^ply[\s\S]*?end_header\r?\n/)?.[0];
    if(!header || !header.includes('format binary_little_endian') ||
       !header.includes('property list uchar float texcoord') ||
       (header.match(/^property /gm)?.length!==5)) throw Error('不支持此 PLY 纹理格式');
    const n=Number(header.match(/element vertex (\d+)/)?.[1]);
    const faces=Number(header.match(/element face (\d+)/)?.[1]);
    if(!n || !faces || header.length+12*n+38*faces>data.byteLength || offset+n>colors.length/3)
      throw Error('PLY 纹理索引与扫描不匹配');
    const view=new DataView(data);
    for(let i=0;i<3*n;i++){
      if(view.getFloat32(header.length+4*i,true)!==scan.positions[3*offset+i])
        throw Error('扫描顶点顺序已变化，不能加载纹理');
    }
    const bitmap=await createImageBitmap(image);
    const canvas=document.createElement('canvas');
    const w=canvas.width=bitmap.width, h=canvas.height=bitmap.height;
    const ctx=canvas.getContext('2d',{willReadFrequently:true})!;
    ctx.drawImage(bitmap,0,0);
    bitmap.close();
    const raw=ctx.getImageData(0,0,w,h).data;
    canvas.width=canvas.height=1;
    const weights=new Uint32Array(n);
    for(let j=header.length+n*12,k=0;k<faces;k++,j+=38){
      if(view.getUint8(j)!==3 || view.getUint8(j+13)!==6) throw Error('仅支持带 UV 的三角网格');
      for(let t=0;t<3;t++){
        const vi=view.getUint32(j+1+4*t,true);
        const u=view.getFloat32(j+14+8*t,true),v=view.getFloat32(j+18+8*t,true);
        if(vi>=n || u<0 || v<0 || u>1 || v>1 || !Number.isFinite(u+v)) continue;
        const pixel=4*(Math.min(w-1,Math.floor(u*w))+w*Math.min(h-1,Math.floor((1-v)*h)));
        if(!raw[pixel+3]) continue;
        weights[vi]++;
        for(let l=0;l<3;l++) colors[(vi+offset)*3+l]+=linear[raw[pixel+l]];
      }
    }
    for(let k=0;k<n*3;k++) {
      const weight=weights[Math.floor(k/3)];
      colors[offset*3+k]=weight?colors[offset*3+k]/weight:0.65;
    }
    offset+=n;
  }
  if(offset*3!==colors.length) throw Error('纹理与扫描模型不匹配');
  return colors;
}

export function patchColors(scan:OpenStlResult,part:OpenStlResult) {
  if(!scan.scanColors || !part.patchFaces) return;
  const colors=new Float32Array(part.positions.length);
  for(let k=0;k<part.patchFaces.length;k++){
    const f:number=part.patchFaces[k];
    for(let j=0;j<3;j++){
      const src=scan.indices[3*f+j]*3,dst=part.indices[3*k+j]*3;
      if(scan.positions[src]!==part.positions[dst] || scan.positions[src+1]!==part.positions[dst+1] ||
        scan.positions[src+2]!==part.positions[dst+2]) return;
      colors.set(scan.scanColors.subarray(src,src+3),dst);
    }
  }
  return colors;
}
