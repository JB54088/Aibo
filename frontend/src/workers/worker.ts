// WASM 算法核心的 Web Worker 封装。
// 所有对 aier-core（wasm-bindgen 产物）的调用都在 Worker 内进行，避免阻塞 UI。

import {reviewCrown, type ReviewRequest, type Feature} from '../features/inspection/crownReview';
import {openPaired, type LiningReport, type PairInput} from './pairedCrown';
import type {AiContacts} from '../features/inspection/aiContacts';
import {adaptDynamic, type DynamicRequest} from '../features/inspection/dynamicAdapt';
import {referenceGroups, sliceLayers, sliceSurface, type SectionPlane} from '../features/inspection/sectionMeasure';
import type {LiveRequest, LiveSamples} from '../features/inspection/liveContacts';
import { crownGeometryKey, crownInputs, grooveInputs, validate, type Plan } from '../features/cases/prescription';
import type { RimSuggestion } from '../features/inspection/crownReview';
import init, {
  version,
  ping,
  algorithm_stack,
  open_stl,
  open_mesh,
  demo_jaw,
  make_crown_editor,
  make_sculpt_editor,
  restore_crown_draft,
  estimate_axis,
  make_margin_tracer,
  merge_mesh,
  clone_mesh,
  analyze_axis,
  optimize_axis,
  type DesignResult,
  type SculptUpdate,
  type EditMeshResult,
  type ImportedMesh,
  type MarginTracerHandle,
  type CrownEditor,
  type LiveContactMap,
  type AxisUndercutResult,
  type HeatmapResult,
} from '../../generated/wasm/aier_core.js';

import { encodeArap, type ArapCommand } from '../features/crown-editor/arap';
import { plateauSeeds, consensusSeed, type Point3, type TracedSeed } from '../features/margin-editor/prepConsensus';

type BrushOptions = {
  arap?: ArapCommand;
  hardness?: number;
  falloff?: 'gaussian' | 'smoothstep';
  pick?: [number, number, number, number];
};

type Stamp = BrushOptions & {mode:number; hit:number[]; delta:number[]; radius:number; strength:number};
export type BrushStreamReply = {processed:number; patches:Uint32Array[]; error?:string};

// The optional pick is the hit triangle and its barycentric weights. Keep
// XYZ-only calls compatible with the original API and offline scripts.
function brushProfile(args: BrushOptions & {mode?:number}) {
  if (args.mode !== undefined && (!Number.isInteger(args.mode) || args.mode < 0 || args.mode > 6))
    throw Error('未知雕刻笔刷');
  if (args.falloff !== undefined && args.falloff !== 'smoothstep' && args.falloff !== 'gaussian')
    throw Error('未知笔刷衰减');
  if (args.pick && args.pick.length !== 4) throw Error('笔刷命中坐标无效');
  if (args.arap && args.mode !== 0) throw Error('保形变形仅适用于局部拖动');
  return new Float64Array([args.hardness ?? 0.5, args.falloff === 'smoothstep' ? 1 : 0,
    ...(args.pick ?? []), ...(args.arap ? encodeArap(args.arap) : [])]);
}

/// `open_stl` 返回给主线程的数据（typed array 通过 transfer 零拷贝传递）。
export interface OpenStlResult {
  scanColors?: Float32Array;
  labels?: Uint32Array;
  patchFaces?: Uint32Array;
  vertexCount: number;
  triangleCount: number;
  /** 连通分片数量：1 为单颗预备体；>1 为全牙列/多壳体模型（需点选目标牙） */
  componentCount: number;
  /** [min_x, min_y, min_z, max_x, max_y, max_z]，毫米 */
  bounds: number[];
  positions: Float32Array;
  indices: Uint32Array;
  normals: Float32Array;
}

/// 任务 9：已叠加导入的来源文件统计（每个来源一个独立网格句柄，用于识别对颌）。
export interface SourceInfo {
  vertexCount: number;
  triangleCount: number;
  bounds: number[];
}

/// 追加导入结果：合并后的整口网格 + 当前全部来源统计。
export interface AppendResult extends OpenStlResult {
  sources: SourceInfo[];
}

/// 就位道分析结果（倒凹面积占比 + 逐顶点倒凹深度）。
export interface AxisAnalyzeResult {
  ratio: number;
  undercutArea: number;
  totalArea: number;
  vertexCount: number;
  axis: number[];
  depths: Float32Array;
  regionFaces: number;
  regionVertices: number;
  mapLimit: number;
  marginLimit: number;
  surfaceDeviation: number;
  obstructions: Float32Array;
  overhang: null | {
    depth: number;
    sector: number;
    height: number;
    point: number[];
    marginPoint: number[];
  };
}

export interface OptimizeAxisResult {
  axis: number[];
  ratio: number;
  tilt?: number;
  after?: AxisAnalyzeResult;
}

function packSurvey(res: AxisUndercutResult): AxisAnalyzeResult {
  try {
    const m = res.overhang();
    return {
      axis: Array.from(res.axis()), ratio: res.ratio, vertexCount: res.vertex_count,
      undercutArea: res.undercut_area, totalArea: res.total_area, depths: res.depths(),
      regionFaces: res.region_faces, regionVertices: res.region_vertices,
      mapLimit: res.map_limit, marginLimit: res.margin_limit,
      surfaceDeviation: res.surface_deviation, obstructions: res.obstructions(),
      overhang: m.length ? {
        depth: m[0], sector: m[1], height: m[2], point: Array.from(m.slice(3,6)),
        marginPoint: Array.from(m.slice(6,9)),
      } : null,
    };
  } finally { res.free(); }
}

/// 检测热力图（厚度 / 咬合）：逐顶点颜色 + 数值 + 统计。
export interface HeatmapPack {
  mode: string;
  threshold: number;
  vertexCount: number;
  colors: Float32Array;
  values: Float32Array;
  belowRatio: number;
  count: number;
  maxValue: number;
  minValue: number;
  meanValue: number;
}

/// 全牙列模型中点选出的目标牙分片信息（坐标与整牙列一致）。
export interface ToothRegionResult {
  bounds: number[];
  vertexCount: number;
  triangleCount: number;
}

/// 内表面 + 牙冠生成后返回给主线程的数据。
export interface MeshBuffers {
  scanColors?: Float32Array;
  positions: Float32Array;
  indices: Uint32Array;
  normals: Float32Array;
}

export interface MinimumReference extends MeshBuffers {
  margin:Float32Array;
  faceErrors:Float32Array;
  uncertainFaces:number;
  usableRms:number;
  maxError:number;
  rmsError:number;
  minWall:number;
  minOcclusal:number;
  marginThickness:number;
  warning:string;
}
export interface CrownSection {
  crown:Float32Array;
  inner:Float32Array;
  outer:Float32Array;
  prep:Float32Array|null;
  opposing:Float32Array|null;
}

export interface DesignGenResult {
  /** Triangle IDs in the selected scan patch, never indices into the crown. */
  flankFaces?: [Uint32Array,Uint32Array];
  manufacturingReport: string;
  /** A compatible parameter refit groups transferred displacements into one undo step. */
  transferredSculpt?: boolean;
  features?:Feature[];
  contactReport?: string;
  inner: MeshBuffers;
  crown: MeshBuffers;
  innerTriangleCount: number;
  innerVertexCount: number;
  crownTriangleCount: number;
  crownVertexCount: number;
  minThicknessMm: number;
  thickenedAreaMm2: number;
  maxThickeningMm: number;
  crownClosed: boolean;
  /** 实际用于生成内表面的边缘线采样点（follow 吸附后的结果） */
  marginPoints: Float32Array;
  axis: number[];
  /** 算法实际使用的牙冠就位：{ origin, occlusal, mesial, scale } */
  placement: CrownPlacementData;
  elapsedMs: number;
}

export interface CrownPlacementData {
  /** 模板颈缘中心的像（毫米）——前端变换手柄的枢轴 */
  origin: number[];
  /** 牙冠 +Z（咬合方向）世界单位向量 */
  occlusal: number[];
  /** 牙冠 +X（近中方向）世界单位向量 */
  mesial: number[];
  /** 模板三轴缩放 */
  scale: number[];
}

/// 局部雕刻 / 撤销 / 重置后返回的主线程数据：几何索引不变，只需更新顶点坐标与法线。
export interface SculptResult {
  canRedo?: boolean;
  live?: LiveSamples;
  crownPositions: Float32Array;
  crownNormals: Float32Array;
  minThicknessMm: number;
  crownClosed: boolean;
  crownTriangleCount: number;
  canUndo: boolean;
  elapsedMs: number;
}

/// 导入牙冠模型（直接编辑）的结果：打开 / 雕刻 / 变换 / 撤销 / 重置共用。
export interface EditResult {
  canRedo?: boolean;
  referenceChanged?:boolean;
  dynamicStatus?: string;
  live?: LiveSamples;
  outerOffset?: number;
  positions: Float32Array;
  normals: Float32Array;
  /** 打开、打孔和撤销等可能更换拓扑的操作会返回索引。 */
  indices?: Uint32Array;
  /** [min_x, min_y, min_z, max_x, max_y, max_z]，毫米 */
  bounds: number[];
  vertexCount: number;
  triangleCount: number;
  closed: boolean;
  canUndo: boolean;
  undoSteps: number;
  elapsedMs: number;
}

/// `crown_editor_open` 返回给主线程的数据（含拓扑索引）。
export type EditOpenResult = EditResult & { indices: Uint32Array; lining?: LiningReport };

/// `detect_margin` 返回给主线程的数据。
export interface MarginDetectResult {
  /** 扁平 xyz 采样点，原始网格坐标系，毫米 */
  points: Float32Array;
  /** 边缘线对应的网格边界顶点索引 */
  vertices: Uint32Array;
  pointCount: number;
  lengthMm: number;
  /** 实际使用的插入轴（单位向量） */
  axis: number[];
}

let ready: Promise<unknown> | null = null;
let importedMesh: ImportedMesh | null = null;
/// 全牙列模型中点选出的目标牙分片：边缘线识别/内表面/牙冠只在该分片上计算。
let toothMesh: ImportedMesh | null = null;
let marginTracer: MarginTracerHandle | null = null;
// Only successful designs can accept an incremental manufacturing pass.
const generated = new WeakMap<MarginTracerHandle, { tooth: number; key: string; gridStep:number }>();
const proposedAxis = new WeakMap<MarginTracerHandle,{revision:number;axis:number[]}>();
type RimArgs = {tooth:number; revision:number; plan:Plan; gridStep:number};
/// 任务 8：导入牙冠模型的编辑器（真实顶点编辑 + 撤销 + 导出）。
let crownEditor: CrownEditor | null = null;
let linkedContacts:AiContacts|undefined;
let registeredLining=false;
function clearPair(){
  linkedContacts?.free();
  linkedContacts=undefined;
  registeredLining=false;
}
/// 任务 9：每个已导入来源文件各保留一个独立网格句柄（多文件叠加，用于区分上下颌 / 对颌）。
let sources: ImportedMesh[] = [];
/// 任务 9：选中目标牙网格上的直接编辑器（数据修整：模型编辑笔刷 + 撤销）。
let reconEditor: CrownEditor | null = null;
/// 任务 9：已生成牙冠的自由网格编辑器（冠编辑：变形 / 螺丝通道）。为空时检测与导出走 marginTracer。
let crownEdit9: CrownEditor | null = null;
let crownRevision=0;
type Surface=Pick<MeshBuffers,'positions'|'indices'>;
let sectionMesh:(Surface & {offset:number;bounds:number[]})|undefined;
const sectionJaws=new WeakMap<ImportedMesh,Surface>();

// Exclude distant parts of the same jaw from the profile's auto-fit.
function opposingLines(jaw:ImportedMesh,plane:SectionPlane,bounds:number[]){
  let mesh=sectionJaws.get(jaw);
  if(!mesh){
    mesh={positions:jaw.positions(),indices:jaw.indices()};
    sectionJaws.set(jaw,mesh);
  }
  const lines=sliceSurface(mesh,plane);
  let end=0;
  for(let i=0;i<lines.length;i+=6){
    let near=true;
    for(let j=0;j<3;j++){
      const a=lines[i+j],b=lines[i+j+3];
      if(Math.min(a,b)>bounds[j+3]+4||Math.max(a,b)<bounds[j]-4){near=false;break}
    }
    if(near){lines.copyWithin(end,i,i+6);end+=6}
  }
  return lines.slice(0,end);
}
// Keep only the selected measurement's immutable scan/BVH in WASM. Any
// change of case, tooth or prescription replaces it, even at equal mesh size.
let liveProbe: {key:string; map:LiveContactMap} | undefined;
function clearLiveProbe() {
  liveProbe?.map.free();
  liveProbe = undefined;
}

function getProbe({side,tooth,opposing}:Pick<LiveRequest,'side'|'tooth'|'opposing'>) {
  const key = [side,tooth,opposing].join(':');
  if (liveProbe?.key === key) return liveProbe.map;
  clearLiveProbe();
  const map = side === 'occlusion'
    ? sources.length === 2 && opposing !== undefined
      ? sources[opposing]?.live_opposition(isUpperTooth(tooth)) : undefined
    : !crownEditor ? marginTracer?.live_neighbor(side === 'mesial' ? 0 : 1) : undefined;
  if (map) liveProbe = {key,map};
  return map;
}

function attachLive(out:EditResult|SculptResult, request:LiveRequest|undefined, transfer:Transferable[]) {
  if (!request) {
    clearLiveProbe();
    return;
  }
  // The brush is already committed. A missing measurement must not turn a
  // valid geometry result into a failed stroke or an apparent zero gap.
  try {
    const map = getProbe(request);
    if (!map) return;
    const ed = crownEditor ?? crownEdit9;
    const values = ed ? map.edited(ed) : marginTracer ? map.generated(marginTracer) : undefined;
    if (!values?.length) return;
    out.live = {values,sampled:map.sampled};
    transfer.push(values.buffer);
  } catch (error) {
    clearLiveProbe();
    console.warn('接触预览不可用，将在笔画完成后复核', error);
  }
}
/// 任务 9：reconEditor 编辑过选中牙网格后置脏，下次识别边缘线 / 就位道分析前同步句柄。
let toothStale = false;
// 模型笔刷会改变包围盒。用原始分片编号验证邻牙归属，局部截取不猜测牙号。
let selectedComponent: number | null = null;

// This is a session checkpoint, independent of the per-stroke undo limit.
// Source scans and paired contacts are immutable within an editing session.
function captureEdit() {
  const tracer=marginTracer?.edit_checkpoint() ?? null;
  const fit=marginTracer && generated.get(marginTracer);
  if (tracer && fit) generated.set(tracer,{...fit});
  return {
    tracer, tooth:toothMesh && clone_mesh(toothMesh), stale:toothStale, component:selectedComponent,
    prep:reconEditor?.edit_checkpoint() ?? null,
    imported:crownEditor?.edit_checkpoint() ?? null,
    shell:crownEdit9?.edit_checkpoint() ?? null,
  };
}
let checkpoint:ReturnType<typeof captureEdit>|undefined;
function finishEdit(discard:boolean) {
  const saved=checkpoint;
  if (!saved) {
    if (discard) throw Error('未找到本次编辑的原始状态，请保留当前编辑并保存。');
    return;
  }
  checkpoint=undefined;
  if (!discard) {
    saved.tracer?.free();
    saved.tooth?.free();
    saved.prep?.free();
    saved.imported?.free();
    saved.shell?.free();
    return;
  }
  clearLiveProbe();
  marginTracer?.free();
  toothMesh?.free();
  reconEditor?.free();
  crownEditor?.free();
  dropCrownEdit9();
  marginTracer=saved.tracer;
  toothMesh=saved.tooth;
  toothStale=saved.stale;
  selectedComponent=saved.component;
  reconEditor=saved.prep;
  crownEditor=saved.imported;
  crownEdit9=saved.shell;
  sectionMesh=undefined;
  crownRevision++;
}

/// 当前操作对象：已点选目标牙时为该牙分片，否则为整网格（单颗预备体）。
function activeMesh(): ImportedMesh | null {
  return toothMesh ?? importedMesh;
}

function isUpperTooth(code: number): boolean {
  const tens = Math.floor(code / 10);
  return tens === 1 || tens === 2;
}

// Probe on temporary handles only. No proposal installs a mesh, margin,
// insertion direction or undo state. Uncertain detections stay manual.
const recentProposal=new WeakMap<ImportedMesh,{key:string; point:Point3|null}>();
function locatePreparation(scan: ImportedMesh, tooth: number, pick?: Point3) {
  const upper=isUpperTooth(tooth);
  if(sources.length!==2 && !(sources.length===1 && pick)) return null;
  const mid=sources.map(s=>{const b=s.bounds();return (b[2]+b[5])/2;});
  if(mid.length===2 && Math.abs(mid[1]-mid[0])<=3)return null;
  const side=mid.length===1 || (mid[0]>mid[1])===upper?0:1;
  const jaw=sources[side], first=side?sources[0].triangle_count:0;
  const seeds=plateauSeeds({positions:jaw.positions(),indices:jaw.indices(),bounds:jaw.bounds()},tooth,pick);
  if(!seeds.length)return null;
  const component=scan.pick_component(...seeds[0]);
  if(component<0 || (pick && scan.pick_component(...pick)!==component))return null;
  const key=JSON.stringify([tooth,component,seeds]);
  const answer=(point:Point3|null)=>point && (!pick || Math.hypot(...pick.map((p,i)=>p-point[i]))<=2.25)
    ? {point,component} : null;
  const prior=recentProposal.get(scan);
  if(prior?.key===key)return answer(prior.point);
  const traces:TracedSeed[]=[];
  const sign=upper?-1:1;
  for(const point of seeds){
    if(scan.pick_component(...point)!==component)continue;
    try {
      const faces=scan.patch_faces(...point,tooth%10>=6?9:7.5);
      if(faces.some(f=>f<first || f>=first+jaw.triangle_count))continue;
      const part=scan.extract_patch(faces);
      try {
        const probe=make_margin_tracer(part);
        try {
          const margin=probe.propose_margin(...point,0,0,sign);
          try {
            if(margin.axis()[2]*sign>0) {
              const curve=margin.points();
              const trace:TracedSeed={point,curve};
              traces.push(trace);
              // Same kernel, initial axis and cone as the user-facing search.
              // This probe is disposable and never commits a new insertion axis.
              const seat=probe.survey_margin(Float64Array.from(curve),0,0,sign,15);
              try {
                const depth=seat.overhang()[0];
                if(Number.isFinite(depth) && seat.region_faces && !seat.obstructions().length)
                  trace.seat={depth,limit:seat.margin_limit,tilt:seat.tilt_deg};
              } finally {seat.free();}
            }
          } finally {margin.free();}
        } finally {probe.free();}
      } finally {part.free();}
    } catch (error) {
      if(error instanceof WebAssembly.RuntimeError) throw error;
      // Rejected or incomplete projections cannot vote in the consensus.
    }
  }
  const point=consensusSeed(traces);
  recentProposal.set(scan,{key,point});
  return answer(point);
}

function sourceInfos(): SourceInfo[] {
  return sources.map((s) => ({
    vertexCount: s.vertex_count,
    triangleCount: s.triangle_count,
    bounds: Array.from(s.bounds()),
  }));
}

function freeSources() {
  for (const s of sources) s.free();
  sources = [];
}

function dropCrownEdit9() {
  crownEdit9?.free();
  crownEdit9 = null;
}

/** 若选中牙网格被 reconEditor 改过，用最新网格重建 toothMesh / marginTracer。 */
function ensureToothFresh() {
  if (!toothStale) return;
  if (!reconEditor || !marginTracer) throw new Error('请重新选择目标牙');
  const fresh = reconEditor.to_mesh();
  try {
    marginTracer.replace_preparation(fresh);
  } catch (error) {
    fresh.free();
    throw error;
  }
  toothMesh?.free();
  toothMesh = fresh;
  toothStale = false;
  dropCrownEdit9();
}

/** 取（必要时创建）已生成牙冠的自由网格编辑器。 */
function ensureCrownEdit9(): CrownEditor {
  if (crownEditor) return crownEditor;
  if (crownEdit9) return crownEdit9;
  if (!marginTracer) throw new Error('请先生成牙冠，再进行冠编辑');
  crownEdit9 = marginTracer.fitted_editor();
  return crownEdit9;
}

/** 自动选择对颌来源网格：按当前牙位所属颌，取位于对侧的来源文件。 */
function pickOpposing(tooth: number): ImportedMesh {
  if (sources.length < 2) {
    throw new Error(
      '咬合检测需要对颌模型：请使用「追加导入」叠加同一患者的上、下颌模型文件（至少 2 个来源）',
    );
  }
  const tb = toothMesh?.bounds();
  if (!tb) throw new Error('请先选择目标牙，再进行咬合检测');
  const tz = (tb[2] + tb[5]) / 2;
  const upper = isUpperTooth(tooth);
  let pick: ImportedMesh | null = null;
  let best = -Infinity;
  for (const s of sources) {
    const b = s.bounds();
    const dz = (b[2] + b[5]) / 2 - tz;
    const score = upper ? -dz : dz; // 对颌来源应位于当前牙 z 的另一侧
    if (score > best) {
      best = score;
      pick = s;
    }
  }
  if (!pick || best <= 0.5) {
    throw new Error('咬合检测未找到对颌来源：请确认已叠加导入上、下颌两个文件');
  }
  return pick;
}

function packHeatmap(res: HeatmapResult): { out: HeatmapPack; transfer: Transferable[] } {
  const colors = res.colors();
  const values = res.values();
  const out: HeatmapPack = {
    mode: res.mode,
    threshold: res.threshold,
    vertexCount: res.vertex_count,
    colors,
    values,
    belowRatio: res.below_ratio,
    count: res.count,
    maxValue: res.max_value,
    minValue: res.min_value,
    meanValue: res.mean_value,
  };
  res.free();
  return { out, transfer: [colors.buffer, values.buffer] };
}

function packMarginResult(margin: {
  points(): Float32Array;
  vertices(): Uint32Array;
  free(): void;
  point_count: number;
  length_mm: number;
  axis(): Float64Array;
}): { out: MarginDetectResult; transfer: Transferable[] } {
  const points = margin.points();
  const vertices = margin.vertices();
  const out: MarginDetectResult = {
    points,
    vertices,
    pointCount: margin.point_count,
    lengthMm: margin.length_mm,
    axis: Array.from(margin.axis()),
  };
  margin.free();
  return { out, transfer: [points.buffer, vertices.buffer] };
}

/** 把 WASM 的 DesignResult 打包成可 transfer 的普通对象（释放 WASM 侧对象）。 */
function packDesignResult(
  res: DesignResult,
  elapsedMs: number,
  tracer: MarginTracerHandle,
): {
  out: DesignGenResult;
  transfer: Transferable[];
} {
  const iPos = res.inner_positions();
  const iIdx = res.inner_indices();
  const iNrm = res.inner_normals();
  const cPos = res.crown_positions();
  const cIdx = res.crown_indices();
  const cNrm = res.crown_normals();
  const mPts = res.margin_points();
  const placement = Array.from(res.placement());
  const out: DesignGenResult = {
    manufacturingReport: tracer.manufacturing_report(),
    contactReport: tracer.contact_report(),
    inner: { positions: iPos, indices: iIdx, normals: iNrm },
    crown: { positions: cPos, indices: cIdx, normals: cNrm },
    innerTriangleCount: res.inner_triangle_count,
    innerVertexCount: res.inner_vertex_count,
    crownTriangleCount: res.crown_triangle_count,
    crownVertexCount: res.crown_vertex_count,
    minThicknessMm: res.min_thickness_mm,
    thickenedAreaMm2: res.thickened_area_mm2,
    maxThickeningMm: res.max_thickening_mm,
    crownClosed: res.crown_closed,
    marginPoints: mPts,
    axis: Array.from(res.axis()),
    placement: {
      origin: placement.slice(0, 3),
      occlusal: placement.slice(3, 6),
      mesial: placement.slice(6, 9),
      scale: placement.slice(9, 12),
    },
    elapsedMs,
  };
  res.free();
  return {
    out,
    transfer: [
      iPos.buffer,
      iIdx.buffer,
      iNrm.buffer,
      cPos.buffer,
      cIdx.buffer,
      cNrm.buffer,
      mPts.buffer,
    ],
  };
}

/** 把雕刻 / 撤销 / 重置的 DesignResult 打包成轻量结果（只回传牙冠顶点与统计）。 */
function packSculptResult(
  res: DesignResult | SculptUpdate,
  elapsedMs: number,
  canUndo: boolean,
): {
  out: SculptResult;
  transfer: Transferable[];
} {
  const cPos = res.crown_positions();
  const cNrm = res.crown_normals();
  const out: SculptResult = {
    crownPositions: cPos,
    crownNormals: cNrm,
    minThicknessMm: res.min_thickness_mm,
    crownClosed: res.crown_closed,
    crownTriangleCount: res.crown_triangle_count,
    canUndo,
    elapsedMs,
  };
  res.free();
  return { out, transfer: [cPos.buffer, cNrm.buffer] };
}

/** 安装新导入的模型句柄（释放旧网格、来源、追踪器与编辑器；新文件作为唯一来源）。 */
function installImported(handle: ImportedMesh) {
  clearPair();
  marginTracer?.free();
  marginTracer = null;
  toothMesh?.free();
  toothMesh = null;
  selectedComponent = null;
  crownEditor?.free();
  crownEditor = null;
  reconEditor?.free();
  reconEditor = null;
  dropCrownEdit9();
  toothStale = false;
  freeSources();
  sources = [clone_mesh(handle)];
  if (handle.component_count === 1) reconEditor = make_crown_editor(handle);
  importedMesh?.free();
  importedMesh = handle;
}

/** 追加一个来源文件：保留其独立句柄并把网格合并进整口模型。 */
function appendImported(handle: ImportedMesh) {
  clearPair();
  marginTracer?.free();
  marginTracer = null;
  toothMesh?.free();
  toothMesh = null;
  selectedComponent = null;
  crownEditor?.free();
  crownEditor = null;
  reconEditor?.free();
  reconEditor = null;
  dropCrownEdit9();
  toothStale = false;
  sources.push(clone_mesh(handle));
  if (importedMesh) {
    const merged = merge_mesh(importedMesh, handle);
    importedMesh.free();
    handle.free();
    importedMesh = merged;
  } else {
    importedMesh = handle;
  }
}

/** 把 `open_stl` / `open_mesh` 的句柄打包成可 transfer 的结果（释放 WASM 句柄）。 */
function packOpenResult(handle: ImportedMesh): {
  out: OpenStlResult;
  transfer: Transferable[];
} {
  const positions = handle.positions();
  const indices = handle.indices();
  const normals = handle.normals();
  const componentCount = handle.component_count;
  const labels = componentCount > 1 ? handle.component_labels() : undefined;
  const out: OpenStlResult = {
    labels,
    vertexCount: handle.vertex_count,
    triangleCount: handle.triangle_count,
    componentCount,
    bounds: Array.from(handle.bounds()),
    positions,
    indices,
    normals,
  };
  // 注意：handle 已作为 importedMesh 保留，供后续 select/design 使用，不能释放
  return {
    out,
    transfer: [positions.buffer, indices.buffer, normals.buffer, ...(labels ? [labels.buffer] : [])],
  };
}

/** 把 `EditMeshResult` 打包成可 transfer 的普通对象（释放 WASM 结果）。 */
function packEditResult(
  res: EditMeshResult,
  elapsedMs: number,
  withIndices: boolean,
): { out: EditResult; transfer: Transferable[] } {
  const positions = res.positions();
  const normals = res.normals();
  const out: EditResult = {
    positions,
    normals,
    bounds: Array.from(res.bounds()),
    vertexCount: res.vertex_count,
    triangleCount: res.triangle_count,
    closed: res.closed,
    canUndo: res.can_undo,
    undoSteps: res.undo_steps,
    elapsedMs,
  };
  const transfer: Transferable[] = [positions.buffer, normals.buffer];
  if (withIndices) {
    const indices = res.indices();
    out.indices = indices;
    transfer.push(indices.buffer);
  }
  res.free();
  return { out, transfer };
}

function ensureReady(): Promise<unknown> {
  if (!ready) {
    ready = init();
  }
  return ready;
}

export type CoreRequest =
  | { id:number; method:'begin_edit_session' }
  | { id:number; method:'end_edit_session'; args:{discard:boolean} }
  | { id: number; method: 'version' }
  | { id: number; method: 'ping'; args: { ms: number } }
  | { id: number; method: 'algorithm_stack' }
  | { id: number; method: 'open_stl'; args: { bytes: ArrayBuffer } }
  | { id: number; method: 'open_mesh'; args: { bytes: ArrayBuffer; format: string } }
  | { id: number; method: 'append_mesh'; args: { bytes: ArrayBuffer; format: string } }
  | { id: number; method: 'sources_info' }
  | { id: number; method: 'demo_arch'; args: { tooth: number } }
  | { id: number; method: 'analyze_dentition'; args: { tooth: number } }
  | { id: number; method: 'locate_preparation'; args: {tooth: number; point?: Point3} }
  | {
      id: number;
      method: 'extract_component';
      args: { component: number; point?: number[]; radius?: number };
    }
  | { id: number; method: 'pick_component'; args: { point: number[] } }
  | {
      id: number;
      method: 'recon_edit';
      args: { hit: number[]; radius: number; strength: number; kind: string };
    }
  | { id: number; method: 'recon_undo' }
  | { id: number; method: 'recon_reset' }
  | { id: number; method: 'analyze_axis'; args: { axis: number[]; points?: Float32Array } }
  | { id: number; method: 'optimize_axis'; args: { axis: number[]; points?: Float32Array; maxTiltDeg: number } }
  | { id: number; method: 'set_axis'; args: { axis: number[] } }
  | { id: number; method: 'preview_sink'; args: { depth: number; expansion: number; center: number; points: Float32Array } }
  | { id: number; method: 'prep_slice'; args: { origin: number[]; normal: number[] } }
  | { id: number; method: 'sink_margin'; args: { depth: number; points: number[] } }
  | {
      id: number;
      method: 'crown_deform';
      args: {
        kind: string;
        center: number[];
        axis: number[];
        radius: number;
        amount: number;
      };
    }
  | {
      id: number;
      method: 'crown_screw_channel';
      args: { origin: number[]; dir: number[]; radius: number };
    }
  | { id: number; method: 'crown_thickness_map'; args: { threshold: number } }
  | {
      id: number;
      method: 'crown_occlusion_map';
      args: { threshold: number; tooth: number; opposing?: number; prep?: boolean };
    }
  | { id: number; method: 'crown_slice'; args: { origin: number[]; normal: number[] } }
  | { id: number; method: 'crown_section'; args: SectionPlane & {prep:boolean;opposing?:number} }
  | { id: number; method: 'select_tooth'; args: { point: number[] } }
  | { id: number; method: 'select_shell'; args: { point: number[] } }
  | { id: number; method: 'estimate_axis' }
  | { id: number; method: 'extreme_vertex'; args: { axis: number[] } }
  | { id: number; method: 'detect_margin'; args: { seed: number[]; axis: number[] } }
  | { id: number; method: 'surface_distance'; args: { point: number[] } }
  | { id: number; method: 'project_margin_edit'; args: { before: Float32Array; after: Float32Array } }
  | { id: number; method: 'follow_margin'; args: { points: number[] } }
  | { id: number; method: 'update_groove'; args: { tooth: number; plan: Plan } }
  | { id: number; method:'suggest_rim_axis'; args:RimArgs & {maxTiltDeg:number} }
  | { id: number; method:'apply_rim_axis'; args:RimArgs & {axis:number[]} }
  | {
      id: number;
      method: 'design_crown';
      args: {
        preserveEdits?: boolean;
        fittedTemplate?: Float64Array;
        marginPoints: number[];
        tooth: number;
        plan: Plan;
        gridStep: number;
      };
    }
  | {
      id: number;
      method: 'transform_crown';
      args: {
        tx: number;
        ty: number;
        tz: number;
        qx: number;
        qy: number;
        qz: number;
        qw: number;
        scale: number;
        minOcclusal: number;
        minWall: number;
        resetFirst: boolean;
      };
    }
  | {
      id: number;
      method: 'shape_crown';
      args: {
        mesiodistal: number;
        buccolingual: number;
        height: number;
        wear: number;
        cuspHeight: number;
        minOcclusal: number;
        minWall: number;
      };
    }
  | {
      id: number;
      method: 'sculpt_crown';
      args: BrushOptions & {
        live?: LiveRequest;
        mode: number;
        hit: number[];
        delta: number[];
        radius: number;
        strength: number;
      };
    }
  | { id: number; method: 'shell_brush'; args: BrushOptions & { live?:LiveRequest; mode:number; hit:number[]; delta:number[]; radius:number; strength:number } }
  | { id: number; method: 'undo_sculpt' }
  | { id: number; method: 'redo_sculpt' }
  | { id: number; method: 'reset_sculpt' }
  | { id: number; method: 'sculpt_begin_stroke' }
  | { id: number; method: 'sculpt_end_stroke' }
  | { id: number; method: 'crown_editor_open'; args?: PairInput | Pick<PairInput,'bytes'|'format'> }
  | { id: number; method: 'case_history' }
  | { id: number; method: 'case_targets'; args: {minimum:number; edge:number} }
  | {
      id: number;
      method: 'crown_sculpt';
      args: BrushOptions & {
        mode?:number;
        live?: LiveRequest;
        hit: number[];
        delta: number[];
        radius: number;
        strength: number;
        smooth?: boolean;
      };
    }
  | { id: number; method: 'warm_sculpt_index' }
  | { id: number; method: 'brush_stream'; args:{samples:Stamp[];begin?:boolean} }
  | { id: number; method: 'brush_snapshot'; args?:{end?:boolean} }
  | { id: number; method: 'save_crown_draft' }
  | { id: number; method: 'build_minimum_shell'; args: {data:Uint8Array} }
  | { id: number; method: 'restore_crown_draft'; args: {data: Uint8Array} }
  | { id: number; method: 'refine_patch'; args: BrushOptions & {hit:number[]; radius:number} }
  | { id: number; method: 'crown_mask'; args: BrushOptions & (
      {op:'paint'|'erase'; hit:number[]; radius:number; strength:number} |
      {op:'get'|'invert'|'clear'|'soften'|'undo'} | {op:'set';weights:Float32Array}) }
  | { id: number; method: 'crown_sculpt_begin' }
  | { id: number; method: 'crown_sculpt_end' }
  | { id: number; method: 'crown_undo' }
  | { id: number; method: 'crown_redo' }
  | { id: number; method: 'crown_reset' }
  | {
      id: number;
      method: 'crown_transform';
      args: {
        pivot: number[];
        tx: number;
        ty: number;
        tz: number;
        qx: number;
        qy: number;
        qz: number;
        qw: number;
        scale: number;
      };
    }
  | { id:number; method:'crown_review'; args:ReviewRequest }
  | { id:number; method:'edit_feature'; args:{index:number;radius:number;amount:number} }
  | { id:number; method:'adapt_current'; args:{proximal:number;occlusal:number} }
  | { id:number; method:'adapt_dynamic'; args:DynamicRequest }
  | { id: number; method: 'export_crown'; args: { format: string; revision?:number } };

export type CoreResponse =
  | { id: number; ok: true; result: unknown; transfer?: Transferable[]; fittedTemplate?: Float64Array }
  | { id: number; ok: false; error: string };

self.onmessage = async (event: MessageEvent<CoreRequest>) => {
  const req = event.data;
  const firstFreeEdit = !crownEditor && !crownEdit9 &&
    (req.method === 'crown_deform' || req.method === 'crown_screw_channel' || req.method === 'refine_patch'
      || req.method === 'edit_feature' || req.method === 'adapt_current' || req.method === 'adapt_dynamic');
  try {
    await ensureReady();
    if(registeredLining && (req.method==='crown_transform'||req.method==='crown_screw_channel'))
      throw Error('已绑定原始内冠与边缘线，整体移位或打孔会破坏配准。可使用局部变形或雕刻。');
    let result: unknown;
    let fittedTemplate: Float64Array | undefined;
    let transfer: Transferable[] = [];
    if (['open_stl','open_mesh','append_mesh','select_tooth','select_shell','extract_component','design_crown',
      'recon_edit','recon_reset','recon_undo','crown_editor_open','crown_screw_channel'].includes(req.method)) {
      clearLiveProbe();
    }
    switch (req.method) {
      case 'begin_edit_session':
        finishEdit(false);
        checkpoint=captureEdit();
        result=true;
        break;
      case 'end_edit_session':
        finishEdit(req.args.discard);
        result=true;
        break;
      case 'version':
        result = version();
        break;
      case 'ping':
        result = ping(req.args.ms);
        break;
      case 'algorithm_stack':
        result = algorithm_stack();
        break;
      case 'open_stl': {
        const handle = open_stl(new Uint8Array(req.args.bytes));
        installImported(handle);
        const packed = packOpenResult(handle);
        result = packed.out;
        transfer = packed.transfer;
        break;
      }
      case 'open_mesh': {
        const handle = open_mesh(new Uint8Array(req.args.bytes), req.args.format);
        installImported(handle);
        const packed = packOpenResult(handle);
        result = packed.out;
        transfer = packed.transfer;
        break;
      }
      case 'append_mesh': {
        const handle = open_mesh(new Uint8Array(req.args.bytes), req.args.format);
        appendImported(handle);
        if (!importedMesh) throw new Error('追加导入失败：未取得网格');
        const packed = packOpenResult(importedMesh);
        const out: AppendResult = { ...packed.out, sources: sourceInfos() };
        result = out;
        transfer = packed.transfer;
        break;
      }
      case 'sources_info': {
        result = sourceInfos();
        break;
      }
      case 'demo_arch': {
        const upper = demo_jaw(req.args.tooth, true),
          lower = demo_jaw(req.args.tooth, false);
        result = [upper.buffer, lower.buffer];
        transfer = [upper.buffer, lower.buffer];
        break;
      }
      case 'analyze_dentition': {
        if (!importedMesh) throw new Error('请先导入模型文件');
        result = importedMesh.analyze_for_tooth(req.args.tooth);
        break;
      }
      case 'locate_preparation': {
        if (!importedMesh) throw new Error('请先导入模型文件');
        result=locatePreparation(importedMesh,req.args.tooth,req.args.point);
        break;
      }
      case 'extract_component': {
        if (!importedMesh) throw new Error('请先导入模型文件');
        const { point, radius, component } = req.args;
        const patchFaces =
          point && radius ? importedMesh.patch_faces(point[0], point[1], point[2], radius) : undefined;
        const sub = patchFaces
          ? importedMesh.extract_patch(patchFaces)
          : importedMesh.extract_component(component);
        marginTracer?.free();
        marginTracer = null;
        crownEditor?.free();
        crownEditor = null;
        reconEditor?.free();
        reconEditor = null;
        dropCrownEdit9();
        toothMesh?.free();
        selectedComponent = patchFaces ? null : component;
        toothMesh = sub;
        marginTracer = make_margin_tracer(sub);
        reconEditor = make_crown_editor(sub);
        toothStale = false;
        const packed = packOpenResult(sub);
        if (patchFaces) {
          packed.out.patchFaces = patchFaces;
          packed.transfer.push(patchFaces.buffer);
        }
        result = packed.out;
        transfer = packed.transfer;
        break;
      }
      case 'pick_component': {
        if (!importedMesh) throw new Error('请先导入模型文件');
        const [px, py, pz] = req.args.point;
        result = importedMesh.pick_component(px, py, pz);
        break;
      }
      case 'recon_edit': {
        if (!reconEditor) throw new Error('请先在 FDI 牙位列表或模型上选择一颗目标牙');
        const a = req.args;
        const started = performance.now();
        const res = reconEditor.prepare_brush(
          a.hit[0],
          a.hit[1],
          a.hit[2],
          a.radius,
          a.strength,
          a.kind,
        );
        toothStale = true;
        const packed = packEditResult(res, performance.now() - started, false);
        result = packed.out;
        transfer = packed.transfer;
        break;
      }
      case 'recon_undo': {
        if (!reconEditor) throw new Error('请先选择目标牙');
        const started = performance.now();
        const res = reconEditor.undo();
        toothStale = true;
        const packed = packEditResult(res, performance.now() - started, false);
        result = packed.out;
        transfer = packed.transfer;
        break;
      }
      case 'recon_reset': {
        if (!reconEditor) throw new Error('请先选择目标牙');
        const started = performance.now();
        const res = reconEditor.reset();
        toothStale = true;
        const packed = packEditResult(res, performance.now() - started, false);
        result = packed.out;
        transfer = packed.transfer;
        break;
      }
      case 'analyze_axis': {
        ensureToothFresh();
        const mesh = activeMesh();
        if (!mesh) throw new Error('请先导入模型文件（并选择目标牙）');
        const [ax, ay, az] = req.args.axis;
        const points = req.args.points;
        if (points && !marginTracer) throw Error('请重新定位预备体');
        const out = packSurvey(points
          ? marginTracer!.survey_margin(Float64Array.from(points), ax, ay, az, 0)
          : analyze_axis(mesh, ax, ay, az));
        result = out;
        transfer = [out.depths.buffer, out.obstructions.buffer];
        break;
      }
      case 'optimize_axis': {
        ensureToothFresh();
        const mesh = activeMesh();
        if (!mesh) throw new Error('请先导入模型文件（并选择目标牙）');
        const [ax, ay, az] = req.args.axis;
        const points = req.args.points;
        if (points) {
          if (!marginTracer) throw Error('请重新定位预备体');
          const res = marginTracer.survey_margin(Float64Array.from(points), ax, ay, az, req.args.maxTiltDeg);
          const tilt = res.tilt_deg;
          const after = packSurvey(res);
          result = { axis: after.axis, ratio: after.ratio, tilt, after } satisfies OptimizeAxisResult;
          transfer = [after.depths.buffer, after.obstructions.buffer];
          break;
        }
        const opt = optimize_axis(mesh, ax, ay, az, req.args.maxTiltDeg);
        const out: OptimizeAxisResult = {
          axis: [opt[0], opt[1], opt[2]],
          ratio: opt[3],
        };
        result = out;
        break;
      }
      case 'set_axis': {
        ensureToothFresh();
        if (!marginTracer) throw new Error('请先在 FDI 牙位列表或模型上选择一颗目标牙');
        const [ax, ay, az] = req.args.axis;
        const applied = marginTracer.set_axis(ax, ay, az);
        dropCrownEdit9();
        result = Array.from(applied);
        break;
      }
      case 'preview_sink': {
        ensureToothFresh();
        if (!marginTracer) throw new Error('请先识别边缘线');
        const {points,depth,expansion,center} = req.args;
        const preview = marginTracer.preview_sink(new Float64Array(points), depth, expansion, center);
        const packed = packMarginResult(preview);
        result = packed.out;
        transfer = packed.transfer;
        break;
      }
      case 'prep_slice': {
        if (!reconEditor) throw new Error('请先选择预备体');
        const {origin: [x,y,z],normal: [a,b,c]} = req.args;
        const lines = reconEditor.slice(x,y,z,a,b,c);
        result = lines;
        transfer = [lines.buffer];
        break;
      }
      case 'sink_margin': {
        ensureToothFresh();
        if (!marginTracer) throw new Error('请先选择目标牙并识别边缘线');
        const margin = marginTracer.sink_margin_on(new Float64Array(req.args.points), req.args.depth);
        dropCrownEdit9();
        const packed = packMarginResult(margin);
        result = packed.out;
        transfer = packed.transfer;
        break;
      }
      case 'crown_review': {
        ensureToothFresh();
        const temporary = !crownEditor && !crownEdit9 ? marginTracer?.fitted_editor() : null;
        const editor=crownEditor??crownEdit9??temporary;
        if(!editor)throw Error('没有可复核的牙冠');
        try {
          const review=reviewCrown(editor,crownEditor?null:marginTracer,sources,crownRevision,req.args,
            crownEditor ? linkedContacts : undefined);
          result=review;
          for(const side of [review.mesial,review.distal])if(side)transfer.push(side.values.buffer);
          if(review.opposingValues)transfer.push(review.opposingValues.buffer);
          if(review.shadowValues)transfer.push(review.shadowValues.buffer);
          for(const path of review.paths??[])transfer.push(path.values.buffer);
        } finally {temporary?.free()}
        break;
      }
      case 'adapt_dynamic': {
        ensureToothFresh();
        if(!marginTracer||crownEditor)throw Error('请先生成带有分区的牙冠');
        if(generated.get(marginTracer)?.tooth!==req.args.tooth)throw Error('牙位已变化，请先重新生成');
        const ed=ensureCrownEdit9();
        const started=performance.now();
        const relief=adaptDynamic(ed,marginTracer,sources,req.args);
        const packed=packEditResult(relief.result,performance.now()-started,false);
        packed.out.dynamicStatus=relief.status;
        packed.out.outerOffset=ed.outer_offset;
        clearLiveProbe();
        result=packed.out;
        transfer=packed.transfer;
        break;
      }
      case 'edit_feature':
      case 'adapt_current': {
        if(!marginTracer||crownEditor)throw Error('请先生成带有解剖标志的牙冠');
        const ed=ensureCrownEdit9();
        const started=performance.now();
        const res=req.method==='edit_feature'
          ? ed.edit_feature(marginTracer,req.args.index,req.args.radius,req.args.amount)
          : ed.adapt_current(marginTracer,req.args.proximal,req.args.occlusal);
        const packed=packEditResult(res,performance.now()-started,false);
        packed.out.outerOffset=ed.outer_offset;
        result=packed.out;
        transfer=packed.transfer;
        break;
      }
      case 'crown_deform': {
        const ed = ensureCrownEdit9();
        const a = req.args;
        const started = performance.now();
        const res = ed.deform(
          a.kind,
          a.center[0],
          a.center[1],
          a.center[2],
          a.axis[0],
          a.axis[1],
          a.axis[2],
          a.radius,
          a.amount,
        );
        const packed = packEditResult(res, performance.now() - started, false);
        packed.out.outerOffset = ed.outer_offset;
        result = packed.out;
        transfer = packed.transfer;
        break;
      }
      case 'crown_screw_channel': {
        const ed = ensureCrownEdit9();
        const a = req.args;
        const started = performance.now();
        const res = ed.screw_channel(
          a.origin[0],
          a.origin[1],
          a.origin[2],
          a.dir[0],
          a.dir[1],
          a.dir[2],
          a.radius,
        );
        // 螺丝通道改变拓扑（增加圆柱壁三角带），必须回传索引
        const packed = packEditResult(res, performance.now() - started, true);
        packed.out.outerOffset = ed.outer_offset;
        result = packed.out;
        transfer = packed.transfer;
        break;
      }
      case 'crown_thickness_map': {
        ensureToothFresh();
        const target = crownEditor ?? crownEdit9 ?? marginTracer;
        if (!target) throw new Error('请先生成牙冠，再进行壁厚检测');
        const heat = target.thickness_map(req.args.threshold);
        const packed = packHeatmap(heat);
        result = packed.out;
        transfer = packed.transfer;
        break;
      }
      case 'crown_occlusion_map': {
        ensureToothFresh();
        const target = req.args.prep ? reconEditor : crownEditor ?? crownEdit9 ?? marginTracer;
        if (!target) throw new Error('请选择待检测的模型');
        const a = req.args;
        const opp =
          a.opposing !== undefined && a.opposing >= 0 && a.opposing < sources.length
            ? sources[a.opposing]
            : pickOpposing(a.tooth);
        const dz = isUpperTooth(a.tooth) ? -1 : 1;
        const probe = !a.prep && getProbe({side:'occlusion',tooth:a.tooth,opposing:a.opposing});
        const ed = crownEditor ?? crownEdit9;
        const heat = probe && ed ? probe.measure_edited(ed,a.threshold)
          : probe && marginTracer ? probe.measure_generated(marginTracer,a.threshold)
          : target.occlusion_map(opp, 0, 0, dz, a.threshold);
        const packed = packHeatmap(heat);
        result = packed.out;
        transfer = packed.transfer;
        break;
      }
      case 'crown_section': {
        ensureToothFresh();
        const plane=req.args;
        const [x,y,z]=plane.origin,[a,b,c]=plane.normal;
        if(!sectionMesh){
          const temporary=!crownEditor&&!crownEdit9 ? marginTracer?.fitted_editor() : null;
          const editor=crownEditor??crownEdit9??temporary;
          if(!editor)throw Error('请先生成牙冠，再生成剖面图解');
          try{
            const model=editor.result();
            try{
              sectionMesh={positions:model.positions(),indices:model.indices(),
                bounds:Array.from(model.bounds()),offset:editor.outer_offset};
            }finally{model.free()}
          }finally{temporary?.free()}
        }
        const jaw=plane.opposing===undefined?null:sources[plane.opposing];
        const out:CrownSection={
          crown:sliceSurface(sectionMesh,plane),
          ...sliceLayers(sectionMesh,sectionMesh.offset,plane),
          prep:plane.prep&&reconEditor ? reconEditor.slice(x,y,z,a,b,c):null,
          opposing:jaw ? opposingLines(jaw,plane,sectionMesh.bounds):null,
        };
        result=out;
        transfer=[out.crown.buffer,out.inner.buffer,out.outer.buffer];
        if(out.prep)transfer.push(out.prep.buffer);
        if(out.opposing)transfer.push(out.opposing.buffer);
        break;
      }
      case 'crown_slice': {
        ensureToothFresh();
        const target = crownEditor ?? crownEdit9 ?? marginTracer;
        if (!target) throw new Error('请先生成牙冠，再生成剖面图解');
        const [ox, oy, oz] = req.args.origin;
        const [nx, ny, nz] = req.args.normal;
        const ed = crownEditor ?? crownEdit9;
        const segs = ed
          ? ed.slice(ox, oy, oz, nx, ny, nz)
          : marginTracer!.slice_crown(ox, oy, oz, nx, ny, nz);
        result = segs;
        transfer = [segs.buffer];
        break;
      }
      case 'select_tooth': {
        if (!importedMesh) throw new Error('请先导入 STL 模型');
        const [px, py, pz] = req.args.point;
        // 真实几何分片：取拾取点最近三角面所在的连通分片（保留原始坐标）
        const sub = importedMesh.extract_tooth(px, py, pz);
        marginTracer?.free();
        marginTracer = null;
        crownEditor?.free();
        crownEditor = null;
        reconEditor?.free();
        reconEditor = null;
        dropCrownEdit9();
        toothMesh?.free();
        selectedComponent = null;
        toothMesh = sub;
        marginTracer = make_margin_tracer(sub);
        reconEditor = make_crown_editor(sub);
        toothStale = false;
        const res: ToothRegionResult = {
          bounds: Array.from(sub.bounds()),
          vertexCount: sub.vertex_count,
          triangleCount: sub.triangle_count,
        };
        result = res;
        break;
      }
      case 'select_shell': {
        if (!importedMesh) throw new Error('请先导入模型文件');
        const [px, py, pz] = req.args.point;
        // 多壳体模型（如全牙列）按拾取点提取单颗牙冠分片（保留原始坐标）；不做边缘线追踪
        const sub = importedMesh.extract_tooth(px, py, pz);
        crownEditor?.free();
        crownEditor = null;
        marginTracer?.free();
        marginTracer = null;
        toothMesh?.free();
        selectedComponent = null;
        toothMesh = sub;
        const res: ToothRegionResult = {
          bounds: Array.from(sub.bounds()),
          vertexCount: sub.vertex_count,
          triangleCount: sub.triangle_count,
        };
        result = res;
        break;
      }
      case 'estimate_axis': {
        const mesh = activeMesh();
        if (!mesh) throw new Error('请先导入 STL 模型');
        result = Array.from(estimate_axis(mesh));
        break;
      }
      case 'extreme_vertex': {
        const mesh = activeMesh();
        if (!mesh) throw new Error('请先导入 STL 模型');
        const [x, y, z] = req.args.axis;
        result = Array.from(mesh.extreme_vertex(x, y, z));
        break;
      }
      case 'detect_margin': {
        ensureToothFresh();
        const mesh = activeMesh();
        if (!mesh) throw new Error('请先导入 STL 模型');
        if (!marginTracer) {
          marginTracer = make_margin_tracer(mesh);
        }
        const [sx, sy, sz] = req.args.seed;
        const [ax, ay, az] = req.args.axis;
        const margin = marginTracer.propose_margin(sx, sy, sz, ax, ay, az);
        const packed = packMarginResult(margin);
        result = packed.out;
        transfer = packed.transfer;
        break;
      }
      case 'project_margin_edit': {
        ensureToothFresh();
        if (!marginTracer) throw new Error('请先选择目标牙');
        const points = marginTracer.project_margin_edit(
          new Float64Array(req.args.before), new Float64Array(req.args.after),
        );
        result = points;
        transfer = [points.buffer];
        break;
      }
      case 'surface_distance': {
        ensureToothFresh();
        const mesh = activeMesh();
        if (!mesh) throw new Error('请先导入 STL 模型');
        if (!marginTracer) {
          marginTracer = make_margin_tracer(mesh);
        }
        const [px, py, pz] = req.args.point;
        result = marginTracer.surface_distance(px, py, pz);
        break;
      }
      case 'follow_margin': {
        ensureToothFresh();
        const mesh = activeMesh();
        if (!mesh) throw new Error('请先导入 STL 模型');
        if (!marginTracer) {
          marginTracer = make_margin_tracer(mesh);
        }
        const margin = marginTracer.follow_margin(new Float64Array(req.args.points));
        const packed = packMarginResult(margin);
        result = packed.out;
        transfer = packed.transfer;
        break;
      }
      case 'update_groove': {
        const { tooth, plan } = req.args;
        const issue = validate(plan);
        if (issue) throw new Error(issue);
        const current = marginTracer && generated.get(marginTracer);
        if (!marginTracer || !current || toothStale || crownEditor || current.tooth !== tooth ||
            current.key !== crownGeometryKey(plan)) {
          throw new Error('牙位、预备体或单冠参数已变化，请重新生成牙冠');
        }
        const groove = grooveInputs(plan);
        const args = [groove?.width, groove?.gingival ?? 0, groove?.top ?? 0] as const;
        result = crownEdit9
          ? marginTracer.update_edited_groove(crownEdit9, ...args)
          : marginTracer.update_groove(...args);
        break;
      }
      case 'suggest_rim_axis':
      case 'apply_rim_axis': {
        ensureToothFresh();
        const {revision,tooth,plan,gridStep}=req.args;
        const current=marginTracer && generated.get(marginTracer);
        if(!marginTracer || !current || revision!==crownRevision || current.tooth!==tooth ||
           gridStep!==current.gridStep || validate(plan) || current.key!==crownGeometryKey(plan))
          throw Error('牙位、设计参数或网格版本已变化，请先重新复核');
        if(crownEditor || crownEdit9 || marginTracer.can_undo_sculpt() ||
           marginTracer.sculpt_mask().some(v=>v!==0))
          throw Error('检测到冠编辑或保护区，已保留原冠。请在未编辑的基准冠上优化就位道。');
        const pending=proposedAxis.get(marginTracer);
        proposedAxis.delete(marginTracer);
        if(req.method==='suggest_rim_axis'){
          const suggestion:RimSuggestion=JSON.parse(marginTracer.suggest_rim_axis(req.args.maxTiltDeg));
          if(suggestion.axis)proposedAxis.set(marginTracer,{revision,axis:suggestion.axis});
          result=suggestion;
          break;
        }
        const {axis}=req.args;
        if(!pending || pending.revision!==revision || axis.length!==3 ||
          !pending.axis.every((v,i)=>Number.isFinite(v)&&v===axis[i]))
          throw Error('候选方向已失效，请重新搜索');
        const a=crownInputs(plan);
        const started=performance.now();
        const res=marginTracer.apply_rim_axis(axis[0],axis[1],axis[2],a.cementGap,
          a.sealWidth,a.minOcclusal,a.minWall,gridStep);
        clearLiveProbe();
        fittedTemplate=marginTracer.fitted_template();
        const packed=packDesignResult(res,performance.now()-started,marginTracer);
        result=packed.out;
        transfer=packed.transfer;
        break;
      }
      case 'design_crown': {
        const issue = validate(req.args.plan);
        if (issue) throw new Error(issue);
        ensureToothFresh();
        const mesh = activeMesh();
        if (!mesh) throw new Error('请先导入 STL 模型');
        if (req.args.preserveEdits && (crownEditor || !marginTracer ||
            generated.get(marginTracer)?.tooth !== req.args.tooth)) {
          throw new Error('原冠与当前牙位不匹配，无法迁移编辑');
        }
        if (!marginTracer) {
          marginTracer = make_margin_tracer(mesh);
        }
        const a = {...req.args, ...crownInputs(req.args.plan)};
        const started = performance.now();
        marginTracer.set_profile(...a.profile);
        marginTracer.set_manufacturing(a.block, a.groove?.width, a.groove?.gingival ?? 0,
          a.groove?.top ?? 0, a.burRadius ?? undefined);
        marginTracer.set_local_scan(!!toothMesh && selectedComponent === null);
        if (toothMesh && importedMesh && importedMesh.component_count > 1) {
          const info: { teeth: { fdi: number; component: number; bounds: number[] }[] } = JSON.parse(
            importedMesh.analyze_for_tooth(a.tooth),
          );
          const b = toothMesh.bounds();
          const target = info.teeth.find((t) => t.fdi === a.tooth);
          // Only use neighbours when this label actually matches the selected fragment.
          if (target && target.component === selectedComponent) {
            const mesial =
              a.tooth % 10 === 1
                ? ({ 11: 21, 21: 11, 31: 41, 41: 31 } as Record<number, number>)[a.tooth]
                : a.tooth - 1;
            for (const [slot, code] of [mesial, a.tooth + 1].entries()) {
              const near = info.teeth.filter((t) => t.fdi === code);
              if (near.length !== 1) continue;
              const sub = importedMesh.extract_component(near[0].component);
              try {
                marginTracer.set_contact_scan(slot, sub);
              } finally {
                sub.free();
              }
            }
          }
          if (sources.length === 2) {
            const z = sources.map((s) => {
              const b = s.bounds();
              return (b[2] + b[5]) / 2;
            });
            if (Math.abs(z[0] - z[1]) > 3) {
              const opposing = z[0] > z[1] === isUpperTooth(a.tooth) ? 1 : 0;
              const center = (b[2] + b[5]) / 2;
              if (Math.abs(z[opposing] - center) > Math.abs(z[1 - opposing] - center)) {
                marginTracer.set_contact_scan(2, sources[opposing]);
              }
            }
          }
        }
        const inputs = [
          new Float64Array(a.marginPoints),
          a.tooth,
          a.cementGap,
          a.sealWidth,
          a.minOcclusal,
          a.minWall,
          a.gridStep,
          a.fittedTemplate,
        ] as const;
        // Borrow the live editor. It remains authoritative if any validation fails.
        const res = !a.preserveEdits ? marginTracer.design_with_template(...inputs)
          : crownEdit9 ? marginTracer.refit_edited(crownEdit9, ...inputs)
          : marginTracer.refit_sculpt(...inputs);
        // Retain full precision on the private replay record, outside React state.
        fittedTemplate = marginTracer.fitted_template();
        const elapsedMs = performance.now() - started;
        const packed = packDesignResult(res, elapsedMs, marginTracer);
        if (a.preserveEdits) packed.out.transferredSculpt = marginTracer.can_undo_sculpt();
        generated.set(marginTracer, { tooth: a.tooth, key: crownGeometryKey(a.plan), gridStep:a.gridStep });
        dropCrownEdit9();
        result = packed.out;
        transfer = packed.transfer;
        break;
      }
      case 'transform_crown': {
        ensureToothFresh();
        if (!activeMesh()) throw new Error('请先导入 STL 模型');
        if (!marginTracer) throw new Error('请先生成内表面与牙冠，再进行变换');
        const a = req.args;
        const started = performance.now();
        // 真实算法：以变换参数修改 CrownPlacement 后重跑 build_crown（颈缘适配 + 厚度矫正 + 认证）。
        const res = marginTracer.transform_crown(
          a.tx,
          a.ty,
          a.tz,
          a.qx,
          a.qy,
          a.qz,
          a.qw,
          a.scale,
          a.minOcclusal,
          a.minWall,
          a.resetFirst,
        );
        const elapsedMs = performance.now() - started;
        const packed = packDesignResult(res, elapsedMs, marginTracer);
        dropCrownEdit9();
        result = packed.out;
        transfer = packed.transfer;
        break;
      }
      case 'shape_crown': {
        if (!marginTracer) throw new Error('请先生成内表面与牙冠，再调整牙冠形态');
        const a = req.args;
        const started = performance.now();
        // 真实算法：按新的解剖形态参数重建牙冠模板并重新装配（自动就位 + 厚度矫正 + 认证）。
        const res = marginTracer.shape_crown(
          a.mesiodistal,
          a.buccolingual,
          a.height,
          a.wear,
          a.cuspHeight,
          a.minOcclusal,
          a.minWall,
        );
        const elapsedMs = performance.now() - started;
        const packed = packDesignResult(res, elapsedMs, marginTracer);
        dropCrownEdit9();
        result = packed.out;
        transfer = packed.transfer;
        break;
      }
      case 'brush_stream': {
        const editor=crownEditor??crownEdit9??marginTracer;
        if(!editor)throw Error('未找到正在编辑的牙冠');
        if(!crownEditor)ensureToothFresh();
        const {samples}=req.args;
        if(!samples.length||samples.length>8)throw Error('笔画采样数无效');
        if(req.args.begin){
          const edit=crownEditor??crownEdit9;
          if(edit)edit.begin_stroke();
          else marginTracer!.begin_sculpt_stroke();
        }
        const start=performance.now();
        const reply:BrushStreamReply={processed:0,patches:[]};
        // Check each hit against the last accepted mesh. Yield to the viewport
        // between short bursts even when more pointer samples are pending.
        for(const a of samples){
          try{
            if(a.hit.length!==3||a.delta.length!==3 || (a.mode===0)!==!!a.arap)
              throw Error('笔画采样无效');
            const patch=editor.brush_delta(a.mode,new Float64Array([
              ...a.hit,...a.delta,a.radius,a.strength,...brushProfile(a)]));
            if(patch.length){
              reply.patches.push(patch);
              transfer.push(patch.buffer);
            }
          }catch(e){reply.error=e instanceof Error?e.message:String(e)}
          reply.processed++;
          if(performance.now()-start>=7)break;
        }
        if(reply.patches.length){
          crownRevision+=reply.patches.length;
          sectionMesh=undefined;
        }
        result=reply;
        break;
      }
      case 'brush_snapshot': {
        const edit=crownEditor??crownEdit9;
        if(req.args?.end){
          if(edit)edit.end_stroke();
          else marginTracer?.end_sculpt_stroke();
        }
        if(edit){
          const packed=packEditResult(edit.brush_snapshot(),0,false);
          packed.out.outerOffset=edit.outer_offset;
          result=packed.out;
          transfer=packed.transfer;
        }else{
          if(!marginTracer)throw Error('未找到正在编辑的牙冠');
          const packed=packSculptResult(marginTracer.brush_snapshot(),0,marginTracer.can_undo_sculpt());
          result=packed.out;
          transfer=packed.transfer;
        }
        break;
      }
      case 'shell_brush': {
        if (!crownEdit9) throw new Error('牙冠编辑已失效');
        const {mode, hit, delta, radius, strength} = req.args;
        const started = performance.now();
        const res = crownEdit9.precision_brush(mode, hit[0], hit[1], hit[2], delta[0], delta[1], delta[2], radius, strength, brushProfile(req.args));
        const packed = packEditResult(res, performance.now() - started, false);
        packed.out.outerOffset = crownEdit9.outer_offset;
        result = packed.out;
        transfer = packed.transfer;
        break;
      }
      case 'sculpt_crown': {
        ensureToothFresh();
        if (crownEdit9) throw new Error('牙冠表面已更新，请在当前网格上雕刻');
        if (!marginTracer) throw new Error('请先生成内表面与牙冠，再进行雕刻');
        const a = req.args;
        const started = performance.now();
        const res = marginTracer.precision_brush_crown(
          a.hit[0],
          a.hit[1],
          a.hit[2],
          a.delta[0],
          a.delta[1],
          a.delta[2],
          a.radius,
          a.strength,
          a.mode,
          brushProfile(a),
        );
        const elapsedMs = performance.now() - started;
        const packed = packSculptResult(res, elapsedMs, marginTracer.can_undo_sculpt());
        dropCrownEdit9();
        result = packed.out;
        transfer = packed.transfer;
        break;
      }
      case 'sculpt_begin_stroke': {
        if (!marginTracer) throw new Error('请先生成内表面与牙冠，再进行雕刻');
        if (crownEdit9) crownEdit9.begin_stroke();
        else marginTracer.begin_sculpt_stroke();
        result = true;
        break;
      }
      case 'sculpt_end_stroke': {
        if (!marginTracer) throw new Error('请先生成内表面与牙冠，再进行雕刻');
        if (crownEdit9) crownEdit9.end_stroke();
        else marginTracer.end_sculpt_stroke();
        result = true;
        break;
      }
      case 'undo_sculpt':
      case 'redo_sculpt': {
        if (!marginTracer) throw new Error('请先生成内表面与牙冠');
        const started = performance.now();
        const res = req.method==='redo_sculpt' ? marginTracer.redo_sculpt() : marginTracer.undo_sculpt();
        const elapsedMs = performance.now() - started;
        const packed = packSculptResult(res, elapsedMs, marginTracer.can_undo_sculpt());
        packed.out.canRedo=marginTracer.can_redo_sculpt();
        dropCrownEdit9();
        result = packed.out;
        transfer = packed.transfer;
        break;
      }
      case 'reset_sculpt': {
        if (!marginTracer) throw new Error('请先生成内表面与牙冠');
        const started = performance.now();
        const res = marginTracer.reset_sculpt();
        const elapsedMs = performance.now() - started;
        const packed = packSculptResult(res, elapsedMs, marginTracer.can_undo_sculpt());
        dropCrownEdit9();
        result = packed.out;
        transfer = packed.transfer;
        break;
      }
      case 'crown_editor_open': {
        const started = performance.now();
        // A buffer-only request is the original standalone editor API. It
        // requires neither a preloaded scan nor a paired-case prescription.
        const input=req.args;
        const standalone=input && 'bytes' in input && !('tooth' in input)
          ? open_mesh(new Uint8Array(input.bytes),input.format) : undefined;
        const mesh = standalone ?? activeMesh();
        if (!mesh) throw new Error('请先导入模型文件');
        const version=crownRevision;
        const pair=input && 'tooth' in input ? await openPaired(input) : undefined;
        if(version!==crownRevision){
          pair?.editor.free();
          pair?.contacts?.free();
          standalone?.free();
          throw Error('当前病例已变化，请重新打开牙冠');
        }
        let editor: CrownEditor;
        try {
          if(standalone && standalone.component_count!==1) throw Error('直接编辑需要单个连通的牙冠模型');
          editor=pair?.editor ?? make_sculpt_editor(mesh);
        } finally { standalone?.free(); }
        clearPair();
        linkedContacts=pair?.contacts;
        registeredLining=!!pair?.lining;
        crownEditor?.free();
        crownEditor=editor;
        const res = crownEditor.result();
        const elapsedMs = performance.now() - started;
        const packed = packEditResult(res, elapsedMs, true);
        result = {...packed.out,lining:pair?.lining,canRedo:editor.can_redo()};
        transfer = packed.transfer;
        break;
      }
      case 'case_history':
        if(!crownEditor)throw Error('尚未加载病例牙冠');
        result=crownEditor.case_history();
        transfer=[(result as Uint8Array).buffer];
        break;
      case 'case_targets':
        if(!crownEditor || !registeredLining)throw Error('当前病例未绑定内壁');
        crownEditor.imported_targets(req.args.minimum,req.args.edge);
        result=true;
        break;
      case 'crown_sculpt': {
        if (!crownEditor) throw new Error('请先打开牙冠模型，再进行编辑');
        const a = req.args;
        const started = performance.now();
        const res = crownEditor.precision_brush(
          a.mode ?? (a.smooth ? 3 : 0),
          a.hit[0],
          a.hit[1],
          a.hit[2],
          a.delta[0],
          a.delta[1],
          a.delta[2],
          a.radius,
          a.strength,
          brushProfile(a),
        );
        const elapsedMs = performance.now() - started;
        const packed = packEditResult(res, elapsedMs, false);
        result = packed.out;
        transfer = packed.transfer;
        break;
      }
      case 'build_minimum_shell': {
        // Restore only a temporary editor. A measurement never replaces the live
        // crown, advances the geometry revision or touches the undo stack.
        const editor=restore_crown_draft(req.args.data);
        try{
          const cap=editor.minimum_shell();
          try{
            const indices=cap.indices(),faceErrors=cap.face_errors();
            const out:MinimumReference={
              positions:cap.positions(),indices,normals:cap.normals(),
              margin:cap.margin_points(),faceErrors,...referenceGroups(indices,faceErrors),
              maxError:cap.max_error,rmsError:cap.rms_error,
              minWall:cap.min_wall,minOcclusal:cap.min_occlusal,
              marginThickness:cap.margin_thickness,warning:cap.warning(),
            };
            result=out;
            transfer=[out.positions.buffer,out.indices.buffer,out.normals.buffer,out.margin.buffer,out.faceErrors.buffer];
          }finally{cap.free()}
        }finally{editor.free()}
        break;
      }
      case 'save_crown_draft': {
        const temporary = !crownEditor && !crownEdit9 ? marginTracer?.fitted_editor() : null;
        const editor = crownEditor ?? crownEdit9 ?? temporary;
        if (!editor) throw Error('未找到可保存的牙冠');
        try {
          const bytes = editor.crown_draft();
          result = bytes;
          transfer = [bytes.buffer];
        } finally { temporary?.free(); }
        break;
      }
      case 'restore_crown_draft': {
        const editor = restore_crown_draft(req.args.data);
        const packed = packEditResult(editor.result(),0,true);
        clearLiveProbe();
        installImported(editor.to_mesh());
        crownEditor = editor;
        packed.out.outerOffset = editor.outer_offset;
        result = packed.out;
        transfer = packed.transfer;
        break;
      }
      case 'refine_patch': {
        const editor = ensureCrownEdit9();
        const start = performance.now();
        const {hit,radius} = req.args;
        const res = editor.refine_patch(new Float64Array(hit),radius,brushProfile(req.args));
        clearLiveProbe();
        const packed = packEditResult(res,performance.now()-start,true);
        packed.out.outerOffset = editor.outer_offset;
        result = packed.out;
        transfer = packed.transfer;
        break;
      }
      case 'crown_mask': {
        const editor = crownEditor ?? crownEdit9 ?? marginTracer;
        if (!editor) throw Error('请先生成或导入牙冠');
        const a = req.args;
        let weights: Float32Array;
        switch(a.op) {
          case 'get': weights = editor.sculpt_mask(); break;
          case 'set': editor.set_sculpt_mask(a.weights); weights = editor.sculpt_mask(); break;
          case 'clear': weights = editor.clear_sculpt_mask(); break;
          case 'invert': weights = editor.invert_sculpt_mask(); break;
          case 'soften': weights = editor.soften_sculpt_mask(); break;
          case 'undo': weights = editor.undo_sculpt_mask(); break;
          case 'paint': case 'erase':
            weights = editor.paint_sculpt_mask(a.op==='erase',a.hit[0],a.hit[1],a.hit[2],
              a.radius,a.strength,brushProfile(a)); break;
          default: throw Error('未知遮罩操作');
        }
        result = weights;
        transfer = [weights.buffer];
        break;
      }
      case 'warm_sculpt_index': {
        (crownEditor ?? crownEdit9 ?? marginTracer)?.warm_sculpt_index();
        result = true;
        break;
      }
      case 'crown_sculpt_begin': {
        if (!crownEditor) throw new Error('请先打开牙冠模型，再进行编辑');
        crownEditor.begin_stroke();
        result = true;
        break;
      }
      case 'crown_sculpt_end': {
        if (!crownEditor) throw new Error('请先打开牙冠模型，再进行编辑');
        crownEditor.end_stroke();
        result = true;
        break;
      }
      case 'crown_redo':
      case 'crown_undo': {
        // 任务 9：选中牙冠的自由编辑（变形 / 螺丝通道）也可撤销；直接打开的牙冠模型优先
        const ed = crownEditor ?? crownEdit9;
        if (!ed) throw new Error('请先打开牙冠模型或先生成牙冠');
        const started = performance.now();
        const res = req.method==='crown_redo' ? ed.redo() : ed.undo();
        const elapsedMs = performance.now() - started;
        // 撤销可能回退拓扑变化（螺丝通道），需要回传索引与原拓扑对齐
        const packed = packEditResult(res, elapsedMs, true);
        packed.out.outerOffset = ed.outer_offset;
        packed.out.canRedo=ed.can_redo() && (ed===crownEditor || packed.out.canUndo);
        if (ed === crownEdit9 && !packed.out.canUndo) {
          marginTracer?.adopt_sculpt_mask(ed);
          dropCrownEdit9();
        }
        result = packed.out;
        transfer = packed.transfer;
        break;
      }
      case 'crown_reset': {
        const ed = crownEditor ?? crownEdit9;
        if (!ed) throw new Error('请先打开牙冠模型或先生成牙冠');
        const started = performance.now();
        const res = ed.reset();
        const elapsedMs = performance.now() - started;
        const packed = packEditResult(res, elapsedMs, true);
        packed.out.outerOffset = ed.outer_offset;
        if (ed === crownEdit9) {
          marginTracer?.adopt_sculpt_mask(ed);
          dropCrownEdit9();
        }
        result = packed.out;
        transfer = packed.transfer;
        break;
      }
      case 'crown_transform': {
        if (!crownEditor) throw new Error('请先打开牙冠模型，再进行变换');
        const a = req.args;
        const started = performance.now();
        const res = crownEditor.transform(
          a.pivot[0],
          a.pivot[1],
          a.pivot[2],
          a.tx,
          a.ty,
          a.tz,
          a.qx,
          a.qy,
          a.qz,
          a.qw,
          a.scale,
        );
        const elapsedMs = performance.now() - started;
        const packed = packEditResult(res, elapsedMs, false);
        result = packed.out;
        transfer = packed.transfer;
        break;
      }
      case 'export_crown': {
        if(req.args.revision!==undefined && req.args.revision!==crownRevision)
          throw Error('牙冠已改变，请重新复核后再导出');
        const format = req.args.format;
        let raw: Uint8Array;
        if (crownEditor) raw = crownEditor.export_mesh(format);
        else if (crownEdit9) raw = crownEdit9.export_mesh(format);
        else if (marginTracer) raw = marginTracer.export_crown(format);
        else throw new Error('请先生成或导入牙冠，再导出');
        const out = new Uint8Array(raw);
        result = out;
        transfer = [out.buffer];
        break;
      }
      default:
        throw new Error(`unknown method: ${(req as { method: string }).method}`);
    }
    if (req.method==='sculpt_crown' || req.method==='shell_brush' || req.method==='crown_sculpt') {
      attachLive(result as SculptResult|EditResult,req.args.live,transfer);
    }
    if(crownEditor && ['crown_editor_open','crown_reset','crown_undo','crown_redo','crown_transform','crown_sculpt','crown_screw_channel','crown_deform'].includes(req.method)){
      (result as EditResult).outerOffset=crownEditor.outer_offset;
      (result as EditResult).referenceChanged=['crown_reset','crown_undo','crown_redo','crown_transform','crown_screw_channel'].includes(req.method);
    }
    if (['design_crown','shape_crown','transform_crown','apply_rim_axis'].includes(req.method) && marginTracer) {
      if(toothMesh && selectedComponent===null){
        const faces:[Uint32Array,Uint32Array]=[marginTracer.local_face_ids(0),marginTracer.local_face_ids(1)];
        (result as DesignGenResult).flankFaces=faces;
        transfer.push(faces[0].buffer,faces[1].buffer);
      }
      (result as DesignGenResult).features=marginTracer.anatomical_features().split('\n').filter(Boolean).map(row=>{
        const [name,vertex,axial]=row.split('|');
        return {name,vertex:Number(vertex),axial:axial==='1'};
      });
    }
    if (['open_stl','open_mesh','append_mesh','select_tooth','select_shell','extract_component','design_crown',
      'apply_rim_axis','shape_crown','transform_crown','crown_editor_open','crown_transform','crown_deform',
      'crown_screw_channel','edit_feature','adapt_current','adapt_dynamic','shell_brush','crown_sculpt',
      'sculpt_crown','undo_sculpt','redo_sculpt','reset_sculpt','crown_undo','crown_redo','crown_reset','refine_patch','restore_crown_draft'].includes(req.method)) {
      crownRevision++;
      sectionMesh=undefined;
    }
    if (firstFreeEdit && !(result as EditResult).canUndo) dropCrownEdit9();
    if (fittedTemplate) transfer.push(fittedTemplate.buffer);
    self.postMessage({ id: req.id, ok: true, result, transfer, fittedTemplate }, transfer);
  } catch (err) {
    if (firstFreeEdit) dropCrownEdit9();
    const res: CoreResponse = { id: req.id, ok: false, error: String(err) };
    self.postMessage(res);
  }
};
