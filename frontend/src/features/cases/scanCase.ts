import type { Plan } from './prescription';
import { scanTexture } from './scanSelection';
import type { OpenStlResult } from '../../workers/worker';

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

export type ScanColorRequest = {
  files: { file: File; texture?: File; vertexCount: number }[]
  positions: Float32Array
}
export type ScanColorReply = { colors?: Float32Array; label?: string; warning?: string }

// One temporary worker per import. Never transfer the live CAD position
// buffer or turn an appearance failure into a failed geometry import.
export async function scanColors(files: File[], images: File[], scan: OpenStlResult,
  parts: {vertexCount:number}[]): Promise<ScanColorReply> {
  if (!files.some(f=>/\.ply$/i.test(f.name))) return {}
  let worker: Worker | undefined
  try {
    if (files.length!==parts.length) throw Error()
    const w = worker = new Worker(new URL('../../workers/scanColorWorker.ts',import.meta.url), {type:'module'})
    return await new Promise<ScanColorReply>((resolve,reject)=>{
      w.onmessage = ({ data }: MessageEvent<ScanColorReply>)=>resolve(data)
      w.onerror = w.onmessageerror = ()=>reject()
      w.postMessage({ files:files.map((file,i)=>({file,texture:scanTexture(file,images),vertexCount:parts[i].vertexCount})),
        positions:scan.positions } satisfies ScanColorRequest)
    })
  } catch {
    return { warning:'口扫颜色读取失败，已使用单色显示。' }
  } finally { worker?.terminate() }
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
