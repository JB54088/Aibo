import { patchColors, readReference, scanColors, type CaseReference } from './features/cases/scanCase';
import { scanBundle, scanTexture, selectJawScans, selectPreparationScans } from './features/cases/scanSelection';
import { clearPath, locatePreparation, marginSearchDegrees, preparationAxes, prepareInsertion } from './features/margin-editor/preparationAxis';
import { lazy, Suspense, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ExitEditDialog } from './components/ExitEditDialog';
import { keepMesh, sameMask, sameMesh, sameValues } from './features/cases/editChanges';
import { MarginStroke, marginHandles, moveMarginAt, rememberMargin, restoreMargin, type MarginHistory } from './features/margin-editor/margin';
import { finalizeRedraw, redrawMargin } from './features/margin-editor/marginRedraw';
import { CoreClient } from './services/coreClient';
import { useMinimumShell } from './features/inspection/useMinimumShell';
import { sliceReference, type SectionMark } from './features/inspection/sectionMeasure';
import { storeCrown, listCrowns, forgetCrown, readCrown, snapshotPair, type CrownDraft, type DraftHeader } from './features/cases/crownDrafts';
import { readAiCase, type AiCase } from './features/cases/aiCase';
import { makeChannel, throughPoint, type Tilt } from './features/crown-editor/channel';
import type {
  AppendResult,
  BrushStreamReply,
  AxisAnalyzeResult,
  DesignGenResult,
  CrownSection,
  EditOpenResult,
  EditResult,
  HeatmapPack,
  MarginDetectResult,
  MeshBuffers,
  OpenStlResult,
  OptimizeAxisResult,
  SculptResult,
  SourceInfo,
  ToothRegionResult,
} from './workers/worker';
import {
  IDENTITY_TRANSFORM,
  isIdentityTransform,
  transformQuaternion,
  type CrownTransform,
  type TransformMode,
} from './features/crown-editor/transform';
import Viewport from './components/Viewport';
import CrownTransformFields from './features/crown-editor/components/CrownTransformFields';
import {
  ModelDownloads, ModelLayers, useCaseModels, centerOfMargin, dieKey, names, printKey,
  preparationSync, loadModelBuilder, type Arch,
} from './features/model-builder';
import JawSimulator from './features/inspection/components/JawSimulator';
import Requirements from './features/cases/components/Requirements';
import { CaseDetails, CaseRail } from './features/cases/components/CaseDetails';
import { Icon } from './components/Icon';
import { crownGapMap, occlusionMap, type GapScale } from './features/inspection/occlusion';
import { CrownGapScale } from './features/inspection/components/CrownGapScale';
import {liveOverlay, type LiveRequest, type LiveOverlay} from './features/inspection/liveContacts';
import { displayMap, Profile, type SectionPlane } from './features/inspection/components/Inspection';
import { deformationAxis, gestureAmount, operations, type ArapCommand, type ArapKind } from './features/crown-editor/arap';
import { brushMode, initialBrushSettings, maskOperation, profileKey, protectedVertices, type BrushKind } from './features/crown-editor/crownBrush';
import { Layer, Views, ToolPanel, MarginHelp, Stepper, BrushControls, BrushIcon, ContactIcon, type Detector, type Tool } from './components/Workbench';
import { defaults, type Plan, exportPlan, calculationKey, crownGeometryKey, modelReview } from './features/cases/prescription';
import {initialGuidance,type Excursion} from './features/inspection/jawMotion';
import {volumeText} from './features/model-builder/format';
import {contactOverlay,reviewTicket,shadowOverlay,motionOverlay,type RimSuggestion} from './features/inspection/crownReview';
import {AnatomyPanel,ContactPanel,CrownFindings,FitComparison,ReviewPanel,RimPanel,mm,useCrownReview} from './features/inspection/components/CrownReview';
import {flankDistance} from './features/inspection/crownQuality';
import {fitOverlay,outerMovement,type FitView,type Movement} from './features/inspection/refitComparison';

/** 牙冠解剖形态参数（DentCraft anatomy 模板倍率）。 */
interface CrownShape {
  mesiodistal: number;
  buccolingual: number;
  height: number;
  wear: number;
  cuspHeight: number;
}

const DEFAULT_SHAPE: CrownShape = {
  mesiodistal: 1,
  buccolingual: 1,
  height: 1,
  wear: 0,
  cuspHeight: 1,
};

function sameShape(a: CrownShape, b: CrownShape): boolean {
  return (
    Math.abs(a.mesiodistal - b.mesiodistal) < 1e-9 &&
    Math.abs(a.buccolingual - b.buccolingual) < 1e-9 &&
    Math.abs(a.height - b.height) < 1e-9 &&
    Math.abs(a.wear - b.wear) < 1e-9 &&
    Math.abs(a.cuspHeight - b.cuspHeight) < 1e-9
  );
}

function boundsOf(flat: Float32Array): number[] {
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i + 2 < flat.length; i += 3) {
    for (let k = 0; k < 3; k++) {
      const v = flat[i + k];
      if (v < min[k]) min[k] = v;
      if (v > max[k]) max[k] = v;
    }
  }
  return [...min, ...max];
}

interface FileInfo {
  caseId: string;
  opened: number;
  name: string;
  size: number;
  /** 文件格式：stl / ply / obj */
  format: string;
  elapsedMs: number;
}

// Session identity is local. Never copy paths or identifiers from scanInfo.
function openCaseInfo() {
  return {caseId:crypto.randomUUID?.() ?? Array.from(crypto.getRandomValues(new Uint32Array(4))).join('-'), opened:Date.now()};
}

/** 导入用途：预备体扫描（设计牙冠）或已有牙冠模型（直接编辑）。 */
type ImportMode = 'prep' | 'crown';
type BrushPick = [number, number, number, number];

/** 正在直接编辑的导入牙冠网格（坐标保持导入时的模型坐标系，毫米）。 */
interface EditCrown {
  referenceKey:object;
  outerOffset?:number;
  positions: Float32Array;
  indices: Uint32Array;
  normals: Float32Array;
  bounds: number[];
  vertexCount: number;
  triangleCount: number;
  closed: boolean;
}

/** 顶点坐标签名（对顺序敏感，用于判断网格是否真的发生了形变）。 */
function checksumOf(flat: Float32Array): number {
  let sum = 0;
  for (let i = 0; i < flat.length; i++) sum += flat[i] * ((i % 97) + 1);
  return sum;
}

/** 任务 9：叠加建模后的 FDI 牙位划分结果（analyze_dentition JSON）。 */
interface DentitionTooth {
  fdi: number;
  component: number;
  isPrep: boolean;
  prepScore: number;
  triangles: number;
  centroid: number[];
  top: number[];
  bounds: number[];
}

interface DentitionInfo {
  components: number;
  teeth: DentitionTooth[];
  arches: { upper: boolean; teeth: number; midlineX: number }[];
}

/** 任务 9：数据修整中的模型编辑笔刷种类。 */
type ReconBrushKind = 'add' | 'remove' | 'smooth' | 'flatten';
/** 任务 9：边缘线编辑模式（点模式 / 线模式）。 */
type MarginTool = 'point' | 'line';
/** 任务 9：冠编辑变形类型。 */
type DeformKind = 'bulge' | 'taper' | 'stretch';
/** 任务 9：检测热力图状态（逐顶点颜色 + 统计）。 */
interface HeatState {
  mode: string;
  threshold: number;
  vertexCount: number;
  count: number;
  belowRatio: number;
  mean: number;
  min: number;
  max: number;
  colors: Float32Array;
  values: Float32Array;
  positions:Float32Array;
  limit:number;
  prep:boolean;
}
/** 任务 9：冠编辑（变形 / 螺丝通道）后的牙冠覆盖网格。 */
interface CrownOverride {
  outerOffset: number;
  brushSteps: number[];
  positions: Float32Array;
  indices: Uint32Array;
  normals: Float32Array;
  bounds: number[];
  closed: boolean;
  triangleCount: number;
  vertexCount: number;
  canUndo: boolean;
  undoSteps: number;
}

function isUpperFdi(code: number): boolean {
  const tens = Math.floor(code / 10);
  return tens === 1 || tens === 2;
}

/** 扁平顶点坐标中沿 dir 投影最大的顶点（咬合方向最靠外的牙冠顶点）。 */
function extremeAlong(flat: Float32Array, dir: number[]): [number, number, number] {
  let best = -Infinity;
  let bi = 0;
  for (let i = 0; i + 2 < flat.length; i += 3) {
    const d = flat[i] * dir[0] + flat[i + 1] * dir[1] + flat[i + 2] * dir[2];
    if (d > best) {
      best = d;
      bi = i;
    }
  }
  return [flat[bi] ?? 0, flat[bi + 1] ?? 0, flat[bi + 2] ?? 0];
}

/** 就位道倒凹深度使用与图例一致的 0 至 0.50 mm 绿黄红色标。 */
function undercutColors(depths: Float32Array): Float32Array {
  const n = depths.length;
  const colors = new Float32Array(n * 3);
  for(let i=0;i<n;i++) {
    if (depths[i] < 0) {
      colors.set([0.63, 0.62, 0.57], i*3);
      continue;
    }
    const t=Math.max(0,Math.min(1,depths[i]/0.5));
    colors[i*3]=Math.min(1,2*t);
    colors[i*3+1]=Math.min(1,2*(1-t));
    colors[i*3+2]=0.04;
  }
  return colors;
}

interface MarginMeta {
  pointCount: number;
  lengthMm: number;
  axis: number[];
}

type SculptQueueItem =
  | { kind: 'begin'; stream: boolean }
  | { kind: 'mask'; op: 'clear' | 'invert' | 'soften' | 'undo' }
  | {
      kind: 'stroke';
      mode: number;
      pick?: BrushPick;
      arap?: ArapCommand;
      hardness: number;
      falloff: 'gaussian' | 'smoothstep';
      hit: [number, number, number];
      delta: [number, number, number];
      radius: number;
      strength: number;
    }
  | { kind: 'end' };

const PrintWorkspace = lazy(loadModelBuilder);

export default function App() {
  const [printing, setPrinting] = useState(
    () => new URLSearchParams(window.location.search).get('module') === 'model-builder',
  );
  function showPrinting(open: boolean) {
    const url = new URL(window.location.href);
    if (open) url.searchParams.set('module', 'model-builder');
    else url.searchParams.delete('module', 'model-builder');
    window.history.replaceState(window.history.state, '', url);
    setPrinting(open);
  }
  const clientRef = useRef<CoreClient | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const appendInputRef = useRef<HTMLInputElement>(null);
  const detectTokenRef = useRef(0);
  const designTokenRef = useRef(0);
  const marginVersionRef = useRef(0);

  const [coreVersion, setCoreVersion] = useState<string | null>(null);
  const [corePing, setCorePing] = useState<string | null>(null);
  const [coreStack, setCoreStack] = useState('');
  const [mesh, setMesh] = useState<OpenStlResult | null>(null);
  const [fileInfo, setFileInfo] = useState<FileInfo | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [dragging, setDragging] = useState(false);

  const [tooth, setTooth] = useState(0);
  const [page, setPage] = useState<'setup' | 'editor'>('setup');
  const [plan, setPlan] = useState<Plan>({ ...defaults });
  const [draft, setDraft] = useState<Plan>({ ...defaults });
  // The explicitly linked demo uses only the built-in synthetic arches.
  // Normal cases still require selecting a tooth and confirming the margin.
  const [demoName]=useState(()=>printing ? null : new URLSearchParams(window.location.search).get('demo'));
  const exampleTooth=demoName==='motion' ? 46 : demoName==='models' ? 26 : 16;
  const [demoStage,setDemoStage] = useState<'load'|'generate'|'running'|null>(
    demoName==='occlusion' || demoName==='motion' || demoName==='models' ? 'load' : null);
  const [draftTooth, setDraftTooth] = useState(demoStage ? exampleTooth : 0);
  const [sampleActive, setSampleActive] = useState(false);
  const [patchFaces, setPatchFaces] = useState<Uint32Array>();
  const [inspectBoth, setInspectBoth] = useState(false);
  const beforeInspect = useRef<Record<string, number>>({});
  const [example, setExample] = useState(!!demoStage);
  const [draftMode, setDraftMode] = useState<ImportMode>('prep');
  const [files, setFiles] = useState<File[]>([]);
  // The pending chooser is cleared on submit. Print jobs retain exactly the
  // scan files successfully opened by the crown worker, in source order.
  const [caseFiles, setCaseFiles] = useState<File[]>([]);
  const [caseImages, setCaseImages] = useState<File[]>([]);
  const [adjustArch, setAdjustArch] = useState<Arch>();
  const [pendingCase, setPendingCase] = useState<{
    reference?:CaseReference; referenceIssue?:string; images:File[]; crown?:File; bites?:number; skipped?:number; cadResults?:number; ai?:AiCase
  }>({images:[]});
  const [registered,setRegistered]=useState<AiCase>();
  const [lining,setLining]=useState<EditOpenResult['lining']>();
  const registeredMargin=lining ? registered?.margin : undefined;
  const registeredAxis=lining ? registered?.axis : undefined;
  const [caseRef,setCaseRef] = useState<CaseReference>();
  const [textureWarning,setTextureWarning] = useState('');
  const [colorLabel,setColorLabel] = useState('');
  const [pairedCrown,setPairedCrown] = useState(false);
  const choiceId = useRef(0);
  const demoCrownFile = useRef<File | null>(null);
  const [loadingExample, setLoadingExample] = useState(false);
  const [savedVersion,setSavedVersion] = useState<Float32Array|null>(null);
  const draftId = useRef<string | null>(null);
  const [drafts,setDrafts] = useState<DraftHeader[]>([]);
  const [savingCrown,setSavingCrown] = useState(false);
  useEffect(() => {
    if (page !== 'setup') return;
    let active = true;
    void listCrowns().then(rows => { if (active) setDrafts(rows); }).catch(() => {
      if (active) setDrafts([]);
    });
    return () => {active = false;};
  },[page]);
  const [overview,setOverview] = useState(false);
  const [detailsOpen,setDetailsOpen] = useState(false);
  const [nearOnly,setNearOnly] = useState(false);
  const [checkOptions,setCheckOptions] = useState(false);
  const [gapScale,setGapScale] = useState<GapScale>({low:-0.10,high:0.23,proximal:true});
  const [detection,setDetection] = useState<Detector|null>(null);
  const [drawing,setDrawing] = useState(false);
  const [drawnPlane,setDrawnPlane] = useState<SectionPlane|null>(null);
  const [sectionPlane,setSectionPlane] = useState<SectionPlane|null>(null);
  const [sectionLayers,setSectionLayers]=useState<CrownSection|null>(null);
  const [sectionMarks,setSectionMarks]=useState<SectionMark[]>([]);
  const [showSectionJaw,setShowSectionJaw]=useState(true);
  const [prepSegments,setPrepSegments] = useState<Float32Array|null>(null);
  const [inspectionRevision,recheck] = useState(0);
  const [localDeform,setLocalDeform] = useState(true);
  const [arapKind, setArapKind] = useState<ArapKind>('translate');
  const [coreRatio, setCoreRatio] = useState(.32);
  const [basis, setBasis] = useState<Parameters<typeof deformationAxis>[0]>('auto');
  const [channelHeight,setChannelHeight] = useState(10);
  const [sinkLocal,setSinkLocal] = useState(false);
  const [sinkCenter,setSinkCenter] = useState(50);
  const [sinkExpansion,setSinkExpansion] = useState(0.10);
  const [sinkLayers,setSinkLayers] = useState([true,true,true]);
  const [sinkApplied,setSinkApplied] = useState<{before:Float32Array;after:Float32Array}|null>(null);
  const [sinkPreview,setSinkPreview] = useState<{request: object;res: MarginDetectResult}|null>(null);
  const directionRef=useRef<(() => number[] | undefined) | null>(null);
  const [tool, setTool] = useState<Tool | null>(null);
  const [group, setGroup] = useState(0);
  const [view, setView] = useState<{ id: number; animate?: boolean }>({ id: 8 });
  const [orbitMode, setOrbitMode] = useState('auto');
  const [rotationSpeed, setRotationSpeed] = useState(1);
  const [zoomSpeed, setZoomSpeed] = useState(1);
  const [workingSide, setWorkingSide] = useState(-1);
  const [alpha, setAlpha] = useState<Record<string, number>>({});
  const [layerOpen, setLayerOpen] = useState(window.innerWidth > 760);
  const [layerOptions, setLayerOptions] = useState(false);
  const [reviewOpen, setReviewOpen] = useState(false);
  const [toolsOpen, setToolsOpen] = useState(window.innerWidth > 760);
  const [wide, setWide] = useState(false);
  const [sourceNames, setSourceNames] = useState<string[]>([]);
  const [occlusionThreshold, setOcclusionThreshold] = useState(0.34);
  useEffect(() => {
    const compact = window.matchMedia('(max-width:760px)');
    const sync = () => {
      setLayerOpen(!compact.matches);
      setToolsOpen(!compact.matches);
    };
    compact.addEventListener('change', sync);
    return () => compact.removeEventListener('change', sync);
  }, []);

  // 全牙列 / 多壳体模型：先点选目标牙，之后只对该牙识别边缘线与生成牙冠
  const [toothRegion, setToothRegion] = useState<
    (ToothRegionResult & { pick: [number, number, number] }) | null
  >(null);
  const [awaitingPick, setAwaitingPick] = useState(false);
  const [exactPick, setExactPick] = useState(false);
  type PrepSuggestion = {point:[number,number,number]; component:number};
  const [pickBusy, setPickBusy] = useState(false);

  // 任务 8：导入用途（预备体扫描 → 设计牙冠；已有牙冠模型 → 直接编辑）与导入牙冠编辑状态
  const [importMode, setImportMode] = useState<ImportMode>('prep');
  const [editCrown, setEditCrown] = useState<EditCrown | null>(null);
  const [editPivot, setEditPivot] = useState<[number, number, number] | null>(null);
  const [editBusy, setEditBusy] = useState(false);
  const [editStatus, setEditStatus] = useState<string | null>(null);
  const [editCanUndo, setEditCanUndo] = useState(false);
  const [editMultiSource, setEditMultiSource] = useState(false);
  const [sculptKind, setBrushKind] = useState<Exclude<BrushKind,'drag'>>('add');
  const [brushOptions, setBrushOptions] = useState(false);
  const [exportStatus, setExportStatus] = useState<string | null>(null);
  const [exportBusy, setExportBusy] = useState(false);

  const [seed, setSeed] = useState<[number, number, number] | null>(null);
  const automaticSeed = useRef<typeof seed>(null);
  const [axis, setAxis] = useState<number[] | null>(null);
  // Keep a manually applied or registered case direction authoritative.
  const fixedInsertion = useRef(false);
  const [marginPoints, setMarginPoints] = useState<Float32Array | null>(null);
  const [marginHistory, setMarginHistory] = useState<MarginHistory>({ past: [], future: [] });
  const marginStroke = useRef<MarginStroke | null>(null);
  // Keep previews out of the committed rim used for generation, surveys and print jobs.
  const [rimPreview, setRimPreview] = useState<Float32Array | null>(null);
  const ink = useRef<{ start: number; axis: number[]; path: [number,number,number][] } | null>(null);
  const generatedForSelection = useRef(false);
  const [projectingMargin, setProjectingMargin] = useState(false);
  const [marginMeta, setMarginMeta] = useState<MarginMeta | null>(null);
  const [marginStatus, setMarginStatus] = useState<string | null>(null);
  const [marginBusy, setMarginBusy] = useState(false);
  const [marginEditMode, setMarginEditMode] = useState(false);

  // 步骤 3/4/5：内表面与牙冠
  const [design, setDesign] = useState<DesignGenResult | null>(null);
  const [designTooth, setDesignTooth] = useState<number | null>(null);
  const [designBusy, setDesignBusy] = useState(false);
  const [buildingModels, setBuildingModels] = useState<Plan>();
  const [grooveBusy, setGrooveBusy] = useState(false);
  const [designStatus, setDesignStatus] = useState<string | null>(null);
  const [showInner, setShowInner] = useState(false);
  const [showCrown, setShowCrown] = useState(true);
  const [crownXray, setCrownXray] = useState(false);
  const [gridStep, setGridStep] = useState(0.08);

  // 牙冠变换（未确认的预览变换 → 确认后交给算法重算）
  const [transform, setTransform] = useState<CrownTransform>(IDENTITY_TRANSFORM);
  const [transformMode, setTransformMode] = useState<TransformMode>('translate');
  const [placementJob, setPlacementJob] = useState<{label:string;step:number;count:number}|null>(null);
  const [transformBusy, setTransformBusy] = useState(false);
  const [transformStatus, setTransformStatus] = useState<string | null>(null);
  const [appliedCount, setAppliedCount] = useState(0);

  // 牙冠形态（解剖模板参数）
  const [shapeDraft, setShapeDraft] = useState<CrownShape>(DEFAULT_SHAPE);
  const [shape, setShape] = useState<CrownShape>(DEFAULT_SHAPE);
  const [shapeBusy, setShapeBusy] = useState(false);
  const [shapeStatus, setShapeStatus] = useState<string | null>(null);

  // 局部雕刻（笔刷形变）
  const [sculptMode, setSculptMode] = useState(false);
  const [brushSettings, setBrushSettings] = useState(initialBrushSettings);
  const [crownMask,setCrownMask] = useState<Float32Array | null>(null);
  const [maskVisible,setMaskVisible] = useState(true);
  const protectedCount = useMemo(() => protectedVertices(crownMask), [crownMask]);
  const brushKind: BrushKind = tool==='deform' ? 'drag' : sculptKind;
  const brushIndex = brushMode[brushKind];
  const settingsKey = profileKey(brushKind);
  const maskMode = maskOperation(brushIndex);
  const pullBrush = brushKind === 'drag';
  const refineMode = brushKind === 'refine';
  const activeArap = pullBrush && localDeform;
  const {radius: sculptRadius, strength: sculptStrength, hardness, falloff} = brushSettings[settingsKey];
  const updateBrush = (change: Partial<typeof brushSettings.add>) =>
    setBrushSettings(all => ({...all, [settingsKey]: {...all[settingsKey], ...change}}));
  const setSculptRadius = (radius: number) => updateBrush({radius});
  const setSculptStrength = (strength: number) => updateBrush({strength});
  const [sculptStatus, setSculptStatus] = useState<string | null>(null);
  const [sculptSteps, setSculptSteps] = useState(0);
  // Only this exact mesh version may consume redo from the same editor.
  const [redoVersion, setRedoVersion] = useState<Float32Array>();
  const [sculptBusy, setSculptBusy] = useState(false);
  const [strokeActive,setStrokeActive]=useState(false);
  const [live,setLive]=useState<LiveOverlay>();

  // -------------------------------------------------------------------------
  // 任务 9：多文件叠加建模 / FDI 牙位划分 / 数据修整 / 冠编辑
  // -------------------------------------------------------------------------
  const [sources, setSources] = useState<SourceInfo[]>([]);
  const [dentition, setDentition] = useState<DentitionInfo | null>(null);

  const [dentBusy, setDentBusy] = useState(false);
  const [dentStatus, setDentStatus] = useState<string | null>(null);
  const [selected, setSelected] = useState<
    (DentitionTooth & { bounds: number[]; vertexCount: number; triangleCount: number }) | null
  >(null);
  /** 选中目标牙的叠加网格（数据修整对象；编辑后实时更新坐标） */
  const [focus, setFocus] = useState<MeshBuffers | null>(null);
  const originalFocus = useRef<Float32Array | null>(null);
  const [focusColors, setFocusColors] = useState<Float32Array | null>(null);
  // 数据修整：模型编辑笔刷
  const [reconKind, setReconKind] = useState<ReconBrushKind>('smooth');
  const [reconRadius, setReconRadius] = useState(1.2);
  const [reconStrength, setReconStrength] = useState(0.6);
  const [reconBrushMode, setReconBrushMode] = useState(false);
  const [reconBusy, setReconBusy] = useState(false);
  const [reconStatus, setReconStatus] = useState<string | null>(null);
  const [reconSteps, setReconSteps] = useState(0);
  const [reconCanUndo, setReconCanUndo] = useState(false);
  // 数据修整：边缘线编辑模式
  const [marginTool, setMarginTool] = useState<MarginTool>('line');
  const [marginSnap, setMarginSnap] = useState(true);
  const [lineSnap, setLineSnap] = useState(false);
  const [marginExtras, setMarginExtras] = useState(false);
  const initialMargin = useRef<Float32Array | null>(null);
  // 数据修整：就位道
  const [axisDraft, setAxisDraft] = useState<[number, number, number]>([0, 0, -1]);
  const [axisInfo, setAxisInfo] = useState<(AxisAnalyzeResult & {depthCount:number}) | null>(null);
  const surveySeq = useRef(0);
  const initialSurvey = useRef<{ margin: MarginDetectResult; survey: AxisAnalyzeResult } | null>(null);
  const [surveyError, setSurveyError] = useState<string | null>(null);
  const [axisBusy, setAxisBusy] = useState(false);
  const [axisStatus, setAxisStatus] = useState<string | null>(null);
  // 数据修整：边缘线下沉
  const [sinkDepth, setSinkDepth] = useState(0.10);
  const [sinkBusy, setSinkBusy] = useState(false);
  const [sinkStatus, setSinkStatus] = useState<string | null>(null);
  // 冠编辑：检测工具
  const [heatThreshold, setHeatThreshold] = useState(0.6);
  const [heat, setHeat] = useState<HeatState | null>(null);
  const [heatBusy, setHeatBusy] = useState(false);
  const [heatStatus, setHeatStatus] = useState<string | null>(null);
  const [sliceAxis, setSliceAxis] = useState<'x' | 'y' | 'z'>('y');
  const [sliceOffset, setSliceOffset] = useState(0);
  const [sliceSegments, setSliceSegments] = useState<Float32Array | null>(null);
  const [sliceBusy, setSliceBusy] = useState(false);
  const [sliceStatus, setSliceStatus] = useState<string | null>(null);
  // 冠编辑：变形 / 螺丝通道
  const [deformKind, setDeformKind] = useState<DeformKind>('bulge');
  const [deformRadius, setDeformRadius] = useState(4.0);
  const [deformAmount, setDeformAmount] = useState(0.2);
  const [channelCenter, setChannelCenter] = useState<[number, number] | null>(null);
  const [channelTilt, setChannelTilt] = useState<Tilt>([0, 0]);
  const [channelRadius, setChannelRadius] = useState(0.75);
  const resetChannel = () => {
    setChannelCenter(null);
    setChannelTilt([0, 0]);
  };
  const [crownOverride, setCrownOverride] = useState<CrownOverride | null>(null);
  const [contactSide,setContactSide]=useState<'mesial'|'distal'>('mesial');
  const [featureIndex,setFeatureIndex]=useState(0);
  const [guidance,setGuidance]=useState(initialGuidance);
  const [dynamicPasses,setDynamicPasses]=useState<1|3>(1);
  useEffect(()=>{setFeatureIndex(0);setGuidance(initialGuidance);setContactSide('mesial')},[tooth,sources]);
  const [crownEditBusy, setCrownEditBusy] = useState(false);
  const [crownEditStatus, setCrownEditStatus] = useState<string | null>(null);

  // 供异步流程读取的最新值
  const marginPointsRef = useRef<Float32Array | null>(null);
  marginPointsRef.current = marginPoints;
  /** 任务 9：供 __aierState 调试读取的选中牙叠加网格 */
  const focusRefForDebug = useRef<MeshBuffers | null>(null);
  focusRefForDebug.current = focus;
  const focusColorsRef = useRef<Float32Array | null>(null);
  focusColorsRef.current = focusColors;
  const toothRef = useRef(tooth);
  toothRef.current = tooth;
  const params = { gridStep, plan };
  const paramsRef = useRef(params);
  paramsRef.current = params;
  const strokeProfile = useRef({mode:brushIndex, ...brushSettings[settingsKey]});
  type StrokeSample = Extract<SculptQueueItem, {kind:'stroke'}>;
  const arapStart = useRef<ArapCommand | null>(null);
  const lastArap = useRef<StrokeSample | null>(null);
  const canRefine = useRef(false);
  const sculptQueueRef = useRef<SculptQueueItem[]>([]);
  const sculptRunningRef = useRef(false);
  const sculptEpochRef = useRef(0);
  /** 当前这一笔是否已有成功的形变（用于按「笔」计撤销步数） */
  const strokeDirtyRef = useRef(false);
  const brushStream = useRef<((patches:Uint32Array[])=>void)|null>(null);
  const streamStroke = useRef(false);
  const beginPending = useRef(false);
  const streamedChanges = useRef(false);
  /** 是否正在等待用户在模型上点选目标牙（全牙列模型） */
  const awaitingPickRef = useRef(false);
  awaitingPickRef.current = awaitingPick;
  /** 最近一次点选目标牙的请求令牌（防止连续点击竞态） */
  const pickTokenRef = useRef(0);
  const importModeRef = useRef(importMode);
  importModeRef.current = importMode;
  /** 任务 8：上传的完整源网格（多壳体牙冠编辑时用于重新选择目标牙冠） */
  const sourceMeshRef = useRef<OpenStlResult | null>(null);
  /** 牙冠模型编辑面板（载入牙冠后自动滚动到该面板，让编辑控件像工具面板一样直接可见） */
  // 任务 9：供异步回调读取的最新笔刷 / 模式参数
  const reconKindRef = useRef<ReconBrushKind>('smooth');
  reconKindRef.current = reconKind;
  const reconRadiusRef = useRef(1.2);
  reconRadiusRef.current = reconRadius;
  const reconStrengthRef = useRef(0.6);
  reconStrengthRef.current = reconStrength;
  const reconBusyRef = useRef(false);

  // 就位方向变化时同步编辑草稿
  useEffect(() => {
    if (axis) setAxisDraft([axis[0], axis[1], axis[2]]);
  }, [axis]);

  useEffect(() => {
    const client = new CoreClient();
    clientRef.current = client;
    (async () => {
      try {
        const [version, ping, stack] = await Promise.all([
          client.call<string>('version'),
          client.call<string>('ping', { ms: 42 }),
          client.call<string>('algorithm_stack'),
        ]);
        if (clientRef.current !== client) return;
        setCoreVersion(version);
        setCorePing(ping);
        setCoreStack(stack);
      } catch (err) {
        // StrictMode can dispose the first worker before its startup RPCs finish.
        if (clientRef.current !== client) return;
        setError(err instanceof Error ? err.message : String(err));
      }
    })();
    return () => {
      client.dispose();
      clientRef.current = null;
    };
  }, []);

  const pointCount = marginPoints ? Math.floor(marginPoints.length / 3) : 0;
  useEffect(() => { setBrushOptions(false); }, [tool, selected, importMode]);
  useEffect(() => { setCheckOptions(false); }, [group, selected, importMode, overview]);
  const handles = useMemo(() => marginHandles(pointCount), [pointCount]);
  const handleCount = handles.length;
  useEffect(() => {
    marginStroke.current?.cancel();
    marginStroke.current = null;
    ink.current = null;
    setRimPreview(null);
    generatedForSelection.current = false;
    initialMargin.current = null;
    setMarginExtras(false);
    setMarginHistory({ past: [], future: [] });
    setSinkStatus(null);
  }, [selected]);
  useEffect(() => {
    if (selected && marginPoints && !initialMargin.current) initialMargin.current = marginPoints;
  }, [selected, marginPoints]);

  // 牙冠当前算法就位原点（模型坐标）——变换手柄枢轴
  const crownPivot = useMemo<[number, number, number] | null>(() => {
    if (!design) return null;
    const o = design.placement.origin;
    return [o[0], o[1], o[2]];
  }, [design]);

  const transformPending = !isIdentityTransform(transform);
  const canApplyTransform = !!design && transformPending && !designBusy && !transformBusy;
  const canRestorePivot = !!design && appliedCount > 0 && !designBusy && !transformBusy;
  const numValue = (v: number, digits: number) => Number(v.toFixed(digits));
  const shapeDirty = !sameShape(shapeDraft, shape);
  const [contactDraft,setContactDraft] = useState({proximal:plan.proximal,occlusal:plan.occlusal});
  const [fitView,setFitView]=useState<FitView|null>(null);
  const [fitExpanded,setFitExpanded]=useState(false);
  const [shadowView,setShadowView]=useState(false);
  const [motionView,setMotionView]=useState<Excursion>();
  const [showFlank,setShowFlank]=useState(false);
  const [rimChoice,setRimChoice]=useState<{positions:Float32Array;revision:number;maxTiltDeg:number;proposal?:RimSuggestion;status?:string}>();
  const [rimHistory,setRimHistory]=useState<{previous:DesignGenResult;positions:Float32Array;
    plan:Plan;rim:number|null;jaw?:number;die?:number}>();
  useEffect(()=>{
    if(rimHistory&&(design?.crown.positions!==rimHistory.positions||plan!==rimHistory.plan||sculptSteps||crownOverride))
      setRimHistory(undefined);
  },[rimHistory,design,plan,sculptSteps,crownOverride]);
  useEffect(()=>{setShadowView(false);setMotionView(undefined)},[tool]);
  useEffect(()=>{setShowFlank(false)},[focus,detection]);
  useEffect(()=>{setDynamicPasses(1);setRimChoice(undefined)},[tooth,focus]);
  const [comparison,setComparison]=useState<{positions:Float32Array;move:Movement|null;transferred?:boolean}>();
  const contactDirty = +contactDraft.proximal !== +plan.proximal || +contactDraft.occlusal !== +plan.occlusal;
  const pendingEdit = transformPending ? '位置调整' : !!design && shapeDirty ? '牙冠形态' : (!!design || pairedCrown) && contactDirty ? '间距' : '';
  const discardDraft = () => {
    setShapeDraft(shape);
    setContactDraft({proximal:plan.proximal,occlusal:plan.occlusal});
    setTransform(IDENTITY_TRANSFORM);
    setTransformStatus(null);
    setShapeStatus(null);
  };

  const shapeIsDefault = sameShape(shape, DEFAULT_SHAPE);
  const sculptEnabled =
    !!design && showCrown && sculptMode && !savingCrown && !designBusy && !transformBusy && !shapeBusy && !crownEditBusy;
  // 任务 9：牙冠最终显示网格（冠编辑后为覆盖网格）与包围盒
  const crownBuffers: MeshBuffers | null =
    importMode === 'crown'
      ? editCrown
        ? editCrown
        : null
      : design
        ? (crownOverride ?? design.crown)
        : null;
  const editSculptEnabled =
    importMode === 'crown' && !!editCrown && sculptMode && !savingCrown && !editBusy && !transformBusy && !crownEditBusy;

  // Mask identity follows the worker's active crown. Never re-fetch it on
  // position-only edits, which reuse the same index array.
  const crownTopology = crownBuffers?.indices;
  const currentComparison=comparison?.positions===crownBuffers?.positions?comparison:undefined;
  useEffect(()=>{
    if(comparison && comparison.positions!==crownBuffers?.positions){
      setComparison(undefined);
      setFitView(null);
    }
  },[comparison,crownBuffers?.positions]);
  useEffect(() => {
    let active = true;
    setCrownMask(null);
    setMaskVisible(true);
    if (crownTopology) {
      void clientRef.current?.call<Float32Array>('crown_mask', {op:'get'}).then(weights => {
        if (active) {
          setCrownMask(weights);
          const start=editStart.current;
          if (start && start.crown?.indices===crownTopology && !start.mask) start.mask=weights;
        }
      }).catch(err => {
        if (active) setSculptStatus('无法读取区域保护，' + (err instanceof Error ? err.message : String(err)));
      });
    }
    return () => {active = false};
  }, [crownTopology]);

  // Build connectivity in the worker while the user is choosing a brush.
  // Changes of topology invalidate it. Dabs only replace XYZ and normals.
  const activeBrushIndex = (editSculptEnabled || sculptEnabled) ? crownBuffers?.indices : undefined;
  useEffect(() => {
    if (activeBrushIndex) void clientRef.current?.call('warm_sculpt_index').catch(() => {
      // The first dab will retry initialization and expose any failure.
    });
  }, [activeBrushIndex]);

  // 导入牙冠编辑模式下的变换枢轴（打开 / 重置时按原始包围盒中心固定）
  const activeCrownPivot = importMode === 'crown' ? editPivot : crownPivot;

  // 多壳体模型（全牙列）：需要先在模型上点选要设计的那颗牙
  const archSize = (b: number[]) => Math.max(b[3] - b[0], b[4] - b[1], b[5] - b[2]) > 22;
  const multiTooth = !!mesh && (mesh.componentCount > 1 || archSize(mesh.bounds));

  // 步骤条当前步骤
  const activeStep =
    importMode === 'crown'
      ? !mesh
        ? 0
        : editCrown
          ? 4
          : 1
      : !mesh
        ? 0
        : multiTooth && !toothRegion
          ? 0
          : design
            ? 4
            : designBusy || marginBusy || pickBusy || (!marginPoints && !marginStatus)
              ? 2
              : marginPoints
                ? 3
                : 2;

  // 周长（实时，随控制点拖动更新）
  const currentLength = useMemo(() => {
    if (!marginPoints || pointCount < 3) return 0;
    let sum = 0;
    for (let i = 0; i < pointCount; i++) {
      const j = (i + 1) % pointCount;
      const dx = marginPoints[j * 3] - marginPoints[i * 3];
      const dy = marginPoints[j * 3 + 1] - marginPoints[i * 3 + 1];
      const dz = marginPoints[j * 3 + 2] - marginPoints[i * 3 + 2];
      sum += Math.hypot(dx, dy, dz);
    }
    return sum;
  }, [marginPoints, pointCount]);

  // 供自动化验收读取的状态（只读）+ 真实 BVH 表面距离查询
  const debugStateRef = useRef<{
    tooth: number;
    designTooth: number | null;
    seed: [number, number, number] | null;
    axis: number[] | null;
    marginPoints: Float32Array | null;
    currentLength: number;
    design: DesignGenResult | null;
    designBusy: boolean;
    transform: CrownTransform;
    transformMode: TransformMode;
    transformBusy: boolean;
    transformStatus: string | null;
    appliedCount: number;
    shape: CrownShape;
    shapeDraft: CrownShape;
    shapeBusy: boolean;
    shapeStatus: string | null;
    sculptMode: boolean;
    sculptSteps: number;
    sculptBusy: boolean;
    sculptStatus: string | null;
    activeStep: number;
    marginEditMode: boolean;
    componentCount: number;
    meshStats: { vertexCount: number; triangleCount: number } | null;
    multiTooth: boolean;
    awaitingPick: boolean;
    pickBusy: boolean;
    toothRegion: (ToothRegionResult & { pick: [number, number, number] }) | null;
    importMode: ImportMode;
    fileFormat: string | null;
    editCrown: EditCrown | null;
    editPivot: [number, number, number] | null;
    editBusy: boolean;
    editStatus: string | null;
    editCanUndo: boolean;
    editMultiSource: boolean;
    brushKind: BrushKind;
    exportStatus: string | null;
    exportBusy: boolean;
    sources: SourceInfo[];
    dentition: DentitionInfo | null;
    dentBusy: boolean;
    dentStatus: string | null;
    selected: (DentitionTooth & { bounds: number[]; vertexCount: number; triangleCount: number }) | null;
    reconKind: ReconBrushKind;
    reconRadius: number;
    reconStrength: number;
    reconBrushMode: boolean;
    reconBusy: boolean;
    reconStatus: string | null;
    reconSteps: number;
    reconCanUndo: boolean;
    marginTool: MarginTool;
    axisInfo: {
      ratio: number;
      undercutArea: number;
      totalArea: number;
      vertexCount: number;
      axis: number[];
      depthCount: number;
    } | null;
    axisBusy: boolean;
    axisStatus: string | null;
    sinkDepth: number;
    sinkBusy: boolean;
    sinkStatus: string | null;
    heatThreshold: number;
    heat: HeatState | null;
    heatBusy: boolean;
    heatStatus: string | null;
    sliceAxis: 'x' | 'y' | 'z';
    sliceOffset: number;
    sliceSegments: Float32Array | null;
    sliceBusy: boolean;
    sliceStatus: string | null;
    deformKind: DeformKind;
    deformRadius: number;
    deformAmount: number;
    channelRadius: number;
    crownOverride: CrownOverride | null;
    crownEditBusy: boolean;
    crownEditStatus: string | null;
  }>({
    tooth: 16,
    designTooth: null,
    seed: null,
    axis: null,
    marginPoints: null,
    currentLength: 0,
    design: null,
    designBusy: false,
    transform: IDENTITY_TRANSFORM,
    transformMode: 'translate',
    transformBusy: false,
    transformStatus: null,
    appliedCount: 0,
    shape: DEFAULT_SHAPE,
    shapeDraft: DEFAULT_SHAPE,
    shapeBusy: false,
    shapeStatus: null,
    sculptMode: false,
    sculptSteps: 0,
    sculptBusy: false,
    sculptStatus: null,
    activeStep: 0,
    marginEditMode: false,
    componentCount: 0,
    meshStats: null,
    multiTooth: false,
    awaitingPick: false,
    pickBusy: false,
    toothRegion: null,
    importMode: 'prep',
    fileFormat: null,
    editCrown: null,
    editPivot: null,
    editBusy: false,
    editStatus: null,
    editCanUndo: false,
    editMultiSource: false,
    brushKind: 'drag',
    exportStatus: null,
    exportBusy: false,
    sources: [],
    dentition: null,
    dentBusy: false,
    dentStatus: null,
    selected: null,
    reconKind: 'smooth',
    reconRadius: 1.2,
    reconStrength: 0.6,
    reconBrushMode: false,
    reconBusy: false,
    reconStatus: null,
    reconSteps: 0,
    reconCanUndo: false,
    marginTool: 'line',
    axisInfo: null,
    axisBusy: false,
    axisStatus: null,
    sinkDepth: 0.3,
    sinkBusy: false,
    sinkStatus: null,
    heatThreshold: 0.6,
    heat: null,
    heatBusy: false,
    heatStatus: null,
    sliceAxis: 'y',
    sliceOffset: 0,
    sliceSegments: null,
    sliceBusy: false,
    sliceStatus: null,
    deformKind: 'bulge',
    deformRadius: 4.0,
    deformAmount: 0.2,
    channelRadius: 0.75,
    crownOverride: null,
    crownEditBusy: false,
    crownEditStatus: null,
  });
  debugStateRef.current = {
    tooth,
    designTooth,
    seed,
    axis,
    marginPoints,
    currentLength,
    design,
    designBusy,
    transform,
    transformMode,
    transformBusy,
    transformStatus,
    appliedCount,
    shape,
    shapeDraft,
    shapeBusy,
    shapeStatus,
    sculptMode,
    sculptSteps,
    sculptBusy,
    sculptStatus,
    activeStep,
    marginEditMode,
    componentCount: mesh?.componentCount ?? 0,
    meshStats: mesh ? { vertexCount: mesh.vertexCount, triangleCount: mesh.triangleCount } : null,
    multiTooth,
    awaitingPick,
    pickBusy,
    toothRegion,
    importMode,
    fileFormat: fileInfo?.format ?? null,
    editCrown,
    editPivot,
    editBusy,
    editStatus,
    editCanUndo,
    editMultiSource,
    brushKind,
    exportStatus,
    exportBusy,
    sources,
    dentition,
    dentBusy,
    dentStatus,
    selected,
    reconKind,
    reconRadius,
    reconStrength,
    reconBrushMode,
    reconBusy,
    reconStatus,
    reconSteps,
    reconCanUndo,
    marginTool,
    axisInfo: axisInfo && {
      ratio: axisInfo.ratio, undercutArea: axisInfo.undercutArea, totalArea: axisInfo.totalArea,
      vertexCount: axisInfo.vertexCount, axis: axisInfo.axis, depthCount: axisInfo.depthCount,
    },
    axisBusy,
    axisStatus,
    sinkDepth,
    sinkBusy,
    sinkStatus,
    heatThreshold,
    heat,
    heatBusy,
    heatStatus,
    sliceAxis,
    sliceOffset,
    sliceSegments,
    sliceBusy,
    sliceStatus,
    deformKind,
    deformRadius,
    deformAmount,
    channelRadius,
    crownOverride,
    crownEditBusy,
    crownEditStatus,
  };

  useEffect(() => {
    (window as unknown as Record<string, unknown>).__aierState = () => {
      const s = debugStateRef.current;
      return {
        tooth: s.tooth,
        designTooth: s.designTooth,
        activeStep: s.activeStep,
        marginEditMode: s.marginEditMode,
        componentCount: s.componentCount,
        meshStats: s.meshStats,
        multiTooth: s.multiTooth,
        awaitingPick: s.awaitingPick,
        pickBusy: s.pickBusy,
        toothRegion: s.toothRegion,
        importMode: s.importMode,
        fileFormat: s.fileFormat,
        editCrown: s.editCrown
          ? {
              triangleCount: s.editCrown.triangleCount,
              vertexCount: s.editCrown.vertexCount,
              closed: s.editCrown.closed,
              bounds: s.editCrown.bounds,
              checksum: checksumOf(s.editCrown.positions),
            }
          : null,
        editPivot: s.editPivot,
        editBusy: s.editBusy,
        editStatus: s.editStatus,
        editCanUndo: s.editCanUndo,
        editMultiSource: s.editMultiSource,
        brushKind: s.brushKind,
        exportStatus: s.exportStatus,
        exportBusy: s.exportBusy,
        seed: s.seed,
        axis: s.axis,
        pointCount: s.marginPoints ? Math.floor(s.marginPoints.length / 3) : 0,
        lengthMm: s.currentLength,
        marginPoints: s.marginPoints ? Array.from(s.marginPoints) : [],
        designBusy: s.designBusy,
        transform: s.transform,
        transformMode: s.transformMode,
        transformBusy: s.transformBusy,
        transformStatus: s.transformStatus,
        appliedCount: s.appliedCount,
        shape: s.shape,
        shapeDraft: s.shapeDraft,
        shapeBusy: s.shapeBusy,
        shapeStatus: s.shapeStatus,
        sculptMode: s.sculptMode,
        sculptSteps: s.sculptSteps,
        sculptBusy: s.sculptBusy,
        sculptStatus: s.sculptStatus,
        design: s.design
          ? {
              innerTriangleCount: s.design.innerTriangleCount,
              innerVertexCount: s.design.innerVertexCount,
              crownTriangleCount: s.design.crownTriangleCount,
              crownVertexCount: s.design.crownVertexCount,
              minThicknessMm: s.design.minThicknessMm,
              thickenedAreaMm2: s.design.thickenedAreaMm2,
              maxThickeningMm: s.design.maxThickeningMm,
              crownClosed: s.design.crownClosed,
              elapsedMs: s.design.elapsedMs,
              axis: s.design.axis,
              placement: s.design.placement,
              innerBounds: boundsOf(s.design.inner.positions),
              crownBounds: boundsOf(s.design.crown.positions),
            }
          : null,
        // 任务 9：叠加建模 / FDI / 数据修整 / 冠编辑调试状态
        sources: s.sources,
        dentition: s.dentition
          ? {
              components: s.dentition.components,
              teeth: s.dentition.teeth.map((t) => ({
                fdi: t.fdi,
                component: t.component,
                isPrep: t.isPrep,
                prepScore: t.prepScore,
                triangles: t.triangles,
              })),
              arches: s.dentition.arches,
            }
          : null,
        dentBusy: s.dentBusy,
        dentStatus: s.dentStatus,
        selected: s.selected
          ? {
              fdi: s.selected.fdi,
              component: s.selected.component,
              isPrep: s.selected.isPrep,
              prepScore: s.selected.prepScore,
              triangleCount: s.selected.triangleCount,
              vertexCount: s.selected.vertexCount,
              bounds: s.selected.bounds,
            }
          : null,
        focus:
          s.selected && focusRefForDebug.current
            ? {
                checksum: checksumOf(focusRefForDebug.current.positions),
                vertexCount: focusRefForDebug.current.positions.length / 3,
                hasColors: !!focusColorsRef.current,
              }
            : null,
        reconKind: s.reconKind,
        reconRadius: s.reconRadius,
        reconStrength: s.reconStrength,
        reconBrushMode: s.reconBrushMode,
        reconBusy: s.reconBusy,
        reconStatus: s.reconStatus,
        reconSteps: s.reconSteps,
        reconCanUndo: s.reconCanUndo,
        marginTool: s.marginTool,
        axisInfo: s.axisInfo,
        axisBusy: s.axisBusy,
        axisStatus: s.axisStatus,
        sinkDepth: s.sinkDepth,
        sinkBusy: s.sinkBusy,
        sinkStatus: s.sinkStatus,
        heatThreshold: s.heatThreshold,
        heat: s.heat
          ? {
              mode: s.heat.mode,
              threshold: s.heat.threshold,
              vertexCount: s.heat.vertexCount,
              count: s.heat.count,
              belowRatio: s.heat.belowRatio,
              mean: s.heat.mean,
              min: s.heat.min,
              max: s.heat.max,
              colorCount: s.heat.colors.length,
            }
          : null,
        heatBusy: s.heatBusy,
        heatStatus: s.heatStatus,
        sliceAxis: s.sliceAxis,
        sliceOffset: s.sliceOffset,
        slice: s.sliceSegments
          ? { floats: s.sliceSegments.length, segments: Math.floor(s.sliceSegments.length / 6) }
          : null,
        sliceBusy: s.sliceBusy,
        sliceStatus: s.sliceStatus,
        deformKind: s.deformKind,
        deformRadius: s.deformRadius,
        deformAmount: s.deformAmount,
        channelRadius: s.channelRadius,
        crownOverride: s.crownOverride
          ? {
              triangleCount: s.crownOverride.triangleCount,
              vertexCount: s.crownOverride.vertexCount,
              bounds: s.crownOverride.bounds,
              closed: s.crownOverride.closed,
              canUndo: s.crownOverride.canUndo,
              undoSteps: s.crownOverride.undoSteps,
              checksum: checksumOf(s.crownOverride.positions),
            }
          : null,
        crownEditBusy: s.crownEditBusy,
        crownEditStatus: s.crownEditStatus,
        surfaceDistance: (p: number[]) =>
          clientRef.current?.call<number>('surface_distance', { point: p }),
      };
    };
    return () => {
      delete (window as unknown as Record<string, unknown>).__aierState;
    };
  }, []);

  const resetTransformState = () => {
    setTransform(IDENTITY_TRANSFORM);
    setTransformStatus(null);
    setAppliedCount(0);
  };

  /** 丢弃在途雕刻与撤销历史（设计被重新生成 / 变换 / 形态调整 / 边缘线编辑时调用）。 */
  const invalidateSculpt = () => {
    setFitExpanded(false);
    setRedoVersion(undefined);
    sculptEpochRef.current++;
    streamStroke.current=false;
    streamedChanges.current=false;
    setSculptBusy(false);
    setStrokeActive(false);
    setLive(undefined);
    sculptQueueRef.current = [];
    strokeDirtyRef.current = false;
    setSculptSteps(0);
    setSculptStatus(null);
    setEditCanUndo(false);
  };

  /** 任务 9：清空叠加建模 / 牙位选择 / 数据修整 / 冠编辑相关状态。 */
  const resetTask9State = () => {
    setRegistered(undefined);
    setLining(undefined);
    setLayerOptions(false);
    setReviewOpen(false);
    draftId.current = null;
    setSources([]);
    setCaseFiles([]);
    setCaseImages([]);
    setTextureWarning('');
    setColorLabel('');
    setAdjustArch(undefined);
    setPatchFaces(undefined);
    setDentition(null);
    setDentBusy(false);
    setDentStatus(null);
    setSelected(null);
    setFocus(null);
    setFocusColors(null);
    setReconKind('smooth');
    setReconRadius(1.2);
    setReconStrength(0.6);
    setReconBrushMode(false);
    setReconBusy(false);
    setReconStatus(null);
    setReconSteps(0);
    setReconCanUndo(false);
    setMarginTool('line');
    setAxisDraft([0, 0, -1]);
    setAxisInfo(null);
    setAxisBusy(false);
    setAxisStatus(null);
    setSinkDepth(0.10);
    setSinkExpansion(0.10);
    setSinkApplied(null);
    setSinkLayers([true,true,true]);
    setSinkLocal(false);
    setSinkCenter(50);
    setChannelHeight(10);
    setDetection(null);
    setDrawing(false);
    setOverview(false);
    setDetailsOpen(false);
    setSavedVersion(null);
    setSinkBusy(false);
    setSinkStatus(null);
    setHeatThreshold(0.6);
    setHeat(null);
    setHeatBusy(false);
    setHeatStatus(null);
    setSliceAxis('y');
    setSliceOffset(0);
    setSliceSegments(null);
    setSliceBusy(false);
    setSliceStatus(null);
    setDeformKind('bulge');
    setDeformRadius(4.0);
    setDeformAmount(0.2);
    setChannelRadius(0.75);
    resetChannel();
    setCrownOverride(null);
    setCrownEditBusy(false);
    setCrownEditStatus(null);
  };

  /** 切换导入用途（预备体扫描 / 牙冠模型直接编辑）：清空当前会话，回到未上传状态。 */
  const switchImportMode = (next: ImportMode) => {
    if (next === importModeRef.current) return;
    if (busy || designBusy || marginBusy || pickBusy || editBusy || shapeBusy || transformBusy) return;
    pickTokenRef.current++;
    detectTokenRef.current++;
    designTokenRef.current++;
    marginVersionRef.current++;
    sculptEpochRef.current++;
    streamStroke.current=false;
    streamedChanges.current=false;
    setRedoVersion(undefined);
    sculptQueueRef.current = [];
    strokeDirtyRef.current = false;
    setImportMode(next);
    importModeRef.current = next;
    setBusy(false);
    setDesignBusy(false);
    setMarginBusy(false);
    setPickBusy(false);
    setSculptBusy(false);
    setEditBusy(false);
    setExportBusy(false);
    setMarginEditMode(false);
    setSculptMode(false);
    setShowCrown(true);
    setShowInner(false);
    setCrownXray(false);
    setToothRegion(null);
    setAwaitingPick(false);
    awaitingPickRef.current = false;
    setMesh(null);
    sourceMeshRef.current = null;
    setFileInfo(null);
    setError(null);
    setMarginPoints(null);
    setMarginMeta(null);
    setMarginStatus(null);
    setSeed(null);
    setAxis(null);
    setDesign(null);
    setDesignTooth(null);
    setDesignStatus(null);
    setShape(DEFAULT_SHAPE);
    setShapeDraft(DEFAULT_SHAPE);
    setShapeStatus(null);
    resetTransformState();
    setTransformBusy(false);
    setSculptSteps(0);
    setSculptStatus(null);
    setEditCrown(null);
    setEditPivot(null);
    setEditStatus(null);
    setEditCanUndo(false);
    setEditMultiSource(false);
    setBrushKind('add');
    setExportStatus(null);
    resetTask9State();
  };

  const handleTransformChange = (t: CrownTransform) => {
    setTransform(t);
    setTransformStatus(null);
  };

  const patchTransform = (key: keyof CrownTransform, raw: string) => {
    let value = raw === '' ? 0 : Number(raw);
    if (!Number.isFinite(value)) return;
    if (key === 'scale') value = Math.min(2.0, Math.max(0.5, value));
    setTransformStatus(null);
    setTransform((prev) => ({ ...prev, [key]: value }));
  };

  // -------------------------------------------------------------------------
  // 生成（步骤 3）：内表面 + 牙冠，自动生成 / 换牙位 / 手动重新生成共用
  // -------------------------------------------------------------------------
  const runDesign = async (revised?:Plan, inspectAfter=false, confirmed=false) => {
    const client = clientRef.current;
    const pts = marginPointsRef.current;
    const code = toothRef.current;
    if (locked || !client || !pts || !selected || selected.fdi !== code || !code) return;
    const refit=!!revised && !!design && designTooth===code && !direct;
    const preserveEdits=refit && !!(sculptSteps || crownOverride || appliedCount || protectedCount);
    if(refit && (transformPending || shapeDirty)){
      setDesignStatus('请先应用或取消位置、形态预览，再调整参数。');
      return;
    }
    if (
      !confirmed && !refit && design &&
      (sculptSteps || crownOverride || appliedCount || protectedCount) &&
      !window.confirm('重新生成会替换当前牙冠编辑，保护区也可能改变。请先保存需要保留的单冠草稿。继续吗？')
    )
      return;
    const token = ++designTokenRef.current;
    const marginVersion = marginVersionRef.current;
    setExportStatus(null);
    setBuildingModels(undefined);
    setDesignBusy(true);
    setDesignStatus(null);
    setShapeStatus(null);
    setTransformStatus(null);
    try {
      if (!axis) throw Error('请先设置就位方向');
      const current = () => token === designTokenRef.current && marginVersion === marginVersionRef.current &&
        clientRef.current === client && marginPointsRef.current === pts && toothRef.current === code;
      const automatic = !fixedInsertion.current && !design && !generatedForSelection.current;
      const checked = await prepareInsertion(client, axis, pts, automatic, current);
      if (!checked || !current()) return;
      const {report} = checked;
      if (!clearPath(report)) {
        showSurvey(report);
        setGroup(0);
        setOverview(false);
        setTool('axis');
        setToolsOpen(true);
        setMarginEditMode(false);
        setDetection(null);
        setAlpha(a => ({...a, focus:100}));
        const reason = !report.overhang || !report.regionFaces ? '未识别完整的预备体区域。'
          : automatic ? '自动搜索后仍有悬突，请调整边缘线或就位道。'
          : '所选方向有悬突，已保留该方向。请优化就位道或调整边缘线。';
        setAxisStatus(null);
        setDesignStatus('牙冠生成已暂停。' + reason);
        return;
      }
      if (checked.applied) {
        const applied = checked.applied;
        setAxis(applied);
        setWorkingSide(applied[2] < 0 ? -1 : 1);
        setMarginMeta(prev => prev ? {...prev,axis:applied} : prev);
        showSurvey(report, false);
        setAxisStatus(`已自动调整就位道 ${checked.tilt.toFixed(1)}°，悬突 ${checked.previousDepth.toFixed(4)} → ${report.overhang!.depth.toFixed(4)} mm。边缘线已保留。`);
      }
      const params = revised ? {...paramsRef.current,plan:revised} : paramsRef.current;
      // The print jobs only need the scan and surveyed curve. Start them
      // alongside the first crown solve, never replacing an existing design.
      if (multiTooth && !design && !inspectAfter) setBuildingModels(params.plan);
      const res = await client.call<DesignGenResult>('design_crown', {
        marginPoints: Array.from(pts),
        tooth: code,
        plan: params.plan,
        gridStep: params.gridStep,
        preserveEdits,
      });
      if (token !== designTokenRef.current) return;
      if (marginVersion !== marginVersionRef.current) return;
      invalidateSculpt();
      const move=refit && crownBuffers ? outerMovement(crownBuffers,
        crownOverride?.outerOffset ?? design.innerVertexCount,res.crown,res.innerVertexCount) : undefined;
      setComparison(move===undefined?undefined:{positions:res.crown.positions,move,transferred:res.transferredSculpt});
      setFitExpanded(refit && fitExpanded);
      setFitView(null);
      setDesign(res);
      setMarginEditMode(false);
      setReconBrushMode(false);
      setAlpha((prev) => ({ ...prev, crown: 100 }));
      setCrownXray(false);
      if (revised) setPlan(revised);
      setOcclusionThreshold(Math.max(0.01, +params.plan.occlusal));
      setHeatThreshold(+params.plan.minimum);
      setGroup(1);
      const combined = multiTooth && !inspectAfter && (!refit || overview);
      setTool(inspectAfter || combined ? null : 'sculpt');
      setOverview(combined);
      const motionDemo=inspectAfter && demoName==='motion';
      setDetection(inspectAfter && !motionDemo ? 'occlusion' : null);
      if (motionDemo) {
        beforeInspect.current=alpha;
        setInspectBoth(true);
      }
      setNearOnly(false);
      setDrawing(false);
      setError(null);
      if (!refit) setBrushKind('add');
      setSculptMode(!inspectAfter && !combined);
      setFocusColors(null);
      setLayerOpen(window.innerWidth > 760);
      setToolsOpen(window.innerWidth > 760);
      setWorkingSide(res.axis[2] < 0 ? -1 : 1);
      if (combined) {
        setAlpha({ crown: 100 });
        setShowCrown(true);
        setShowInner(false);
        setView({ id: 11 });
      } else if(refit) setShowCrown(true);
      else enterCrownView();
      generatedForSelection.current = true;
      setDesignTooth(code);
      setTransform(IDENTITY_TRANSFORM);
      setTransformStatus(null);
      if(!preserveEdits)setAppliedCount(0);
      setSculptSteps(res.transferredSculpt?1:0);
      // A transferred edit now belongs to the new tracer's undo stack.
      setCrownOverride(null);
      setCrownEditStatus(null);
      setHeat(null);
      setHeatStatus(null);
      setSliceSegments(null);
      setSliceStatus(null);
      if (res.marginPoints && res.marginPoints.length >= 9) {
        if (pts.length !== res.marginPoints.length || pts.some((v, i) => v !== res.marginPoints![i])) {
          setMarginHistory(h => rememberMargin(h, pts));
          setMarginPoints(res.marginPoints);
        }
        setMarginMeta((prev) => (prev ? { ...prev, axis: res.axis } : prev));
      }
    } catch (err) {
      if (token !== designTokenRef.current) return;
      setDesignStatus((refit?'参数未应用，已保留原冠。':'')+(err instanceof Error ? err.message : String(err)));
    } finally {
      if (token === designTokenRef.current) {
        setBuildingModels(undefined);
        setDesignBusy(false);
      }
    }
  };

  // The committed curve owns the derived crown. Hovering, dragging and failed
  // worker operations leave the last usable crown and its edit stack untouched.
  const confirmMarginChange = () =>
    !design || !(sculptSteps || crownOverride || appliedCount || protectedCount) ||
    window.confirm('修改预备体、边缘线或就位道后需要重新生成牙冠，当前冠编辑和保护区可能丢失。继续吗？');

  const changeMargin = (next: Float32Array, previous: Float32Array | null) => {
    if (previous) setMarginHistory(h => rememberMargin(h, previous));
    marginVersionRef.current++;
    designTokenRef.current++;
    marginPointsRef.current = next;
    setMarginPoints(next);
    setMarginStatus(null);
    setSinkStatus(null);
    setDesign(null);
    setDesignTooth(null);
    setDesignStatus(null);
    setCrownEditStatus(null);
    setHeatStatus(null);
    setSliceStatus(null);
    invalidateSculpt();
    setSculptMode(false);
    resetTransformState();
  };

  const useRecordedMargin = async () => {
    const client=clientRef.current;
    if (!client || locked || !caseRef || caseRef.tooth!==tooth || !focus || !marginPoints || !confirmMarginChange()) return;
    setMarginBusy(true);
    try {
      // A similarly named case or a manually reselected patch may not be registered.
      for (let i=0;i<caseRef.margin.length;i+=Math.max(1,Math.floor(caseRef.margin.length/48))*3) {
        const d=await client.call<number>('surface_distance',{point:caseRef.margin.slice(i,i+3)});
        if (!Number.isFinite(d) || d>0.35) throw Error('病例边缘线与当前预备体不匹配，已保留原线');
      }
      const m=await client.call<MarginDetectResult>('follow_margin',{points:caseRef.margin});
      changeMargin(m.points,marginPoints);
      setMarginMeta({pointCount:m.pointCount,lengthMm:m.lengthMm,axis:m.axis});
      setMarginStatus('已载入病例原线，请检查倒凹。可撤销边缘线修改。');
    } catch (e) {setMarginStatus(e instanceof Error ? e.message : String(e));}
    finally {setMarginBusy(false);}
  };
  const runDetect = async (seedPoint: number[], axisVec: number[]) => {
    const client = clientRef.current;
    if (!client || !confirmMarginChange()) return;
    const token = ++detectTokenRef.current;
    setMarginBusy(true);
    setMarginStatus(null);
    try {
      const res = await client.call<MarginDetectResult>('detect_margin', {
        seed: seedPoint,
        axis: axisVec,
      });
      if (token !== detectTokenRef.current) return;
      changeMargin(res.points, marginPointsRef.current);
      setMarginMeta({ pointCount: res.pointCount, lengthMm: res.lengthMm, axis: res.axis });
      setAxis(res.axis);
    } catch (err) {
      if (token !== detectTokenRef.current) return;
      setMarginStatus(err instanceof Error ? err.message : String(err));
    } finally {
      if (token === detectTokenRef.current) setMarginBusy(false);
    }
  };

  // -------------------------------------------------------------------------
  // 任务 8：导入牙冠模型（STL / PLY / OBJ）的直接编辑
  // -------------------------------------------------------------------------
  /** 把编辑结果写入牙冠状态（拓扑不变，仅坐标 / 法线 / 包围盒与撤销步骤变化）。 */
  const applyEditResult = (res: EditResult) => {
    setHeat(null);
    setSliceSegments(null);
    setEditCrown((prev) =>
      prev
        ? {
            ...prev,
            indices: res.indices ?? prev.indices,
            referenceKey:res.referenceChanged ? {} : prev.referenceKey,
            outerOffset:res.outerOffset ?? prev.outerOffset,
            triangleCount: res.triangleCount,
            vertexCount: res.vertexCount,
            closed: res.closed,
            positions: res.positions,
            normals: res.normals,
            bounds: res.bounds,
          }
        : prev,
    );
    setSculptSteps(res.undoSteps);
    setEditCanUndo(res.canUndo);
  };

  /** 打开牙冠编辑器后的初始化：显示牙冠、以选中牙冠取景、确定变换枢轴。 */
  const applyEditOpen = (res: EditOpenResult, keepArch=false) => {
    const b = res.bounds;
    setEditCrown({
      referenceKey:{},
      outerOffset:res.outerOffset,
      positions: res.positions,
      indices: res.indices,
      normals: res.normals,
      bounds: b,
      vertexCount: res.vertexCount,
      triangleCount: res.triangleCount,
      closed: res.closed,
    });
    setEditPivot([(b[0] + b[3]) / 2, (b[1] + b[4]) / 2, (b[2] + b[5]) / 2]);
    setEditCanUndo(res.canUndo);
    setSculptSteps(res.undoSteps);
    setEditStatus(null);
    setSculptStatus(null);
    setExportStatus(null);
    setView({ id: 9 });
    resetTransformState();
    if (keepArch) return;
    // 主网格替换为选中的单颗牙冠（用于相机取景）；视口隐藏主网格，只显示可编辑的牙冠对象
    setMesh({
      vertexCount: res.vertexCount,
      triangleCount: res.triangleCount,
      componentCount: 1,
      bounds: b,
      positions: res.positions,
      indices: res.indices,
      normals: res.normals,
    });
  };

  /** 为当前激活的网格（整文件单壳体 / 点选出的牙冠分片）打开牙冠编辑器。 */
  const loadCrownEditor = async (): Promise<boolean> => {
    const client = clientRef.current;
    if (!client) return false;
    setEditBusy(true);
    setEditStatus(null);
    try {
      const res = await client.call<EditOpenResult>('crown_editor_open');
      applyEditOpen(res);
      return true;
    } catch (err) {
      setEditStatus(err instanceof Error ? err.message : String(err));
      return false;
    } finally {
      setEditBusy(false);
    }
  };

  /** 多壳体模型（如全牙列）：点击模型上的某颗牙冠，只提取该壳体进入直接编辑。 */
  const selectCrownShell = async (point: [number, number, number]) => {
    const client = clientRef.current;
    if (!client) return;
    const token = ++pickTokenRef.current;
    setPickBusy(true);
    setEditBusy(true);
    setEditStatus(null);
    setAwaitingPick(false);
    awaitingPickRef.current = false;
    try {
      await client.call<ToothRegionResult>('select_shell', { point });
      if (token !== pickTokenRef.current) return;
      const res = await client.call<EditOpenResult>('crown_editor_open');
      if (token !== pickTokenRef.current) return;
      applyEditOpen(res);
    } catch (err) {
      if (token !== pickTokenRef.current) return;
      setEditStatus(
        `${err instanceof Error ? err.message : String(err)}（请在模型上点击要编辑的那颗牙冠）`,
      );
      setAwaitingPick(true);
      awaitingPickRef.current = true;
      if (sourceMeshRef.current) setMesh(sourceMeshRef.current);
    } finally {
      if (token === pickTokenRef.current) {
        setPickBusy(false);
        setEditBusy(false);
      }
    }
  };

  /** 多壳体模型：重新在完整模型上选择要编辑的牙冠。 */
  const repickCrownShell = () => {
    if (!editMultiSource) return;
    pickTokenRef.current++;
    setAwaitingPick(true);
    awaitingPickRef.current = true;
    setEditCrown(null);
    setEditPivot(null);
    setEditStatus(null);
    setEditCanUndo(false);
    setSculptSteps(0);
    setSculptMode(false);
    setSculptStatus(null);
    setToothRegion(null);
    resetTransformState();
    if (sourceMeshRef.current) setMesh(sourceMeshRef.current);
  };

  // -------------------------------------------------------------------------
  // 任务 9：多文件叠加建模 → FDI 牙位划分 → 选牙 → 数据修整 / 冠编辑
  // -------------------------------------------------------------------------
  // FDI is the case key. Scan analysis may propose its location, never change the key.
  const locateTarget = async (scan: OpenStlResult, parts: SourceInfo[], sample: boolean, reference?:CaseReference) => {
    const client = clientRef.current;
    if (!client) return;
    const code = toothRef.current;
    const request = pickTokenRef.current;
    setExactPick(false);
    setWorkingSide(isUpperFdi(code) ? -1 : 1);
    setGroup(0);
    setTool(null);
    setView({ id: 8 });
    setDentStatus(null);
    setDentBusy(true);
    setAwaitingPick(false);
    awaitingPickRef.current = false;
    setLayerOpen(window.innerWidth > 760);
    setToolsOpen(window.innerWidth > 760);
    if (parts.length === 2) {
      const z = parts.map((p) => (p.bounds[2] + p.bounds[5]) / 2);
      if (Math.abs(z[0] - z[1]) > 3) {
        const first = z[0] > z[1] === isUpperFdi(code);
        setAlpha({ source0: first ? 100 : 0, source1: first ? 0 : 100 });
      }
    }
    try {
      if (reference && reference.tooth===code && parts.length===2) {
        const {center,axis} = reference;
        // Start on the occlusal side of the recorded center. Confirm proximity
        // before selecting a local patch on continuous scans.
        const seed = center.map((v,k)=>v+2.5*axis[k]) as [number,number,number];
        let distance = Infinity;
        for (let k=0;k<scan.positions.length;k+=3) {
          const x=scan.positions[k]-seed[0], y=scan.positions[k+1]-seed[1], z=scan.positions[k+2]-seed[2];
          distance=Math.min(distance,x*x+y*y+z*z);
        }
        distance=Math.sqrt(distance);
        if (distance <= 2 && reference.margin.every((v,i)=>v>=scan.bounds[i%3]-0.1 && v<=scan.bounds[i%3+3]+0.1)) {
          const index=await client.call<number>('pick_component',{point:seed});
          await selectDentitionTooth(index,undefined,seed,false,scan,parts,reference);
          return;
        }
      }
      if (scan.componentCount === 1 && !archSize(scan.bounds)) {
        await selectDentitionTooth(0, undefined, undefined, false, scan, parts);
        return;
      }
      const info = JSON.parse(
        await client.call<string>('analyze_dentition', { tooth: code }),
      ) as DentitionInfo;
      setDentition(info);
      const matches = info.teeth.filter((t) => t.fdi === code);
      const arch = info.arches.find((a) => a.upper === isUpperFdi(code));
      const target = matches.length === 1 ? matches[0] : undefined;
      const confident = arch && arch.teeth >= 14 && target?.isPrep;
      if (sample) {
        // Synthetic layout has deterministic source order even for asymmetric teeth.
        const index =
          (code >= 30 ? 17 : 0) + ([2, 3].includes(Math.floor(code / 10)) ? 8 : 0) + (code % 10);
        await selectDentitionTooth(
          index,
          info.teeth.find((t) => t.component === index),
          undefined,
          true,
          scan,
          parts,
        );
      } else if (target && confident) {
        await selectDentitionTooth(target.component, target, undefined, false, scan, parts);
      } else {
        const proposal = !reference && archSize(scan.bounds)
          ? await client.call<PrepSuggestion|null>('locate_preparation',{tooth:code}) : null;
        if (client !== clientRef.current || request !== pickTokenRef.current || code !== toothRef.current) return;
        if (proposal) {
          await selectDentitionTooth(proposal.component, undefined, proposal.point, false, scan, parts,
            undefined, '自动定位候选，请核对牙位及边缘线。位置不符可重新定位。');
          return;
        }
        setAwaitingPick(true);
        awaitingPickRef.current = true;
        setDentStatus('无法可靠匹配 ' + code + ' 号预备体，请在三维模型上点选这颗牙的中心。');
      }
    } catch (err) {
      setAwaitingPick(true);
      awaitingPickRef.current = true;
      setDentStatus(err instanceof Error ? err.message : String(err));
    } finally {
      setDentBusy(false);
    }
  };

  /** 追加导入同一患者的另一个模型文件（STL / PLY / OBJ），合并为整口模型。 */
  const handleAppendFile = async (file: File) => {
    setError(null);
    const ext = /\.([A-Za-z0-9]+)$/.exec(file.name)?.[1]?.toLowerCase() ?? '';
    if (ext !== 'stl' && ext !== 'ply' && ext !== 'obj') {
      setError('不支持的文件类型：请选择 .stl、.ply 或 .obj 文件');
      return;
    }
    const client = clientRef.current;
    if (!client) {
      setError('算法核心尚未就绪，请稍候重试');
      return;
    }
    if (!mesh) {
      setError('请先导入第一个模型文件，再追加同患者的上下颌 / 多段扫描');
      return;
    }
    setBusy(true);
    // locateTarget starts its own margin detection. Its detection ID must
    // not invalidate this import's cleanup and leave the workbench locked.
    const token = ++pickTokenRef.current;
    detectTokenRef.current++;
    designTokenRef.current++;
    marginVersionRef.current++;
    setDesignBusy(false);
    invalidateSculpt();
    setSculptMode(false);
    setMarginEditMode(false);
    setReconBrushMode(false);
    setAwaitingPick(false);
    awaitingPickRef.current = false;
    setPickBusy(false);
    setSelected(null);
    setFocus(null);
    setFocusColors(null);
    setReconSteps(0);
    setReconCanUndo(false);
    setReconStatus(null);
    setAxisInfo(null);
    setAxisStatus(null);
    setSinkStatus(null);
    setHeat(null);
    setHeatStatus(null);
    setSliceSegments(null);
    setSliceStatus(null);
    setCrownOverride(null);
    setCrownEditStatus(null);
    setMarginPoints(null);
    setMarginMeta(null);
    setMarginStatus(null);
    setSeed(null);
    setAxis(null);
    setToothRegion(null);
    setDesign(null);
    setDesignTooth(null);
    setDesignStatus(null);
    resetTransformState();
    try {
      const buffer = await file.arrayBuffer();
      const started = performance.now();
      const result = await client.call<AppendResult>('append_mesh', { bytes: buffer, format: ext }, [
        buffer,
      ]);
      if (token !== pickTokenRef.current) return;
      const elapsedMs = performance.now() - started;
      const appearance = await scanColors([...caseFiles, file],caseImages,result,result.sources);
      if (token !== pickTokenRef.current) return;
      result.scanColors = appearance.colors;
      setTextureWarning(appearance.warning ?? '');
      setColorLabel(appearance.label ?? '');
      setMesh(result);
      setSources(result.sources);
      setCaseFiles(prev => [...prev, file]);
      setSourceNames((prev) => [...prev, file.name]);
      setAwaitingPick(true);
      awaitingPickRef.current = true;
      setLayerOpen(true);
      if (window.innerWidth <= 760) setToolsOpen(false);
      setFileInfo((prev) =>
        prev
          ? {
              ...prev,
              name: `${prev.name.split(' + ').slice(0, 1).join('')} + ${file.name}`,
              size: prev.size + file.size,
              format: ext,
              elapsedMs,
            }
          : { ...openCaseInfo(), name: file.name, size: file.size, format: ext, elapsedMs },
      );
      setSampleActive(false);
      setPatchFaces(undefined);
      await locateTarget(result, result.sources, false);
    } catch (err) {
      if (token === pickTokenRef.current) {
        setError(err instanceof Error ? err.message : String(err));
      }
    } finally {
      if (token === pickTokenRef.current) setBusy(false);
    }
  };

  // Only install one local mesh in the worker. Large continuous scans use the click as the seed.
  const selectDentitionTooth = async (
    component: number,
    item?: DentitionTooth,
    point?: [number, number, number],
    sample = false,
    original = mesh,
    parts = sources,
    reference?:CaseReference,
    selectionNote?:string,
  ) => {
    const client = clientRef.current;
    if (!client) return;
    const code = toothRef.current;
    const token = ++detectTokenRef.current;
    setPickBusy(true);
    setAwaitingPick(false);
    awaitingPickRef.current = false;
    setMarginStatus(null);
    setDesignStatus(null);
    setError(null);
    setPatchFaces(undefined);
    try {
      const local = point && !item;
      const res = await client.call<OpenStlResult>('extract_component', {
        component,
        point: local ? point : undefined,
        radius: code % 10 >= 6 ? 9 : 7.5,
      });
      if (token !== detectTokenRef.current) return;
      setPatchFaces(res.patchFaces);
      originalFocus.current = res.positions;
      setFocus({ positions: res.positions, indices: res.indices, normals: res.normals,
        scanColors: original ? patchColors(original,res) : undefined });
      setSelected({
        fdi: code,
        component,
        isPrep: sample || (item?.isPrep ?? true),
        prepScore: item?.prepScore ?? 0,
        triangles: res.triangleCount,
        centroid: item?.centroid ?? [],
        top: item?.top ?? [],
        bounds: res.bounds,
        vertexCount: res.vertexCount,
        triangleCount: res.triangleCount,
      });
      setToothRegion({
        bounds: res.bounds,
        vertexCount: res.vertexCount,
        triangleCount: res.triangleCount,
        pick: point ?? [item?.centroid[0] ?? 0, item?.centroid[1] ?? 0, item?.centroid[2] ?? 0],
      });
      setAlpha((a) => ({ ...a, focus: 100 }));
      setView({ id: 9 });
      setGroup(0);
      setTool('margin');
      setOverview(false);
      setDetection(null);
      setDrawing(false);
      setMarginEditMode(true);
      setMarginTool('line');
      setReconBrushMode(false);
      setLayerOpen(window.innerWidth > 760);
      setToolsOpen(window.innerWidth > 760);
      const direction = { upper: isUpperFdi(code), plateau: !!item?.isPrep, sources: parts };
      fixedInsertion.current = !!reference?.axis;
      setAxisStatus(null);
      const current = () => token === detectTokenRef.current;
      initialSurvey.current = null;
      let m: MarginDetectResult;
      if (point) {
        // Keep the user's surface pick or registered scanInfo seed exactly.
        const axis = reference?.axis ?? (local ? [0, 0, direction.upper ? -1 : 1]
          : preparationAxes(await client.call<number[]>('estimate_axis'), direction)[0]);
        if (!current()) return;
        setAxis(axis);
        setSeed(point);
        m = await client.call<MarginDetectResult>('detect_margin', { seed: point, axis });
      } else {
        const result = await locatePreparation(client, direction, current, (axis, seed) => {
          setAxis(axis);
          automaticSeed.current = seed;
          setSeed(seed);
        });
        if (!result || !current()) return;
        initialSurvey.current = result;
        m = result.margin;
      }
      if (token !== detectTokenRef.current) return;
      marginVersionRef.current++;
      setMarginPoints(m.points);
      setMarginMeta({ pointCount: m.pointCount, lengthMm: m.lengthMm, axis: m.axis });
      setAxis(m.axis);
      setWorkingSide(m.axis[2] < 0 ? -1 : 1);
      setView({ id: 9 });
      setDentStatus(selectionNote ?? null);
    } catch (err) {
      if (token !== detectTokenRef.current) return;
      setMarginStatus(
        (err instanceof Error ? err.message : String(err)) + '，请重新定位预备体或在其表面重新选点。',
      );
    } finally {
      if (token === detectTokenRef.current) setPickBusy(false);
    }
  };

  /** 数据修整：把选中牙网格编辑结果写入叠加网格状态。 */
  const applyReconResult = (res: EditResult) => {
    setFocus((prev) => (prev ? { ...prev, positions: res.positions, normals: res.normals } : prev));
    setReconSteps(res.undoSteps);
    setReconCanUndo(res.canUndo);
  };

  /** 数据修整：模型编辑笔刷（添加 / 去除 / 光滑 / 平滑）——点击目标牙表面施加。 */
  const handleReconBrush = async (point: [number, number, number]) => {
    const client = clientRef.current;
    if (!client || !selected || locked || reconBusyRef.current || !confirmMarginChange()) return;
    reconBusyRef.current = true;
    setReconBusy(true);
    setReconStatus(null);
    try {
      const res = await client.call<EditResult>('recon_edit', {
        hit: point,
        radius: reconRadiusRef.current,
        strength: reconStrengthRef.current,
        kind: reconKindRef.current,
      });
      invalidateSculpt();
      setSculptMode(false);
      applyReconResult(res);
      setFocusColors(null);
      setAxisInfo(null);
      if (design) {
        setDesign(null);
        setDesignTooth(null);
        setDesignStatus(null);
      }
      setCrownOverride(null);
      setCrownEditStatus(null);
      setHeat(null);
      setHeatStatus(null);
      setSliceSegments(null);
      setSliceStatus(null);
    } catch (err) {
      setReconStatus(err instanceof Error ? err.message : String(err));
    } finally {
      reconBusyRef.current = false;
      setReconBusy(false);
    }
  };

  /** 数据修整：撤销 / 重置选中牙网格编辑。 */
  const reconOp = async (op: 'undo' | 'reset') => {
    const client = clientRef.current;
    if (!client || !selected || !confirmMarginChange()) return;
    setReconBusy(true);
    setReconStatus(null);
    try {
      const res = await client.call<EditResult>(op === 'undo' ? 'recon_undo' : 'recon_reset');
      invalidateSculpt();
      setSculptMode(false);
      applyReconResult(res);
      setFocusColors(null);
      setAxisInfo(null);
      if (design) {
        setDesign(null);
        setDesignTooth(null);
        setDesignStatus(null);
      }
      setCrownOverride(null);
      setHeat(null);
      setHeatStatus(null);
      setSliceSegments(null);
      setSliceStatus(null);
    } catch (err) {
      setReconStatus(err instanceof Error ? err.message : String(err));
    } finally {
      setReconBusy(false);
    }
  };

  function showSurvey(result: AxisAnalyzeResult, paint = true) {
    setSurveyError(null);
    setAxisInfo({ ...result, depthCount: result.depths.length });
    setFocusColors(paint ? undercutColors(result.depths) : null);
  }

  // Never paint a previous curve during a drag. Wait for surface projection to
  // finish, then coalesce edits without locking the next pointer gesture.
  useEffect(() => {
    if (tool !== 'margin') return;
    const seq = ++surveySeq.current;
    setAxisInfo(null);
    setSurveyError(null);
    setFocusColors(null);
    if (!axis || !marginPoints || !focus || projectingMargin || marginStroke.current || designBusy) return;
    // Consume only the survey of this exact proposal. Edits and generation
    // still require their own fresh geometry checks.
    const first = initialSurvey.current;
    initialSurvey.current = null;
    if (first?.margin.points === marginPoints && first.margin.axis === axis) {
      showSurvey(first.survey, false);
      return;
    }
    const timer = window.setTimeout(async () => {
      try {
        const res = await clientRef.current?.call<AxisAnalyzeResult>('analyze_axis', {axis, points:marginPoints});
        if (res && seq === surveySeq.current && marginPointsRef.current === marginPoints) showSurvey(res, false);
      } catch (error) {
        if (seq === surveySeq.current) setSurveyError(error instanceof Error ? error.message : String(error));
      }
    }, 260);
    return () => { window.clearTimeout(timer); surveySeq.current++; };
  }, [axis, marginPoints, focus, tool, projectingMargin, designBusy]);

  const runAxisAnalyze = async (vec?: number[]) => {
    const client = clientRef.current;
    if (!client) return null;
    const base = vec ?? axis ?? [0, 0, -1];
    const points = marginPointsRef.current ?? undefined;
    const version = marginVersionRef.current;
    setAxisBusy(true);
    setAxisStatus(null);
    setAxisInfo(null);
    setFocusColors(null);
    setSurveyError(null);
    try {
      const res = await client.call<AxisAnalyzeResult>('analyze_axis', {axis:base, points});
      if (version !== marginVersionRef.current) return null;
      showSurvey(res);
      return res;
    } catch (err) {
      setSurveyError(err instanceof Error ? err.message : String(err));
      return null;
    } finally {
      setAxisBusy(false);
    }
  };

  // If the first automatic attempt failed, a user-supplied direction can
  // point at the other end of the tooth. Keep explicit picks and scanInfo.
  const retryUntracedMargin = (direction: number[]) => {
    if (!seed || marginPointsRef.current) return;
    let point = seed;
    if (focus && seed === automaticSeed.current) {
      point = extremeAlong(focus.positions, direction);
      automaticSeed.current = point;
      setSeed(point);
    }
    void runDetect(point, direction);
  };

  /** 数据修整：设置就位方向（保留已编辑的边缘线）。 */
  const applyAxis = async (vec: number[]) => {
    const client = clientRef.current;
    if (!client) return;
    if (!confirmMarginChange()) return;
    if (!vec.every((v) => Number.isFinite(v)) || Math.hypot(vec[0], vec[1], vec[2]) < 1e-6) {
      setAxisStatus('就位方向不能为零向量');
      return;
    }
    const len = Math.hypot(vec[0], vec[1], vec[2]);
    const unit = [vec[0] / len, vec[1] / len, vec[2] / len];
    setAxisBusy(true);
    setAxisStatus(null);
    try {
      const applied = await client.call<number[]>('set_axis', { axis: unit });
      fixedInsertion.current = true;
      const arr = Array.from(applied);
      setAxis(arr);
      setWorkingSide(arr[2] < 0 ? -1 : 1);
      setDesign(null);
      setDesignTooth(null);
      setDesignStatus(null);
      setCrownOverride(null);
      setCrownEditStatus(null);
      setHeat(null);
      setHeatStatus(null);
      setSliceSegments(null);
      setSliceStatus(null);
      invalidateSculpt();
      setSculptMode(false);
      setMarginMeta(prev => prev ? { ...prev, axis: arr } : prev);
      resetTransformState();
      if (!(await runAxisAnalyze(arr))) return;
      retryUntracedMargin(arr);
      setAxisStatus(
        `已设置就位方向 (${arr.map((v) => v.toFixed(3)).join(', ')})，${marginPointsRef.current ? '已保留当前边缘线' : '正在识别边缘线'}`,
      );
    } catch (err) {
      setAxisStatus(err instanceof Error ? err.message : String(err));
    } finally {
      setAxisBusy(false);
    }
  };

  /** 数据修整：自动优化就位道（倒凹圆锥搜索 → 应用最优方向 → 重新分析）。 */
  const optimizeAxis = async () => {
    const client = clientRef.current;
    if (!client || !confirmMarginChange()) return;
    const base = axis ?? [0, 0, -1];
    setAxisBusy(true);
    setAxisStatus(null);
    try {
      const previous = axisInfo?.overhang;
      const points = marginPointsRef.current ?? undefined;
      const opt = await client.call<OptimizeAxisResult>('optimize_axis', {
        axis: base,
        points,
        maxTiltDeg: marginSearchDegrees,
      });
      const ana = opt.after ?? await client.call<AxisAnalyzeResult>('analyze_axis', { axis: opt.axis, points });
      if (points && points !== marginPointsRef.current) return;
      if (previous && ana.overhang && ana.overhang.depth > previous.depth + 1e-8) {
        setAxisStatus('候选方向使悬突增加，已保留原方向。');
        return;
      }
      const applied = await client.call<number[]>('set_axis', { axis: opt.axis });
      fixedInsertion.current = true;
      const arr = Array.from(applied);
      showSurvey(ana);
      setAxis(arr);
      setWorkingSide(arr[2] < 0 ? -1 : 1);
      setDesign(null);
      setDesignTooth(null);
      setDesignStatus(null);
      setCrownOverride(null);
      setCrownEditStatus(null);
      setHeat(null);
      setHeatStatus(null);
      setSliceSegments(null);
      setSliceStatus(null);
      invalidateSculpt();
      setSculptMode(false);
      setMarginMeta(prev => prev ? { ...prev, axis: arr } : prev);
      resetTransformState();
      setAxisStatus(ana.overhang
        ? `已调整 ${opt.tilt?.toFixed(1)}°，悬突 ${previous ? previous.depth.toFixed(4)+' → ' : ''}${ana.overhang.depth.toFixed(4)} mm。${ana.obstructions.length ? '仍有超限点，请复核边缘线。' : '边缘线已保留。'}`
        : '已按所选网格优化方向，尚未检查边缘线。');
      retryUntracedMargin(arr);
    } catch (err) {
      setAxisStatus(err instanceof Error ? err.message : String(err));
    } finally {
      setAxisBusy(false);
    }
  };

  // A preview never updates the worker's committed margin, crown or undo stack.
  const sinkRequest = useMemo(() => tool === 'sink' && marginPoints ? {
    points:marginPoints, depth:sinkDepth, expansion:sinkExpansion, center:sinkLocal ? sinkCenter/100 : -1,
  } : null,[tool,marginPoints,sinkDepth,sinkExpansion,sinkLocal,sinkCenter]);
  useEffect(() => {
    setSinkPreview(null);
    setSinkBusy(false);
    const client=clientRef.current;
    if (!client || !sinkRequest || sinkApplied?.after === sinkRequest.points) return;
    let cancelled=false;
    setSinkStatus(null);
    setSinkBusy(true);
    const timer=window.setTimeout(async()=>{
      try {
        const res=await client.call<MarginDetectResult>('preview_sink', sinkRequest);
        if (!cancelled) setSinkPreview({request:sinkRequest, res});
      } catch(err) {
        if (!cancelled) setSinkStatus(err instanceof Error ? err.message : String(err));
      } finally {
        if (!cancelled) setSinkBusy(false);
      }
    },110);
    return ()=>{cancelled=true;window.clearTimeout(timer)};
  },[sinkRequest,sinkApplied]);

  const appliedSink = sinkApplied?.after === marginPoints ? sinkApplied : null;
  const preview = sinkPreview?.request === sinkRequest ? sinkPreview.res : null;
  const applySink = () => {
    if (locked || !preview || !marginPoints || marginPoints !== marginPointsRef.current || !confirmMarginChange()) return;
    changeMargin(preview.points,marginPoints);
    setSinkApplied({before:marginPoints,after:preview.points});
    setMarginMeta({pointCount:preview.pointCount,lengthMm:preview.lengthMm,axis:preview.axis});
    setAxis(preview.axis);
    setSinkStatus('已应用下沉，周长 ' + preview.lengthMm.toFixed(2) + ' mm。请重新生成牙冠。');
  };

  /** 冠编辑：把变形 / 螺丝通道结果写入牙冠覆盖网格（拓扑变化时带新索引）。 */
  const applyCrownOverride = (res: EditResult, prevIndices: Uint32Array, brush = false) => {
    const indices = res.indices ?? prevIndices;
    if (!res.canUndo && !res.undoSteps) {
      setCrownOverride(null);
      setHeat(null);
      setSliceSegments(null);
      return;
    }
    setCrownOverride(previous => ({
      outerOffset: res.outerOffset ?? previous?.outerOffset ?? design!.innerVertexCount,
      brushSteps: [...new Set([...(previous?.brushSteps ?? []).filter(i=>i<=res.undoSteps),
          ...(brush ? [res.undoSteps] : [])])],
      positions: res.positions,
      indices,
      normals: res.normals,
      bounds: res.bounds,
      closed: res.closed,
      triangleCount: res.triangleCount,
      vertexCount: res.vertexCount,
      canUndo: res.canUndo,
      undoSteps: res.undoSteps,
    }));
    setHeat(null);
    setHeatStatus(null);
    setSliceSegments(null);
    setSliceStatus(null);
  };

  /** 冠编辑：变形（膨隆 / 收窄 / 拉伸）——以咬合面顶点为中心、沿就位轴真实形变。 */
  const applyCrownDeform = async () => {
    const client = clientRef.current;
    if (!client || !crownBuffers || crownEditBusy) return;
    const positions = crownBuffers!.positions;
    const occl: [number, number, number] = isUpperFdi(tooth) ? [0, 0, -1] : [0, 0, 1];
    const center = extremeAlong(positions, occl);
    const axisVec = [-occl[0], -occl[1], -occl[2]];
    setCrownEditBusy(true);
    setCrownEditStatus(null);
    try {
      const res = await client.call<EditResult>('crown_deform', {
        kind: deformKind,
        center,
        axis: axisVec,
        radius: deformRadius,
        amount: deformAmount,
      });
      if (editCrown) applyEditResult(res);
      else applyCrownOverride(res, crownBuffers.indices);
      const label = deformKind === 'bulge' ? '膨隆' : deformKind === 'taper' ? '收窄/外扩' : '拉伸/压缩';
      setCrownEditStatus(
        `牙冠变形（${label}）已应用：${res.triangleCount.toLocaleString()} 三角形，${res.closed ? '水密' : '非水密'}`,
      );
    } catch (err) {
      setCrownEditStatus(err instanceof Error ? err.message : String(err));
    } finally {
      setCrownEditBusy(false);
    }
  };

  const channelBounds = useMemo(() => tool === 'channel' && crownBuffers
    ? boundsOf(crownBuffers.positions) : null, [tool, crownBuffers]);
  const channelPreview = useMemo(() => channelBounds && makeChannel(channelBounds, workingSide,
    channelCenter, channelTilt, channelRadius, channelHeight),
    [channelBounds, workingSide, channelCenter, channelTilt, channelRadius, channelHeight]);

  /** 以预览轴贯穿外冠与内壁并缝合圆柱壁。 */
  const applyScrewChannel = async () => {
    const client = clientRef.current;
    if (!client || !crownBuffers || crownEditBusy) return;
    if (!channelPreview || !showCrown) return;
    setCrownEditBusy(true);
    setCrownEditStatus(null);
    try {
      const res = await client.call<EditResult>('crown_screw_channel', channelPreview.cut);
      if (editCrown) applyEditResult(res);
      else applyCrownOverride(res, crownBuffers.indices);
      setCrownEditStatus(
        `螺丝通道已切割（半径 ${channelRadius.toFixed(2)} mm）：${res.triangleCount.toLocaleString()} 三角形，${res.closed ? '保持水密' : '非水密'}，可撤销`,
      );
    } catch (err) {
      setCrownEditStatus(err instanceof Error ? err.message : String(err));
    } finally {
      setCrownEditBusy(false);
    }
  };

  /** 冠编辑：撤销上一步（变形 / 螺丝通道）。 */
  const undoCrownEdit = async () => {
    const client = clientRef.current;
    if (!client || !crownOverride || crownEditBusy) return;
    setCrownEditBusy(true);
    setCrownEditStatus(null);
    try {
      const res = await client.call<EditResult>('crown_undo');
      applyCrownOverride(res, crownOverride.indices);
      setCrownEditStatus(
        `已撤销上一步冠编辑：${res.triangleCount.toLocaleString()} 三角形，${res.closed ? '水密' : '非水密'}`,
      );
    } catch (err) {
      setCrownEditStatus(err instanceof Error ? err.message : String(err));
    } finally {
      setCrownEditBusy(false);
    }
  };

  const zCenters = sources.map((p) => (p.bounds[2] + p.bounds[5]) / 2);
  const alignedJaws = sources.length === 2 && Math.abs(zCenters[0] - zCenters[1]) > 3;
  const oppositeIndex = zCenters[0] > zCenters[1] === isUpperFdi(tooth) ? 1 : 0;
  const occlusionIssue = importMode === 'crown' && !pairedCrown ? '缺少对颌。在已有牙冠编辑中同时选择单冠 STL 和配准的上下颌 PLY。'
    : sources.length < 2 ? '缺少对颌模型。请用左侧的“追加模型”导入已对齐的另一颌，或选择双颌示例。'
    : sources.length > 2 ? '请分别导入上下颌两份模型，当前无法自动区分多个来源。'
    : !alignedJaws ? '未能区分上下颌，请检查模型的方向和配准。' : '';
  // Bind measurements to the actual mesh snapshot. Invalidate in-flight responses
  // on a new stroke, detector change or case switch, and coalesce drag updates.
  const prepCheck = tool === 'model' || (tool === 'margin' && detection === 'occlusion');
  const measured = prepCheck ? focus?.positions : crownBuffers?.positions;
  const liningKey=importMode==='crown' ? (editCrown?.outerOffset ? editCrown.referenceKey : undefined)
    : design && (crownOverride?.outerOffset ?? design.innerVertexCount)===design.innerVertexCount
      ? design.inner.positions : undefined;
  const reference=useMinimumShell(clientRef,page==='editor'?liningKey:undefined);
  const minimum=reference.mesh;
  const minimumSegments=useMemo(()=>minimum && sectionPlane && detection==='slice'
    ? sliceReference(minimum,sectionPlane) : null,[minimum,sectionPlane,detection]);
  const threshold = detection === 'thickness' ? heatThreshold : occlusionThreshold;
  const geometryBusy = strokeActive || sculptBusy || reconBusy || designBusy || crownEditBusy || transformBusy || shapeBusy || editBusy;
  // Keep the exact post-stroke checks out of the paint loop, including
  // pauses between pointer events while the button is still held.
  const liveRequest=useMemo<LiveRequest|undefined>(()=>{
    if(prepCheck || pendingEdit || page!=='editor' || !sculptMode)return;
    if(detection==='contacts' && importMode!=='crown')
      return {side:contactSide,tooth,target:+plan.proximal,nearOnly:false};
    if(detection==='occlusion' && !occlusionIssue)
      return {side:'occlusion',tooth,opposing:oppositeIndex,target:threshold,nearOnly};
  },[prepCheck,pendingEdit,page,sculptMode,detection,importMode,contactSide,tooth,plan.proximal,
    occlusionIssue,oppositeIndex,threshold,nearOnly,sources]);
  const liveRequestRef=useRef(liveRequest);
  liveRequestRef.current=liveRequest;
  const {review:crownReview,error:reviewError,recheck:repeatReview}=useCrownReview({
    client:clientRef.current,positions:crownBuffers?.positions,tooth,sources,guidance,
    minimum:design||pairedCrown?+plan.minimum:heatThreshold,proximal:+plan.proximal,occlusal:+plan.occlusal,
    opposing:occlusionIssue?undefined:oppositeIndex,full:tool==='export',
    busy:geometryBusy||!!(pendingEdit && pendingEdit!=='间距')||busy||page==='setup',
  });
  const applyDynamic=async ()=>{
    const client=clientRef.current;
    if(!client || !design || !crownBuffers || locked || pendingEdit || guidance.lift!==0 ||
      occlusionIssue || prepCheck || inspectBoth || heatStatus) return;
    // locked covers pointer-down strokes and pending samples. Pause only the
    // idle brush so an occlusion adjustment cannot start another stroke.
    setSculptMode(false);
    setCrownEditBusy(true);
    setCrownEditStatus('正在计算运动包络并复核约束…');
    try {
      const res=await client.call<EditResult>('adapt_dynamic',{
        tooth, opposing:oppositeIndex, guidance, occlusal:+plan.occlusal,passes:dynamicPasses,
      });
      applyCrownOverride(res,crownBuffers.indices);
      setCrownEditStatus(res.dynamicStatus || '已调整，请复核运动轨迹。');
    } catch(e) {setCrownEditStatus(e instanceof Error?e.message:String(e))}
    finally {setCrownEditBusy(false)}
  };
  const applyLocalEdit=async (feature?:{radius:number;amount:number})=>{
    const client=clientRef.current;
    if(!client||!design||!crownBuffers||locked||pendingEdit)return;
    setCrownEditBusy(true);
    setCrownEditStatus(feature?'正在调整解剖区域…':'正在适配当前冠…');
    try {
      const res=feature?await client.call<EditResult>('edit_feature',{index:featureIndex,...feature})
        :await client.call<EditResult>('adapt_current',{proximal:+plan.proximal,occlusal:+plan.occlusal});
      applyCrownOverride(res,crownBuffers.indices);
      setCrownEditStatus(feature?'已调整选区，可撤销。':'已适配，请核对两侧实测值。');
    }catch(e){setCrownEditStatus(e instanceof Error?e.message:String(e))}
    finally{setCrownEditBusy(false)}
  };
  useEffect(() => {
    let cancelled = false;
    const client = clientRef.current;
    setHeatBusy(false);
    setSliceBusy(false);
    setSliceSegments(null);
    setPrepSegments(null);
    setSectionLayers(null);
    if(detection!=='slice')setSectionPlane(null);
    setSliceStatus(null);
    setHeatStatus(null);
    if (!client || !measured || !detection || detection==='contacts' || page !== 'editor' ||
        (detection === 'occlusion' && occlusionIssue)) {
      setHeat(null);
      return;
    }
    if (geometryBusy) return;
    // Retain a valid antagonist colour map when opening a section over it.
    setHeat(prev=>detection==='slice' && !occlusionIssue && prev?.mode==='occlusion' &&
       prev.positions===measured && !prev.prep && prev.threshold===occlusionThreshold ? prev : null);
    if (detection === 'slice') setSliceBusy(true);
    else setHeatBusy(true);
    const timer = window.setTimeout(async () => {
      try {
        if (detection === 'slice') {
          const b = boundsOf(measured);
          const normal = ['x','y','z'].map(k => Number(k === sliceAxis));
          const origin = normal.map((n,i) => (b[i]+b[i+3])/2 + n*sliceOffset);
          const plane = drawnPlane ?? {origin, normal};
          const layers=await client.call<CrownSection>('crown_section',{
            ...plane,prep:!!focus&&importMode==='prep',
            opposing:showSectionJaw&&alignedJaws ? oppositeIndex : undefined,
          });
          if (cancelled) return;
          setSectionPlane(plane);
          setSectionLayers(layers);
          setSliceSegments(layers.crown);
          setPrepSegments(layers.prep);
        } else {
          const res = await client.call<HeatmapPack>(
            detection === 'thickness' ? 'crown_thickness_map' : 'crown_occlusion_map',
            {threshold, tooth, prep:prepCheck, opposing:alignedJaws ? oppositeIndex : undefined});
          if (cancelled) return;
          if (res.vertexCount * 3 !== measured.length) throw new Error('检测网格已更新，请重新检测');
          setHeat({
            ...displayMap(res), mode:res.mode, threshold:res.threshold,
            vertexCount:res.vertexCount, count:res.count, belowRatio:res.belowRatio,
            mean:res.meanValue, min:res.minValue, max:res.maxValue,
            prep:prepCheck, positions:measured,
          });
        }
      } catch (error) {
        if (cancelled) return;
        const message = error instanceof Error ? error.message : String(error);
        if (detection === 'slice') setSliceStatus(message);
        else setHeatStatus(message);
      } finally {
        if (!cancelled) {setHeatBusy(false); setSliceBusy(false)}
      }
    }, detection==='slice'?45:140);
    return () => {cancelled = true; window.clearTimeout(timer)};
  }, [detection, measured, threshold, page, tooth, prepCheck, geometryBusy, sliceAxis, sliceOffset,
      drawnPlane, focus, importMode, sources, inspectionRevision, occlusionIssue, showSectionJaw,
      alignedJaws, oppositeIndex, occlusionThreshold]);

  const activateCheck = (mode: Detector | null) => {
    setDetection(mode);
    setDrawing(false);
    if (mode === 'occlusion') setNearOnly(false);
    if (mode && tool !== 'model') {
      setShowCrown(true);
      setAlpha(a => ({...a, crown:a.crown || 100}));
    }
    if (mode === 'slice') {
      setDrawnPlane(null);
      setDrawing(true);
    }
  };

  const handleFile = async (file: File, extra: File[] = [], example = false, restored?: CrownDraft) => {
    setError(null);
    setMarginStatus(null);
    const ext = /\.([A-Za-z0-9]+)$/.exec(file.name)?.[1]?.toLowerCase() ?? '';
    if (ext !== 'stl' && ext !== 'ply' && ext !== 'obj') {
      setError('不支持的文件类型：请选择 .stl、.ply 或 .obj 文件');
      return;
    }
    const client = clientRef.current;
    if (!client) {
      setError('算法核心尚未就绪，请稍候重试');
      return;
    }
    setBusy(true);
    const token = ++detectTokenRef.current;
    designTokenRef.current++;
    marginVersionRef.current++;
    pickTokenRef.current++;
    setDesignBusy(false);
    invalidateSculpt();
    setSculptMode(false);
    setMarginEditMode(false);
    setToothRegion(null);
    setAwaitingPick(false);
    awaitingPickRef.current = false;
    setPickBusy(false);
    setEditCrown(null);
    setEditPivot(null);
    setEditBusy(false);
    setEditStatus(null);
    setEditCanUndo(false);
    setEditMultiSource(false);
    setExportStatus(null);
    setExportBusy(false);
    sourceMeshRef.current = null;
    resetTask9State();
    // 新网格 → 核心重建追踪器（形态参数恢复默认）
    setShape(DEFAULT_SHAPE);
    setShapeDraft(DEFAULT_SHAPE);
    setShapeStatus(null);

    const crownMode = importModeRef.current === 'crown';
    try {
      const buffer = await file.arrayBuffer();
      const started = performance.now();
      let result = await client.call<OpenStlResult>('open_mesh', { bytes: buffer, format: ext }, [
        buffer,
      ]);
      const entries = [file, ...extra];
      const saved=restored?.registration;
      const bundle:typeof pendingCase|undefined = saved ?
        {images:saved.source.images,crown:saved.source.crown,ai:saved.source}
        : !example && files[0]===file ? pendingCase : undefined;
      const reference = bundle?.reference?.tooth===toothRef.current ? bundle.reference : undefined;
      setPairedCrown(false);
      setCaseRef(reference);
      setTextureWarning('');
      let parts = [
        { vertexCount: result.vertexCount, triangleCount: result.triangleCount, bounds: result.bounds },
      ];
      for (const next of extra) {
        const bytes = await next.arrayBuffer();
        const combined = await client.call<AppendResult>(
          'append_mesh',
          { bytes, format: next.name.split('.').pop()!.toLowerCase() },
          [bytes],
        );
        parts = combined.sources;
        result = combined;
      }
      const elapsedMs = performance.now() - started;
      if (token !== detectTokenRef.current) return;
      const images = bundle?.images ?? [];
      const appearance = await scanColors(entries,images,result,parts);
      if (token !== detectTokenRef.current) return;
      result.scanColors = appearance.colors;
      setTextureWarning(appearance.warning ?? '');
      setColorLabel(appearance.label ?? '');
      setCaseImages(images);
      setSourceNames(entries.map((f) => f.name));
      setSampleActive(example);
      setMesh(result);
      setSources(parts);
      setCaseFiles(entries);
      setFileInfo({
        ...(restored?{caseId:restored.id,opened:Date.now()}:openCaseInfo()),
        name: entries.map((f) => f.name).join(' + '),
        size: entries.reduce((n, f) => n + f.size, 0),
        format: ext,
        elapsedMs,
      });
      setMarginPoints(null);
      setMarginMeta(null);
      setSeed(null);
      setAxis(null);
      setDesign(null);
      setDesignTooth(null);
      setDesignStatus(null);
      resetTransformState();
      setMarginBusy(false);

      if (crownMode && bundle?.crown) {
        const bytes=await bundle.crown.arrayBuffer();
        const ai=bundle.ai;
        const prescription=restored?.plan ?? paramsRef.current.plan;
        const opened=await client.call<EditOpenResult>('crown_editor_open',{
          bytes,format:'stl',tooth:toothRef.current,minimum:+prescription.minimum,edge:+prescription.edge,
          evidence:ai && {margin:ai.margin,axis:ai.axis,preparation:ai.preparation,segments:ai.segments},
          resume:saved && restored ? {data:restored.data,history:saved.history}:undefined,
        },[bytes]);
        if (token!==detectTokenRef.current) return;
        const z=parts.map(part=>(part.bounds[5]+part.bounds[2])/2);
        if (parts.length!==2 || Math.abs(z[0]-z[1])<=3 ||
          [0,1,2].some(i=>opened.bounds[i+3]<result.bounds[i] || opened.bounds[i]>result.bounds[i+3]))
          throw Error('牙冠与双颌坐标不匹配，请核对配准');
        setPairedCrown(true);
        const pair:AiCase=ai ?? {crown:bundle.crown,scans:[file,extra[0]],images,segments:[],skipped:0};
        setRegistered({...pair,tooth:toothRef.current});
        setLining(opened.lining);
        setHeatThreshold(+prescription.minimum);
        if(restored){
          draftId.current=restored.id;
          setSavedVersion(opened.positions);
          setRedoVersion(opened.canRedo?opened.positions:undefined);
        }
        setEditMultiSource(false);
        applyEditOpen(opened,true);
        setAlpha({crown:100});
        setOverview(true);
        setLayerOpen(window.innerWidth > 760);
        setShowCrown(true);
        setView({id:11});
        setTool(null);
        setSculptMode(false);
        return;
      }
      if (crownMode) {
        sourceMeshRef.current = result;
        setEditMultiSource(result.componentCount > 1);
        if (result.componentCount > 1) {
          // 多壳体模型：先点击要编辑的那颗牙冠，只提取该壳体（其余牙齿保持原样）
          setAwaitingPick(true);
          awaitingPickRef.current = true;
          setMarginStatus(null);
          return;
        }
        await loadCrownEditor();
        return;
      }

      await locateTarget(result, parts, example, reference);
    } catch (err) {
      setMesh(null);
      setPage('setup');
      setDesign(null);
      setMarginPoints(null);
      setFileInfo(null);
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const selectTargetTooth = async (point: [number, number, number]) => {
    const client = clientRef.current;
    if (!client || !mesh || locked) return;
    setPickBusy(true);
    try {
      const component = await client.call<number>('pick_component', { point });
      const item = dentition?.teeth.find((t) => t.component === component);
      if (component < 0) throw new Error('请点选预备体中央。');
      if (sampleActive && item?.fdi !== tooth) {
        setError('当前目标为 ' + tooth + ' 号牙，请点击对应的预备体。');
        return;
      }
      if (
        item &&
        item.fdi !== tooth &&
        !window.confirm(
          '扫描推测此处为 ' + item.fdi + ' 号牙。确认将该位置绑定为 ' + tooth + ' 号牙吗？',
        )
      )
        return;
      const request=pickTokenRef.current;
      const proposal = !exactPick && !item && !sampleActive && archSize(mesh.bounds)
        ? await client.call<PrepSuggestion|null>('locate_preparation',{tooth,point}) : null;
      if (client !== clientRef.current || request !== pickTokenRef.current || tooth !== toothRef.current) return;
      const snap = proposal?.component === component ? proposal : null;
      await selectDentitionTooth(component, item, snap?.point ?? point, sampleActive,mesh,sources,undefined,
        snap ? '已按平台多点定位，请核对牙位及边缘线。' : undefined);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setPickBusy(false);
    }
  };

  /** 重新选择目标牙：清空当前设计与边缘线，回到点选状态。 */
  const startPickTarget = () => {
    setPatchFaces(undefined);
    setFocusColors(null);
    setAxisInfo(null);
    setReconSteps(0);
    setReconCanUndo(false);
    setReconBrushMode(false);
    setGroup(0);
    setTool(null);
    setAlpha(canPair ? { ['source' + oppositeIndex]: 0 } : {});
    setShape(DEFAULT_SHAPE);
    setShapeDraft(DEFAULT_SHAPE);
    setError(null);
    setDentStatus(null);
    setLayerOpen(window.innerWidth > 760);
    setToolsOpen(false);
    setSelected(null);
    setFocus(null);
    setCrownOverride(null);
    setSliceSegments(null);
    setHeat(null);
    setView({ id: 8 });
    pickTokenRef.current++;
    detectTokenRef.current++;
    designTokenRef.current++;
    marginVersionRef.current++;
    setDesignBusy(false);
    setMarginBusy(false);
    setPickBusy(false);
    invalidateSculpt();
    setSculptMode(false);
    setMarginEditMode(false);
    setDesign(null);
    setDesignTooth(null);
    setDesignStatus(null);
    setMarginPoints(null);
    setMarginMeta(null);
    setMarginStatus(null);
    setSeed(null);
    setAxis(null);
    setToothRegion(null);
    resetTransformState();
    setAwaitingPick(true);
    awaitingPickRef.current = true;
  };

  const handlePickSeed = (point: [number, number, number]) => {
    if (locked || inspectBoth) return;
    if (awaitingPickRef.current) {
      if (importModeRef.current === 'crown') void selectCrownShell(point);
      else void selectTargetTooth(point);
      return;
    }
    // 牙冠直接编辑模式下点击不设置边缘线种子点
    if (importModeRef.current === 'crown' || tool !== 'margin' || !selected) return;
    if (marginPoints && !marginExtras) return;
    setSeed(point);
    setMarginStatus(null);
  };

  /** 任务 5：把当前预览变换（或恢复自动就位）交给 WASM 算法重跑 build_crown。 */
  const applyTransform = async (resetFirst: boolean) => {
    if (transformBusy || shapeBusy || sculptBusy || crownEditBusy) return;
    const client = clientRef.current;
    if (!client || !design) return;
    const t = resetFirst ? IDENTITY_TRANSFORM : transform;
    if (!resetFirst && isIdentityTransform(t)) return;
    if ((sculptSteps || crownOverride || protectedCount) && !window.confirm('重新就位会替换雕刻和变形。仅当网格索引一致时才可迁移保护区。继续吗？')) return;
    setError(null);
    setSculptMode(false);
    setTransformBusy(true);
    setTransformStatus(null);
    try {
      const params = paramsRef.current;
      const [qx, qy, qz, qw] = transformQuaternion(t);
      const res = await client.place<DesignGenResult>({
        tx: t.tx,
        ty: t.ty,
        tz: t.tz,
        qx,
        qy,
        qz,
        qw,
        scale: t.scale,
        minOcclusal: +params.plan.minimum,
        minWall: +params.plan.minimum,
        resetFirst,
      }, (label,step,count)=>setPlacementJob({label,step,count}),
      protectedCount && crownMask && crownBuffers ? {weights:crownMask,indices:crownBuffers.indices} : undefined);
      invalidateSculpt();
      setDesign(res);
      setShowCrown(true);
      setMarginEditMode(false);
      setReconBrushMode(false);
      setAlpha((prev) => ({ ...prev, crown: 100 }));
      setCrownXray(false);
      setOcclusionThreshold(Math.max(0.01, +params.plan.occlusal));
      setHeatThreshold(+params.plan.minimum);

      setTransform(IDENTITY_TRANSFORM);
      setError(null);
      setTool(null);
      setAppliedCount((c) => (resetFirst ? 0 : c + 1));
      setCrownOverride(null);
      setCrownEditStatus(null);
      setHeat(null);
      setHeatStatus(null);
      setSliceSegments(null);
      setSliceStatus(null);
    } catch (err) {
      // 算法拒绝该变换（折叠/干涉/厚度不达标等）：保留原设计与当前预览，提示原因
      if (err instanceof Error && err.message === '计算已取消') setTransform(IDENTITY_TRANSFORM);
      setTransformStatus(err instanceof Error ? err.message : String(err));
    } finally {
      setPlacementJob(null);
      setTransformBusy(false);
    }
  };

  /** 任务 8：把预览变换烘焙进导入牙冠的真实顶点（可撤销 / 重置）。 */
  const applyEditTransform = async () => {
    const client = clientRef.current;
    if (!client || !editCrown || !editPivot || editBusy) return;
    if (isIdentityTransform(transform)) return;
    setEditBusy(true);
    setTransformBusy(true);
    setTransformStatus(null);
    try {
      const [qx, qy, qz, qw] = transformQuaternion(transform);
      const res = await client.call<EditResult>('crown_transform', {
        pivot: editPivot,
        tx: transform.tx,
        ty: transform.ty,
        tz: transform.tz,
        qx,
        qy,
        qz,
        qw,
        scale: transform.scale,
      });
      applyEditResult(res);
      setTransform(IDENTITY_TRANSFORM);
      setAppliedCount((c) => c + 1);
      setSculptStatus(null);
    } catch (err) {
      setTransformStatus(err instanceof Error ? err.message : String(err));
    } finally {
      setTransformBusy(false);
      setEditBusy(false);
    }
  };

  /** 任务 8：导出当前牙冠（已生成或导入编辑后）为 STL / PLY / OBJ 并触发下载。 */
  const exportCrown = async (format: 'stl' | 'ply' | 'obj') => {
    const client = clientRef.current;
    if (!client || locked || pendingEdit || !review?.complete || !review.closed || review.selfIntersection) return;
    setExportBusy(true);
    setExportStatus(null);
    try {
      const bytes = await client.call<Uint8Array>('export_crown', { format,revision:review.revision });
      const data = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes as ArrayBuffer);
      const blob = new Blob([data as unknown as BlobPart], {
        type:
          format === 'stl' ? 'model/stl' : format === 'ply' ? 'application/octet-stream' : 'text/plain',
      });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `aier-crown-${toothRef.current}${review.issues.length?'-draft':''}.${format}`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 2000);
      setExportStatus(`已导出 ${format.toUpperCase()}（${data.byteLength.toLocaleString()} 字节）`);
    } catch (err) {
      setExportStatus(err instanceof Error ? err.message : String(err));
    } finally {
      setExportBusy(false);
    }
  };

  // -------------------------------------------------------------------------
  // 牙冠形态调整（DentCraft anatomy 模板参数 → 重新装配真实牙冠）
  // -------------------------------------------------------------------------
  const patchShape = (key: keyof CrownShape, raw: string) => {
    const value = raw === '' ? 0 : Number(raw);
    if (!Number.isFinite(value)) return;
    setShapeStatus(null);
    setShapeDraft((prev) => ({ ...prev, [key]: value }));
  };

  const applyShapeValues = async (next: CrownShape) => {
    const client = clientRef.current;
    if (!client || !design || shapeBusy || transformBusy || sculptBusy || crownEditBusy) return;
    if ((appliedCount || sculptSteps || crownOverride || protectedCount) && !window.confirm('重建形态将替换位置、冠编辑及保护区域，继续吗？')) return;
    setSculptMode(false);
    setShapeBusy(true);
    setShapeStatus(null);
    try {
      const params = paramsRef.current;
      const res = await client.call<DesignGenResult>('shape_crown', {
        mesiodistal: next.mesiodistal,
        buccolingual: next.buccolingual,
        height: next.height,
        wear: next.wear,
        cuspHeight: next.cuspHeight,
        minOcclusal: +params.plan.minimum,
        minWall: +params.plan.minimum,
      });
      setDesign(res);
      setShowCrown(true);
      setMarginEditMode(false);
      setReconBrushMode(false);
      setAlpha((prev) => ({ ...prev, crown: 100 }));
      setCrownXray(false);
      setOcclusionThreshold(Math.max(0.01, +params.plan.occlusal));
      setHeatThreshold(+params.plan.minimum);

      invalidateSculpt();
      setShape(next);
      setShapeDraft(next);
      setError(null);
      resetTransformState();
      setSculptSteps(0);
      setCrownOverride(null);
      setCrownEditStatus(null);
      setHeat(null);
      setHeatStatus(null);
      setSliceSegments(null);
      setSliceStatus(null);
    } catch (err) {
      setShapeStatus(err instanceof Error ? err.message : String(err));
    } finally {
      setShapeBusy(false);
    }
  };

  const applyShape = () => {
    if (!shapeDirty) return;
    void applyShapeValues(shapeDraft);
  };

  const resetShape = () => {
    if (!sameShape(shape, DEFAULT_SHAPE)) {
      void applyShapeValues(DEFAULT_SHAPE);
    } else {
      setShapeDraft(DEFAULT_SHAPE);
      setShapeStatus(null);
    }
  };

  // -------------------------------------------------------------------------
  // 局部雕刻（任务 6）：批量队列串行提交给算法，每笔返回真实新网格
  // -------------------------------------------------------------------------
  const refineCrownPatch = async (hit: number[], radius: number, pick?: number[]) => {
    const client = clientRef.current;
    if (!client || !crownBuffers) return;
    const epoch = sculptEpochRef.current;
    const res = await client.call<EditOpenResult>('refine_patch', {hit, radius, pick});
    if (epoch !== sculptEpochRef.current) return;
    setLive(undefined);
    if (importModeRef.current === 'crown') applyEditResult(res);
    else applyCrownOverride(res,crownBuffers.indices,true);
    setSculptStatus('已调整局部三角面的连接，顶点位置和保护区保持不变');
  };

  const drainSculptQueue = async () => {
    if (sculptRunningRef.current) return;
    const client = clientRef.current;
    if (!client) return;
    sculptRunningRef.current = true;
    setSculptBusy(true);
    try {
      while (sculptQueueRef.current.length > 0) {
        const epoch = sculptEpochRef.current;
        const item = sculptQueueRef.current.shift()!;
        const crownMode = importModeRef.current === 'crown';
        if (item.kind === 'begin') {
          canRefine.current = false;
          strokeDirtyRef.current = false;
          streamStroke.current=item.stream;
          beginPending.current=item.stream;
          streamedChanges.current=false;
          setSculptStatus(null);
          // The first stamp carries the begin marker. Never wait for an
          // empty round trip before dispatching the first geometry change.
          if(item.stream)continue;
          try {
            await client.call<boolean>(crownMode ? 'crown_sculpt_begin' : 'sculpt_begin_stroke');
            if(epoch!==sculptEpochRef.current)return;
          } catch {
            // 开始标记失败时后续雕刻仍按独立笔处理
          }
          continue;
        }
        if (item.kind === 'end') {
          if(!streamedChanges.current && !beginPending.current){
            try {
              await client.call<boolean>(crownMode ? 'crown_sculpt_end' : 'sculpt_end_stroke');
            } catch {
              // 结束标记失败不影响已完成的形变
            }
          }
          if(epoch!==sculptEpochRef.current)return;
          beginPending.current=false;
          streamStroke.current=false;
          if(streamedChanges.current){
            streamedChanges.current=false;
            try{
              const res=await client.call<SculptResult|EditResult>('brush_snapshot',{end:true});
              if(epoch!==sculptEpochRef.current)return;
              setLive(undefined);
              if('crownPositions' in res){
                setDesign(prev=>prev?{...prev,crown:{positions:res.crownPositions,
                  normals:res.crownNormals,indices:prev.crown.indices},
                  minThicknessMm:res.minThicknessMm,crownClosed:res.crownClosed}:prev);
                strokeDirtyRef.current=true;
              }else if(crownMode)applyEditResult(res);
              else if(crownOverride)applyCrownOverride(res,crownOverride.indices,true);
            }catch(err){
              if(epoch!==sculptEpochRef.current)return;
              setSculptStatus('笔画同步失败，请重新打开设计核对。'+(err instanceof Error?err.message:String(err)));
            }
          }
          if (!crownMode && epoch === sculptEpochRef.current && strokeDirtyRef.current) {
            strokeDirtyRef.current = false;
            setSculptSteps((n) => n + 1);
          }
          continue;
        }
        // The same FIFO groups paint dabs by pointer stroke. Never count them
        // as a crown edit or invalidate an existing contact/thickness map.
        const maskOp = item.kind === 'mask' ? item.op : maskOperation(item.mode);
        if (item.kind === 'mask' || maskOp) {
          try {
            const args = item.kind === 'mask' ? {op: item.op} : {
              op:maskOp, hit:item.hit, pick:item.pick, radius:item.radius,
              strength:item.strength, hardness:item.hardness, falloff:item.falloff,
            };
            const weights = await client.call<Float32Array>('crown_mask', args);
            if (epoch !== sculptEpochRef.current) return;
            setCrownMask(weights);
            setSavedVersion(null);
            setSculptStatus(null);
          } catch (err) {
            if (epoch !== sculptEpochRef.current) return;
            setSculptStatus(err instanceof Error ? err.message : String(err));
          }
          continue;
        }
        if (item.mode === brushMode.refine) {
          try {
            setSculptStatus(null);
            await refineCrownPatch(item.hit, item.radius, item.pick);
          } catch (err) {
            if (epoch !== sculptEpochRef.current) return;
            setSculptStatus(err instanceof Error ? err.message : String(err));
          }
          continue;
        }
        // A release-only solve is valid only after a successful preview.
        // Never overwrite the error of a rejected motion with a no-op.
        if (item.arap?.final && !item.arap.amount && !item.delta.some(Boolean) && !canRefine.current) continue;
        canRefine.current = false;
        // The ordered queue keeps the exact path (including corners and
        // oversampled pointer events). Never take samples across a pen-up.
        if(streamStroke.current){
          const samples=[item];
          for(const pending of sculptQueueRef.current){
            if(item.arap||samples.length>=8||pending.kind!=='stroke'||pending.mode!==item.mode||pending.arap)break;
            samples.push(pending);
          }
          try {
            const reply=await client.call<BrushStreamReply>('brush_stream',{samples,begin:beginPending.current});
            if(epoch!==sculptEpochRef.current)return;
            beginPending.current=false;
            sculptQueueRef.current.splice(0,reply.processed-1);
            if(reply.patches.length){
              streamedChanges.current=true;
              canRefine.current=!!item.arap;
              brushStream.current?.(reply.patches);
            }
            if(reply.error)setSculptStatus(reply.error);
          }catch(err){
            if(epoch!==sculptEpochRef.current)return;
            setSculptStatus(err instanceof Error?err.message:String(err));
          }
          continue;
        }
        const request=liveRequestRef.current;
        const {kind: _kind, ...sample} = item;
        if (!crownMode && crownOverride) {
          try {
            const res = await client.call<EditResult>('shell_brush', {
              live:request,
              ...sample,
            });
            if (epoch !== sculptEpochRef.current) return;
            setLive(prev=>liveOverlay(request,res.positions,res.live,prev));
            applyCrownOverride(res, crownOverride.indices, true);
            canRefine.current = !!item.arap;
            setSculptStatus(null);
          } catch (err) {
            if (epoch !== sculptEpochRef.current) return;
            setSculptStatus(err instanceof Error ? err.message : String(err));
          }
          continue;
        }
        if (crownMode) {
          try {
            const res = await client.call<EditResult>('crown_sculpt', {
              live:request,
              ...sample,
            });
            if (epoch !== sculptEpochRef.current) return;
            setLive(prev=>liveOverlay(request,res.positions,res.live,prev));
            applyEditResult(res);
            canRefine.current = !!item.arap;
            setSculptStatus(null);
          } catch (err) {
            if (epoch !== sculptEpochRef.current) return;
            setSculptStatus(err instanceof Error ? err.message : String(err));
          }
          continue;
        }
        try {
          const res = await client.call<SculptResult>('sculpt_crown', {
            live:request,
            ...sample,
          });
          if (epoch !== sculptEpochRef.current) return;
          setLive(prev=>liveOverlay(request,res.crownPositions,res.live,prev));
          strokeDirtyRef.current = true;
          canRefine.current = !!item.arap;
          setSculptStatus(null);
          setDesign((prev) =>
            prev
              ? {
                  ...prev,
                  crown: {
                    positions: res.crownPositions,
                    indices: prev.crown.indices,
                    normals: res.crownNormals,
                  },
                  minThicknessMm: res.minThicknessMm,
                  crownClosed: res.crownClosed,
                  elapsedMs: res.elapsedMs,
                }
              : prev,
          );
        } catch (err) {
          if (epoch !== sculptEpochRef.current) return;
          // Reject this dab only. The stroke end still commits earlier edits.
          setSculptStatus(err instanceof Error ? err.message : String(err));
        }
      }
    } finally {
      sculptRunningRef.current = false;
      // A quiet gap between pointer moves is still part of the active stroke.
      if (!streamStroke.current) setSculptBusy(false);
      if (sculptQueueRef.current.length > 0) void drainSculptQueue();
    }
  };

  const handleSculptStart = () => {
    setStrokeActive(true);
    strokeProfile.current = {mode:brushIndex, ...brushSettings[settingsKey]};
    lastArap.current = null;
    arapStart.current = activeArap ? {
      kind: arapKind, core: coreRatio, amount: 0,
      axis: deformationAxis(basis, isUpperFdi(tooth), importMode === 'crown' ? undefined : design?.placement.occlusal),
    } : null;
    if (refineMode) return;
    sculptQueueRef.current.push({kind:'begin',stream:!maskMode && !!brushStream.current && !liveRequestRef.current});
    void drainSculptQueue();
  };

  const handleSculpt = (hit: StrokeSample['hit'], delta: StrokeSample['delta'], pick?:BrushPick,
    gesture: [number,number] = [0,0]) => {
    const item: StrokeSample = {kind:'stroke', ...strokeProfile.current, hit, delta, pick};
    const command = arapStart.current;
    if (command) {
      const amount = gestureAmount(command.kind, gesture);
      if (command.kind !== 'translate') {
        if (Math.abs(amount) < 1e-9) return;
        item.delta = [0,0,0];
      }
      item.arap = {...command, amount};
      // Merge consecutive pending previews. A single worker owns the rest
      // shape and solves for the accumulated pose, independent of RAF rate.
      const pending = sculptQueueRef.current.at(-1);
      if (pending?.kind === 'stroke' && pending.arap) {
        const d = pending.delta;
        const v = item.delta;
        const sum: StrokeSample['delta'] = [d[0]+v[0], d[1]+v[1], d[2]+v[2]];
        const scalar = pending.arap.amount + amount;
        if (Math.hypot(...sum) <= .24 && Math.abs(scalar) <= (command.kind==='occlusal' ? .24 : .10)) {
          pending.delta = sum;
          pending.arap.amount = scalar;
          return;
        }
      }
      lastArap.current = item;
    }
    sculptQueueRef.current.push(item);
    void drainSculptQueue();
  };

  const handleSculptEnd = () => {
    setStrokeActive(false);
    if (strokeProfile.current.mode === brushMode.refine) return;
    const last = lastArap.current;
    if (last?.arap) {
      if (sculptQueueRef.current.at(-1) === last) last.arap.final = true;
      else sculptQueueRef.current.push({...last, delta:[0,0,0], arap:{...last.arap,amount:0,final:true}});
    }
    arapStart.current = null;
    lastArap.current = null;
    sculptQueueRef.current.push({ kind: 'end' });
    void drainSculptQueue();
  };

  const sculptOp = async (op: 'undo' | 'redo' | 'reset') => {
    const client = clientRef.current;
    if (!client || !crownBuffers || locked || crownOverride ||
        (op==='redo' && redoVersion!==crownBuffers.positions)) return;
    const epoch=++sculptEpochRef.current;
    sculptQueueRef.current = [];
    strokeDirtyRef.current = false;
    setCrownEditBusy(true);
    try {
      if (importModeRef.current === 'crown') {
        const res = await client.call<EditResult>(op==='redo' ? 'crown_redo' : op === 'undo' ? 'crown_undo' : 'crown_reset');
        if(epoch!==sculptEpochRef.current)return;
        setRedoVersion(res.canRedo?res.positions:undefined);
        applyEditResult(res);
        setSculptStatus(null);
        if (op === 'reset') {
          resetTransformState();
          setTransformStatus(null);
          setAppliedCount(0);
        }
        return;
      }
      const res = await client.call<SculptResult>(op==='redo' ? 'redo_sculpt' : op === 'undo' ? 'undo_sculpt' : 'reset_sculpt');
      if(epoch!==sculptEpochRef.current)return;
      setRedoVersion(res.canRedo?res.crownPositions:undefined);
      setSculptStatus(null);
      setDesign((prev) =>
        prev
          ? {
              ...prev,
              crown: {
                positions: res.crownPositions,
                indices: prev.crown.indices,
                normals: res.crownNormals,
              },
              minThicknessMm: res.minThicknessMm,
              crownClosed: res.crownClosed,
              elapsedMs: res.elapsedMs,
            }
          : prev,
      );
      setSculptSteps((n) => op==='redo' ? n+1 : !res.canUndo ? 0 : Math.max(0, n - 1));
    } catch (err) {
      if(epoch===sculptEpochRef.current)setSculptStatus(err instanceof Error ? err.message : String(err));
    } finally {
      if(epoch===sculptEpochRef.current)setCrownEditBusy(false);
    }
  };

  const toggleSculptMode = () => {
    if (sculptMode) {
      setSculptMode(false);
      return;
    }
    if (importModeRef.current === 'crown') {
      if (!editCrown) return;
      if (transformPending) {
        setTransform(IDENTITY_TRANSFORM);
        setTransformStatus(null);
      }
      setSculptStatus(null);
      setSculptMode(true);
      return;
    }
    if (!design) return;
    if (transformPending) {
      setTransform(IDENTITY_TRANSFORM);
      setTransformStatus(null);
    }
    setSculptStatus(null);
    setSculptMode(true);
  };

  const handleMoveHandle = (sample: number, pos: [number, number, number], batch?: [number,number,number][]) => {
    const client = clientRef.current;
    const origin = marginStroke.current?.origin ?? marginPointsRef.current;
    if (locked || !client || !origin || !marginEditMode || !axis) return;
    if (!marginStroke.current) {
      const version = marginVersionRef.current;
      ink.current = marginTool === 'line' ? { start:sample, axis, path:[] } : null;
      setMarginStatus(null);
      marginStroke.current = new MarginStroke(origin,
        after => client.call<Float32Array>('project_margin_edit', { before: origin, after }),
        points => {
          if (version !== marginVersionRef.current || ink.current) return;
          setRimPreview(points);
        });
    }
    const trace = ink.current;
    if (!trace) {
      marginStroke.current.update(moveMarginAt(origin, handles, sample, pos, 'point'));
      return;
    }
    for (const point of batch?.length ? batch : [pos]) {
      const last = trace.path.at(-1);
      if (!last || point.some((v,i)=>v!==last[i])) trace.path.push(point);
    }
    // Viewport draws an independent, open surface stroke. Leave the original
    // loop intact until the pointer is released, including at crossings.
  };

  const finishMarginDrag = async (cancelled: boolean, reason?: string, endSample?: number | null) => {
    const stroke = marginStroke.current;
    if (cancelled && reason) setMarginStatus(reason);
    if (!stroke) return;
    const origin = stroke.origin;
    const trace = ink.current;
    if (cancelled || locked || origin !== marginPointsRef.current) {
      stroke.cancel();
      marginStroke.current = null;
      ink.current = null;
      setRimPreview(null);
      return;
    }
    const version = marginVersionRef.current;
    setProjectingMargin(true);
    try {
      if (trace) stroke.update(redrawMargin(origin,trace.start,trace.path,trace.axis,endSample));
      let points = await stroke.finish();
      if (version !== marginVersionRef.current || stroke !== marginStroke.current) return;
      if (points.every((v, i) => v === origin[i])) return;
      if (trace) {
        const client = clientRef.current;
        if (!client) return;
        points = await finalizeRedraw(origin,points,trace.axis, after =>
          client.call<Float32Array>('project_margin_edit',{before:origin,after}));
        if (version !== marginVersionRef.current || stroke !== marginStroke.current) return;
      }
      if (!confirmMarginChange()) return;
      changeMargin(points, origin);
    } catch (error) {
      if (version !== marginVersionRef.current || stroke !== marginStroke.current) return;
      setMarginStatus(error instanceof Error ? error.message : String(error));
    } finally {
      if (stroke === marginStroke.current) {
        marginStroke.current = null;
        ink.current = null;
        setRimPreview(null);
      }
      setProjectingMargin(false);
    }
  };

  const stepMarginHistory = (redo: boolean) => {
    const current = marginPointsRef.current;
    if (locked || marginStroke.current || !current) return;
    const restored = restoreMargin(marginHistory, current, redo);
    if (!restored || !confirmMarginChange()) return;
    setMarginHistory(restored.history);
    changeMargin(restored.points, null);
  };

  const sizeText = mesh
    ? `${(mesh.bounds[3] - mesh.bounds[0]).toFixed(2)} × ${(mesh.bounds[4] - mesh.bounds[1]).toFixed(
        2,
      )} × ${(mesh.bounds[5] - mesh.bounds[2]).toFixed(2)}`
    : '';

  const fmtPoint = (p: number[]) => `(${p.map((v) => v.toFixed(2)).join(', ')})`;

  const stageStatus = dentBusy && !pickBusy
    ? '正在比对预备体候选、边缘线和就位方向…'
    : busy
    ? '正在解析模型文件…'
    : pickBusy
      ? importMode === 'crown'
        ? '正在提取选中的牙冠分片…'
        : '正在定位目标牙分片并识别边缘线…'
      : awaitingPick
        ? importMode === 'crown'
          ? '请在三维模型上点击要编辑的那颗牙冠'
          : error || '请点击 ' + tooth + ' 号预备体的咬合面中央'
        : marginBusy
          ? '正在自动识别边缘线…'
          : designBusy
            ? design
              ? `正在按 ${tooth} 号牙重新生成牙冠…`
              : `正在为 ${tooth} 号牙生成三维模型…`
            : shapeBusy
              ? '正在按形态参数重建牙冠…'
              : transformBusy
                ? importMode === 'crown'
                  ? '正在把变换写入牙冠网格…'
                  : '正在重算牙冠就位…'
                : editBusy
                  ? '正在载入牙冠模型…'
                  : null;

  const designDisabled =
    !marginPoints || !selected || selected.fdi !== tooth || designBusy || shapeBusy || transformBusy;

  useEffect(() => {
    if (!design) {
      setCrownOverride(null);
      if (importMode === 'prep') {
        setHeat(null);
        setSliceSegments(null);
      }
    }
  }, [design, importMode]);
  const [exitOpen,setExitOpen]=useState(false);
  const [exitBusy,setExitBusy]=useState(false);
  const [exitError,setExitError]=useState<string>();
  const locked =
    exitBusy ||
    savingCrown ||
    projectingMargin ||
    grooveBusy ||
    loadingExample ||
    busy ||
    pickBusy ||
    marginBusy ||
    designBusy ||
    editBusy ||
    transformBusy ||
    shapeBusy ||
    strokeActive ||
    sculptBusy ||
    axisBusy ||
    crownEditBusy ||
    reconBusy ||
    dentBusy ||
    exportBusy;
  useEffect(() => {
    if (locked || detailsOpen || page === 'setup' || (tool !== 'margin' && tool !== 'sink')) return;
    const keydown = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey) || event.altKey || event.repeat ||
          (event.target instanceof HTMLElement && event.target.closest('input,select,textarea,[contenteditable]'))) return;
      const key = event.key.toLowerCase();
      if (key !== 'z' && key !== 'y') return;
      event.preventDefault();
      stepMarginHistory(key === 'y' || event.shiftKey);
    };
    window.addEventListener('keydown', keydown);
    return () => window.removeEventListener('keydown', keydown);
  });
  const worst = axisInfo?.overhang;
  const seatBlocked = !!axisInfo?.obstructions.length;
  const surveyPanel = (
    <div className="review survey-panel" data-testid="seat-check" aria-live="polite">
      {surveyError ? <p className="negative">{surveyError}</p> :
        worst && axisInfo ? <>
          <div className="map-label">
            <strong className={seatBlocked ? 'negative' : ''}>{seatBlocked ? '悬突超限' : '边缘就位检查通过'}</strong>
            <b>{worst.depth.toFixed(4)} mm</b>
          </div>
          {seatBlocked && <small>限值 {axisInfo.marginLimit.toFixed(3)} mm · 方位 {worst.sector.toFixed(1)}°<br/>
            紫色为 {axisInfo.obstructions.length / 3} 个超限采样点，白线连接最大悬突与对应边缘。</small>}
          {tool === 'axis' && <details><summary>测量位置与贴合偏差</summary>
            <small>扫描坐标 XYZ（mm）<br/>
              {worst.depth > 0 && <>最大悬突 {fmtPoint(worst.point)}<br/>对应边缘 {fmtPoint(worst.marginPoint)}<br/>
              轴向高度 {worst.height.toFixed(3)} mm<br/></>}
              边缘采样点离开牙面的最大距离 {axisInfo.surfaceDeviation.toFixed(4)} mm
            </small>
          </details>}
        </> : marginPoints && <small>{axisBusy ? '正在计算倒凹与悬突…' : '等待边缘线复核…'}</small>}
      {tool === 'margin' && seatBlocked && !surveyError &&
        <button type="button" className="line-action" disabled={locked} onClick={()=>{
          openTool('axis', false);
          void optimizeAxis();
        }}>按边缘线优化就位道</button>}
      {tool === 'margin' && (seatBlocked || surveyError) &&
        <button type="button" className="line-action" disabled={locked} onClick={() => openTool('axis')}>检查就位方向</button>}
      {tool === 'axis' && marginPoints && <button type="button" className="line-action" disabled={locked}
        onClick={() => void runAxisAnalyze()}>重新检测当前方向</button>}
    </div>
  );
  const marginActions = (
    <div className="margin-actions" role="group" aria-label="边缘线操作">
      <button type="button" disabled={locked || !marginHistory.past.length} title="撤销 (Ctrl+Z)"
        aria-label="撤销" data-testid="margin-undo" onClick={() => stepMarginHistory(false)}>
        <Icon name="undo" />
      </button>
      <button type="button" disabled={locked || !marginHistory.future.length} title="重做 (Ctrl+Y)"
        aria-label="重做" data-testid="margin-redo" onClick={() => stepMarginHistory(true)}>
        <Icon name="redo" />
      </button>
      <button type="button" disabled={locked || !marginPoints || marginPoints === initialMargin.current}
        aria-label="重置边缘线" title="恢复最初边缘线" onClick={() => {
          if (initialMargin.current && marginPoints && confirmMarginChange()) {
            changeMargin(initialMargin.current, marginPoints);
          }
        }}>
        <Icon name="reset" />
      </button>
    </div>
  );
  const direct = importMode === 'crown';
  const isEditing = !!mesh;
  const showSetup = page === 'setup';
  const changingFile =
    files.length > 0 || example || (sampleActive && draftMode === 'prep' && draftTooth !== tooth);
  const useDemo =
    example || (sampleActive && !files.length && draftTooth !== tooth && draftMode === 'prep');
  const activePair=draftMode==='crown' ? (changingFile?pendingCase.ai:registered) : undefined;
  const fileLabel = useDemo
    ? '双颌示例 · ' + (draftTooth || '待选牙号')
    : changingFile
      ? pendingCase.reference || pendingCase.images.length || pendingCase.crown || pendingCase.bites || pendingCase.skipped || pendingCase.cadResults ?
        [pendingCase.ai ? 'AI 最终冠' : pendingCase.crown ? '已有单冠' : '', files.length+' 份扫描', pendingCase.reference ? pendingCase.reference.tooth+' 号病例参数' : '',
          pendingCase.images.length ? '纹理' : '', pendingCase.bites ? `已排除 ${pendingCase.bites} 份咬合记录` : '',
          pendingCase.cadResults ? `已跳过 ${pendingCase.cadResults} 份已有 CAD 结果` : '',
          pendingCase.skipped ? `已略过 ${pendingCase.skipped} 份附件` : ''].filter(Boolean).join(' · ') : files.map((f) => f.name).join(' + ')
      : draftMode === importMode
        ? (fileInfo?.name ?? '')
        : '';
  const changeSource = async (entries: File[]) => {
    if (!entries.length) return;
    const id=++choiceId.current;
    setError(null);
    setExample(false);
    setLoadingExample(true);
    try {
      const ai=await readAiCase(entries);
      if(id!==choiceId.current)return;
      if(ai){
        setDraftMode('crown');
        setDraftTooth(ai.tooth ?? 0);
        setPendingCase({images:ai.images,crown:ai.crown,skipped:ai.skipped,ai});
        setFiles(ai.scans);
        return;
      }
      const {models,xml,images,skipped}=scanBundle(entries);
      let reference:CaseReference|undefined, referenceIssue:string|undefined;
      if (xml.length) {
        try {
          reference=await readReference(xml[0]);
        } catch (e) {
          // A scanner project is optional for raw printing. Never continue
          // into crown design using an invalid transform or partial record.
          if (draftMode !== 'prep') throw e;
          referenceIssue=e instanceof Error ? e.message : String(e);
        }
      }
      if(id!==choiceId.current) return;
      const crown=draftMode==='crown' && models.length===3 ? models.find(f=>/[.]stl$/i.test(f.name)) : undefined;
      const { scans, bites, ignored } = draftMode==='prep'
        ? selectPreparationScans(models)
        : { ...selectJawScans(models.filter(f=>f!==crown)), ignored:[] };
      if (draftMode==='crown' && models.length>1 && (!crown || !scans.every(f=>/[.]ply$/i.test(f.name))))
        throw Error('请单独选择牙冠，或选择一个单冠 STL 和已配准的上下颌 PLY');
      if (reference) {
        setDraftTooth(reference.tooth);
        if(draftMode==='prep') setDraft(d=>({...d,...reference.parameters}));
      }
      const textures=scans.map(f=>scanTexture(f,images)).filter((f):f is File=>!!f);
      setPendingCase({reference,referenceIssue,images:textures,crown,bites:bites.length,skipped,cadResults:ignored.length});
      setFiles(scans);
    } catch (e) {
      if(id===choiceId.current){
        setFiles([]);
        setPendingCase({images:[]});
        setError(e instanceof Error ? e.message : String(e));
      }
    } finally { if(id===choiceId.current) setLoadingExample(false); }
  };
  const demo = async (arch = false) => {
    choiceId.current++;
    setPendingCase({images:[]});
    setError(null);
    setExample(arch);
    setFiles([]);
    if (arch) return;
    setLoadingExample(true);
    try {
      const crown = draftMode === 'crown';
      const url = crown
        ? new URL('../../fixtures/crown-16.obj', import.meta.url)
        : new URL('../../fixtures/prepared-tooth.stl', import.meta.url);
      const resp = await fetch(url);
      if (!resp.ok) throw new Error('未找到示例文件');
      const file = new File([await resp.blob()], crown ? 'crown-16.obj' : 'prepared-tooth.stl');
      if (crown) demoCrownFile.current = file;
      setFiles([file]);
      if (crown && !draftTooth) setDraftTooth(16);
    } catch (err) {
      setError(String(err));
    } finally {
      setLoadingExample(false);
    }
  };
  const canPair = (!!design || (pairedCrown && !!editCrown)) && alignedJaws && !!mesh &&
    sources[0].triangleCount + sources[1].triangleCount === mesh.triangleCount;
  const enterCrownView = () => {
    setShowCrown(true);
    setAlpha((p) => ({
      ...p,
      crown: p.crown || 100,
      ...(alignedJaws && { ['source' + oppositeIndex]: 0 }),
    }));
    if (window.innerWidth <= 760) setToolsOpen(false);
    setView({ id: 9 });
  };
  const leavePair = () => {
    if (!inspectBoth) return;
    setInspectBoth(false);
    setAlpha(beforeInspect.current);
    setView({ id: 9 });
  };
  const showPair = () => {
    if (!canPair || inspectBoth || locked || pendingEdit) return;
    beforeInspect.current = alpha;
    setOverview(false);
    activateCheck(null);
    openTool(null);
    setGroup(1);
    setAlpha({ source0: 100, source1: 100, focus: 100, crown: 100 });
    setShowCrown(true);
    setShowInner(false);
    setInspectBoth(true);
    setView({ id: 10 });
  };
  const chooseGroup = (i: number) => {
    if (locked || (i === 0 && direct) || (i === 1 && !crownBuffers)) return;
    setReviewOpen(false);
    setLayerOptions(false);
    setMarginExtras(false);
    setOverview(false);
    activateCheck(null);
    if (alignedJaws) setAlpha(a=>({...a,['source'+oppositeIndex]:0,['source'+(1-oppositeIndex)]:100}));
    setGroup(i);
    openTool(i === 0 && selected ? 'margin' : i === 1 ? 'sculpt' : null);
    if (i === 1) enterCrownView();
    else if (selected) setView({ id: 9 });
  };
  const saveActiveCrown = async () => {
    const client = clientRef.current;
    if (!client || !crownBuffers || locked || pendingEdit) return;
    setSavingCrown(true);
    setError(null);
    try {
      const data = await client.call<Uint8Array>('save_crown_draft');
      const id = draftId.current ?? fileInfo?.caseId ?? crypto.randomUUID();
      const saved = Date.now();
      const registration=pairedCrown && registered ? {
        history:await client.call<Uint8Array>('case_history'),
        source:await snapshotPair(registered),
      }:undefined;
      await storeCrown({id, data, saved, plan, tooth, workingSide, registration});
      setDrafts(rows=>[{id,tooth,saved,paired:!!registration},...rows.filter(row=>row.id!==id)]);
      draftId.current = id;
      setSavedVersion(crownBuffers.positions);
      showOverview();
    } catch (e) {
      setError('本机草稿保存失败，当前牙冠仍保留在页面中。请检查浏览器存储或下载模型。' + String(e));
    } finally {setSavingCrown(false);}
  };
  const manageDraft = async (id:string, remove=false) => {
    const client = clientRef.current;
    if (!client || locked) return;
    setError(null);
    try {
      if (remove) {
        if (!window.confirm('从此浏览器删除这份草稿及关联的本机病例数据？此操作无法撤销。')) return;
        setSavingCrown(true);
        await forgetCrown(id);
        if (draftId.current===id) {draftId.current=null; setSavedVersion(null);}
        setDrafts(prev=>prev.filter(item=>item.id!==id));
        return;
      }
      if (mesh && !window.confirm('打开草稿将替换当前会话。未保存的编辑将丢失，是否继续？')) return;
      setSavingCrown(true);
      const row = await readCrown(id);
      if (!row) throw Error('未找到本机草稿，请刷新页面');
      if(row.registration){
        const {source}=row.registration;
        if(source.tooth && source.tooth!==row.tooth)throw Error('草稿与原病例牙位不一致');
        switchImportMode('crown');
        setDraftMode('crown');
        toothRef.current=row.tooth;
        setDraftTooth(row.tooth);
        setTooth(row.tooth);
        setPlan(row.plan);
        setDraft(row.plan);
        paramsRef.current={plan:row.plan,gridStep};
        setWorkingSide(row.workingSide);
        setPendingCase({images:[]});
        setFiles([]);
        setExample(false);
        setInspectBoth(false);
        setMarginEditMode(false);
        setShowInner(false);
        setCrownXray(false);
        setToolsOpen(window.innerWidth>760);
        setGroup(1);
        setPage('editor');
        showPrinting(false);
        await handleFile(source.scans[0],[source.scans[1]],false,row);
        return;
      }
      const res = await client.call<EditOpenResult>('restore_crown_draft',{data:row.data});
      switchImportMode('crown');
      invalidateSculpt();
      resetTask9State();
      setPairedCrown(false);
      setDraftMode('crown');
      setEditMultiSource(false);
      setInspectBoth(false);
      setSampleActive(false);
      setSourceNames([]);
      setAwaitingPick(false);
      awaitingPickRef.current=false;
      setCaseRef(undefined);
      setTooth(row.tooth);
      toothRef.current=row.tooth;
      setDraftTooth(row.tooth);
      setPlan(row.plan);
      setDraft(row.plan);
      paramsRef.current={plan:row.plan,gridStep};
      setWorkingSide(row.workingSide);
      setFileInfo({caseId:id,opened:Date.now(),name:row.tooth+' 号牙冠 · 本机草稿',size:row.data.byteLength,format:'aibo',elapsedMs:0});
      setSources([{vertexCount:res.vertexCount,triangleCount:res.triangleCount,bounds:res.bounds}]);
      setAlpha({crown:100});
      setShowCrown(true);
      setShowInner(false);
      setCrownXray(false);
      setLayerOpen(window.innerWidth>760);
      setToolsOpen(window.innerWidth>760);
      setFiles([]);
      setExample(false);
      setGroup(1);
      setTool('sculpt');
      setBrushKind('add');
      setSculptMode(true);
      applyEditOpen(res);
      draftId.current=id;
      setSavedVersion(res.positions);
      showPrinting(false);
      setPage('editor');
    } catch (e) {setError(String(e));}
    finally {setSavingCrown(false);}
  };
  const showOverview = () => {
    if (locked) return;
    openTool(null);
    activateCheck(null);
    setOverview(true);
    setShowCrown(true);
    setShowInner(false);
    setCrownXray(false);
    setAlpha({crown:100});
    setView({id:models.layers.length ? 11 : alignedJaws ? 10 : direct ? 9 : 8});
    setToolsOpen(window.innerWidth > 760);
    setLayerOpen(window.innerWidth > 760);
  };
  const editRequirements = (modelTab:boolean, returnToDetails:boolean) => {
    setDetailsOpen(returnToDetails);
    showPrinting(modelTab);
    leavePair();
    setFiles([]);
    setExample(false);
    setDraftMode(importMode);
    setDraftTooth(tooth);
    setDraft(plan);
    setError(null);
    setWide(false);
    setPage('setup');
  };
  const settings = () => editRequirements(false,false);
  const leaveSetup = () => {
    showPrinting(false);
    setView({ id: overview && models.layers.length ? 11 : overview && alignedJaws ? 10 : selected || crownBuffers ? 9 : 8 });
    setPage('editor');
    setError(null);
    setFiles([]);
  };
  const openTool = (next: Tool | null, analyzeOnEntry = true) => {
    if (locked) return;
    setDetailsOpen(false);
    if(next==='anatomy')activateCheck(null);
    setCrownEditStatus(null);
    leavePair();
    setError(prev => prev === '请先应用或退出当前编辑，再进行咬合检测。' ? null : prev);
    if (next !== 'channel') resetChannel();
    if (next !== 'transform' && transformPending) {
      setTransform(IDENTITY_TRANSFORM);
      setTransformStatus(null);
    }
    if (next !== 'sculpt') setSculptMode(false);
    if (next === 'deform') {
      setLocalDeform(true);
      setSculptMode(true);
    }
    if (next && ['axis', 'model', 'margin', 'sink'].includes(next)) {
      setOverview(false);
      setGroup(0);
    }
    if (
      next &&
      ['sculpt', 'shape', 'channel', 'deform', 'transform', 'slice', 'thickness', 'occlusion'].includes(
        next,
      )
    )
      setGroup(1);
    if (next !== 'model') setReconBrushMode(false);
    if (next !== 'axis') setFocusColors(null);
    if (group === 0 || next === 'export' || next === 'result' || next === 'transform' ||
        (next === 'channel' && detection !== 'slice') || (next && ['axis','margin','sink','model'].includes(next))) {
      activateCheck(next === 'model' && alignedJaws ? 'occlusion' : null);
    }
    if (next !== 'sink') setSinkApplied(null);
    setMarginEditMode(next === 'margin');
    if (next === 'sculpt' && !sculptMode) toggleSculptMode();
    if (next === 'model' && selected) setReconBrushMode(true);
    if (next === 'axis' && selected && analyzeOnEntry) void runAxisAnalyze();
    if (next === 'model' && alignedJaws) setAlpha(a=>({...a,['source'+oppositeIndex]:0}));
    if (next === 'export') setExportStatus(null);
    if (next === null && multiTooth && !selected) setView({ id: 8 });
    if (
      next &&
      ['sculpt', 'transform', 'thickness', 'slice', 'occlusion', 'deform', 'channel'].includes(next)
    ) {
      setShowCrown(true);
      setAlpha((p) => ({ ...p, crown: p.crown || 100 }));
    }
    if (next && next !== 'export' && next !== 'result' && (focus || crownBuffers)) {
      if (['model', 'axis', 'margin', 'sink'].includes(next)) {
        setAlpha((a) => ({ ...a, focus: 100 }));
        const sameRim = (tool === 'margin' || tool === 'sink') && (next === 'margin' || next === 'sink');
        if (!sameRim) setView({ id: next === 'margin' || next === 'sink' ? 9 : 6 });
      }
    }
    setTool(next);
    setWide(false);
    setToolsOpen(true);
    if (window.innerWidth <= 760) setLayerOpen(false);
  };
  const applyPlan = async () => {
    if (!draftTooth || !clientRef.current || locked) return;
    let pendingFiles = files;
    const recalc = draftTooth !== tooth || crownGeometryKey(draft) !== crownGeometryKey(plan);
    const grooveChanged = !recalc && calculationKey(draft) !== calculationKey(plan);
    if (!changingFile && isEditing && draftMode !== importMode) {
      inputRef.current?.click();
      return;
    }
    // Imported restorations have no generative template. Updating their
    // records must not open a replacement mesh, invalidate undo, or refit.
    if(!changingFile && isEditing && direct){
      if(registered?.tooth && registered.tooth!==draftTooth){
        setError('已绑定病例牙位，请先选择对应的病例文件夹');
        return;
      }
      if(lining && (draft.minimum!==plan.minimum || draft.edge!==plan.edge)){
        setEditBusy(true);
        try{
          await clientRef.current.call('case_targets',{minimum:+draft.minimum,edge:+draft.edge});
          setEditCrown(prev=>prev?{...prev,referenceKey:{}}:null);
        }catch(e){setError(String(e));return}
        finally{setEditBusy(false)}
      }
      if(draft!==plan || draftTooth!==tooth)setSavedVersion(null);
      setHeatThreshold(+draft.minimum);
      setPlan(draft);
      setTooth(draftTooth);
      toothRef.current=draftTooth;
      paramsRef.current={plan:draft,gridStep};
      leaveSetup();
      return;
    }
    const refit=!changingFile && recalc && !!design && !direct && tooth===draftTooth &&
      designTooth===tooth && !!marginPoints;
    if (
      !refit && (changingFile || recalc) &&
      isEditing &&
      (sculptSteps || crownOverride || protectedCount || appliedCount || reconSteps || shape !== DEFAULT_SHAPE) &&
      !window.confirm('更换模型或重新生成可能清除当前牙冠编辑及保护区，确定继续？')
    )
      return;
    if (useDemo) {
      setLoadingExample(true);
      try {
        const pair = await clientRef.current.call<ArrayBuffer[]>('demo_arch', { tooth: draftTooth });
        pendingFiles = pair.map(
          (buf, i) => new File([buf], (i ? 'mouth-lower-' : 'mouth-upper-') + draftTooth + '.ply'),
        );
      } catch (err) {
        setError(String(err));
        return;
      } finally {
        setLoadingExample(false);
      }
    }
    if (refit) {
      // Commit the new prescription only if the matching crown was built.
      leaveSetup();
      await runDesign(draft, false, true);
      return;
    }
    if (!changingFile && grooveChanged && design && !direct) {
      // Check the actual committed crown, including sculpting and topology edits.
      // Until this succeeds the original ticket, models and undo stack stay active.
      const client = clientRef.current;
      setGrooveBusy(true);
      setError(null);
      try {
        const manufacturingReport = await client.call<string>('update_groove', { tooth, plan: draft });
        if (clientRef.current !== client) return;
        setDesign(previous => previous && { ...previous, manufacturingReport });
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
        return;
      } finally {
        setGrooveBusy(false);
      }
    }
    if (importMode !== draftMode) switchImportMode(draftMode);
    const updateModels = !!crownBuffers && !changingFile && !recalc &&
      (grooveChanged || (['model','base','range','die','wall'] as const).some(k => draft[k] !== plan[k]));
    setPlan(draft);
    setTooth(draftTooth);
    toothRef.current = draftTooth;
    paramsRef.current = {plan: draft, gridStep};
    leaveSetup();
    if (updateModels && multiTooth && !pendingEdit) showOverview();
    setExample(false);
    setInspectBoth(false);
    resetChannel();
    if (changingFile) {
      setMesh(null);
      setDesign(null);
      setDesignTooth(null);
      setMarginPoints(null);
      setMarginMeta(null);
      setSeed(null);
      setAxis(null);
      setAlpha({});
      setShowCrown(true);
      setShowInner(false);
      setCrownXray(false);
      setView({ id: 8 });
      // 自带单冠文件采用牙库坐标，咬合面朝 +Z。导入病例按牙号所属颌取景。
      setWorkingSide(pendingFiles[0] === demoCrownFile.current || !isUpperFdi(draftTooth) ? 1 : -1);
      setLayerOpen(window.innerWidth > 760);
      setToolsOpen(window.innerWidth > 760);
      setTool(null);
      setGroup(draftMode === 'crown' ? 1 : 0);
      setSourceNames([]);
      void handleFile(pendingFiles[0], pendingFiles.slice(1), useDemo);
    } else if (recalc && !direct && mesh) {
      activateCheck(null);
      setOverview(false);
      if (tooth !== draftTooth) {
        setAlpha({});
        startPickTarget();
        setDentition(null);
        void locateTarget(mesh, sources, false);
      } else if (marginPoints) {
        setDesign(null);
        setDesignTooth(null);
        invalidateSculpt();
        setSculptMode(false);
        setGroup(0);
        openTool('margin');
        setView({ id: 9 });
      }
    }
  };
  useEffect(() => {
    if (!demoStage || !coreVersion || locked) return;
    if (error || marginStatus || awaitingPick) {
      setDemoStage(null);
      return;
    }
    if (demoStage === 'load') {
      if (!showSetup || !useDemo || draftTooth !== exampleTooth || files.length) {
        setDemoStage(null);
        return;
      }
      setDemoStage('generate');
      void applyPlan();
    } else if (demoStage === 'generate' && sampleActive && !showSetup && !designDisabled && tooth === exampleTooth) {
      setDemoStage('running');
      void runDesign(undefined,demoName !== 'models').finally(() => setDemoStage(null));
    }
  }, [demoStage,coreVersion,locked,error,marginStatus,awaitingPick,showSetup,useDemo,
      draftTooth,files.length,sampleActive,designDisabled,tooth]);

  const inOverview = overview && !inspectBoth;
  // Match the operator's X/N key order without changing the imported mesh ranges.
  const layerOrder = alignedJaws && zCenters[1] > zCenters[0] ? [1,0] : sources.map((_,i)=>i);
  const hasDesign = !!design;
  const pendingModels = designBusy && !hasDesign ? buildingModels : undefined;
  const canBuildArch = multiTooth && !direct && !crownBuffers && !hasDesign && !pendingModels &&
    caseFiles.length > 0 && caseFiles.length === sources.length && caseFiles.length <= 2;
  const needsPrintTarget = plan.range !== '全颌' && !marginPoints && !(selected && toothRegion);
  const canPrintNow = canBuildArch && !locked && !pendingEdit && !needsPrintTarget && !adjustArch;
  const archOnly = !!adjustArch && canBuildArch;
  const targetPoint = useMemo(() => {
    if (!mesh || !multiTooth) return;
    if (direct) return pairedCrown ? centerOfMargin(registeredMargin??null) ?? editPivot ?? undefined : undefined;
    if ((hasDesign || pendingModels || archOnly) && selected) {
      // A raw local print only needs the clicked crop centre. Never reuse
      // this as a preparation margin or for a die or socket.
      return centerOfMargin(marginPoints) ?? (archOnly ? toothRegion?.pick : undefined);
    }
  }, [mesh, multiTooth, direct, pairedCrown, registeredMargin, editPivot, hasDesign, pendingModels, selected, marginPoints, archOnly, toothRegion]);
  // Compare the actual positions, including reset/undo after the undo stack
  // has been truncated. A crown-only edit must not change the preparation.
  const prep = useMemo(() => {
    if (!mesh || (!targetPoint && !archOnly) || direct || !focus || !selected || focus.positions === originalFocus.current) return;
    try {
      return preparationSync(mesh, focus, selected.component, patchFaces, sources, originalFocus.current ?? undefined);
    } catch (e) {
      return '无法同步预备体修整，已暂停牙模生成。' + (e instanceof Error ? e.message : String(e));
    }
  }, [mesh, targetPoint, direct, focus, selected, patchFaces, sources, archOnly]);
  const models = useCaseModels(caseFiles, sources, tooth, archOnly ? {...plan,die:'一体代型'} : pendingModels ?? plan, sampleActive, targetPoint,
    direct ? registeredMargin??null : marginPoints, prep, crownBuffers, inOverview || tool === 'export' || tool === 'result' || !!adjustArch,
    direct ? registeredAxis??null : axis, !!pendingModels, archOnly, caseImages, registered?.segments);
  // Only the assembly hides duplicate scans by default. Editing, contact
  // analysis and jaw motion retain their existing original-mesh inputs.
  const assembly = inOverview && !detection;
  const failedPrint = models.parts.some(({job}) => !!job.error);
  const pendingPrint = models.parts.filter(({job}) => !job.valid && !job.error);
  useEffect(() => {
    if (assembly && failedPrint) {
      setLayerOpen(true);
      setReviewOpen(true);
    }
  }, [assembly, failedPrint]);
  // Showing a separate die hides the matching arch. If the next revision
  // only has a validated arch, clear that exclusive selection once, without
  // overriding later opacity edits or affecting the opposing jaw.
  const soloArch = models.parts.find(p => p.arch === models.arch)?.job.valid;
  useEffect(() => {
    if (!soloArch || soloArch.die) return;
    const jaw = printKey(models.arch), insert = dieKey(models.arch);
    setAlpha(prev => {
      if (prev[jaw] !== 0 || !(prev[insert] > 0)) return prev;
      const next = { ...prev, [jaw]: 100 };
      delete next[insert];
      return next;
    });
  }, [soloArch, models.arch]);
  const visibleAlpha = useMemo(() => {
    const defaults: Record<string,number> = {minimum:80};
    if (!assembly) return {...defaults,...alpha};
    for (const { arch, index, job } of models.parts) {
      if (!job.valid) continue;
      defaults['source'+index] = 0;
      if (arch === models.arch) defaults.focus = 0;
      if (plan.die === '额外代型') defaults[dieKey(arch)] = 0;
    }
    return { ...defaults, ...alpha };
  }, [alpha, assembly, models.layers, models.arch, plan.die]);
  const showModels = () => {
    if (!requestExit()) return;
    setView({id:11, animate:true});
  };
  // The same shortcuts are used by the eye controls and the keyboard. File
  // order varies by scanner so the upper/lower shortcuts follow registration.
  const shortcutFor = (key:string) => {
    if (key === 'focus') return 'F';
    if (alignedJaws && (key === 'source0' || key === 'source1')) {
      return key === 'source' + (zCenters[0]>zCenters[1] ? 0 : 1) ? 'X' : 'N';
    }
  };
  useEffect(() => {
    if (showSetup || detailsOpen || wide || !layerOpen || inspectBoth) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey || e.repeat ||
          e.isComposing || marginStroke.current || document.querySelector('dialog[open]') ||
          (e.target instanceof HTMLElement && e.target.closest('input, select, textarea, [contenteditable]'))) return;
      const key = e.key.toUpperCase();
      if (key !== 'X' && key !== 'N' && key !== 'F') return;
      const eye = document.querySelector<HTMLButtonElement>('.scan-layers button[aria-keyshortcuts="'+key+'"]');
      if (eye) { e.preventDefault(); eye.click(); }
    };
    window.addEventListener('keydown',onKey);
    return () => window.removeEventListener('keydown',onKey);
  }, [showSetup,detailsOpen,wide,layerOpen,inspectBoth]);
  const row = (
    key: string,
    label: string,
    icon: 'tooth' | 'layers' | 'arch' | 'cube',
    initial = 100,
  ) => {
    const v =
      (key === 'inner' && !showInner) || (key === 'crown' && !showCrown) ? 0 : (visibleAlpha[key] ?? initial);
    return (
      <Layer
        key={key}
        shortcut={shortcutFor(key)}
        kind={key}
        icon={icon}
        label={label}
        value={v}
        onChange={(n) => {
          if (key === 'inner') setShowInner(n > 0);
          if (key === 'crown') {
            setShowCrown(n > 0);
            setCrownXray(n < 100);
          }
          setAlpha((prev) => {
            const next = { ...prev, [key]: n };
            if (n && plan.die === '额外代型') {
              if (key === dieKey(models.arch)) next[printKey(models.arch)] = 0;
              if (key === printKey(models.arch)) next[dieKey(models.arch)] = 0;
            }
            return next;
          });
        }}
      />
    );
  };
  const blocked = !!crownBuffers && !(editCrown?.closed ?? crownOverride?.closed ?? design?.crownClosed);
  // Keep the panel, saved filename and JSON ticket on the same fit revision.
  const review = crownReview && models.warnings.length
    ? {...crownReview, issues:[...crownReview.issues,...models.warnings]} : crownReview;
  const needsContactReview = !!crownBuffers && (!review || !!review.issues.length);
  const rimBlocked=!!(sculptSteps||crownOverride||protectedCount||appliedCount||!shapeIsDefault);
  const currentRim=rimChoice && rimChoice.positions===design?.crown.positions &&
    rimChoice.revision===review?.revision ? rimChoice:undefined;
  const previousRim=rimHistory?.positions===design?.crown.positions&&plan===rimHistory?.plan?rimHistory:undefined;
  const assemblyReport=models.fit?.report;
  const dieIssue=models.parts.find(item=>item.arch===models.arch)?.job.valid?.report.dieError;
  const runRim=async (maxTiltDeg:number,direction?:number[],restore=false)=>{
    const client=clientRef.current;
    if(!client||!design||locked||pendingEdit||rimBlocked||!review?.complete)return;
    const {revision}=review;
    const key={positions:design.crown.positions,revision,maxTiltDeg};
    const input={tooth,plan,gridStep,revision};
    setAxisBusy(true);
    setSculptMode(false);
    setRimChoice({...key,status:restore?'恢复原冠并核对全部顶点…':direction?'重建内外冠并检查两侧就位净余量…':'正在对比就位方向与边缘悬突…'});
    try{
      if(!direction&&!restore){
        const proposal=await client.call<RimSuggestion>('suggest_rim_axis',{...input,maxTiltDeg});
        if(clientRef.current===client)setRimChoice({...key,proposal});
        return;
      }
      if(restore&&!previousRim)return;
      const res=restore?await client.place<DesignGenResult>({resetFirst:true},()=>{},undefined,previousRim!.previous)
        :await client.call<DesignGenResult>('apply_rim_axis',{...input,axis:direction});
      if(clientRef.current!==client)return;
      setRimHistory(restore?undefined:{previous:design,positions:res.crown.positions,plan,
        jaw:assemblyReport?.jaw.volume,die:assemblyReport?.die?.volume,rim:review.shadow?.rim??null});
      invalidateSculpt();
      resetTransformState();
      setCrownMask(null);
      setCrownXray(false);
      setFitView(null);
      setDesign(res);
      fixedInsertion.current = true;
      setAxis(res.axis);
      setWorkingSide(res.axis[2]<0?-1:1);
      setMarginMeta(m=>m?{...m,axis:res.axis}:m);
      setMarginPoints(res.marginPoints);
      setComparison(undefined);
      setAxisStatus(null);
      setAxisInfo(null);
      setFocusColors(null);
      setHeat(null);
      setHeatStatus(null);
      setSliceSegments(null);
      setSliceStatus(null);
      setCrownEditStatus(null);
      setRimChoice(undefined);
      setError(null);
      activateCheck(null);
      setShowCrown(true);
      setAlpha(a=>({...a,crown:100}));
      setMotionView(undefined);
      setShadowView(true);
    }catch(e){
      if(clientRef.current===client){
        const status=e instanceof Error?e.message:String(e);
        if(restore)setError(status);
        setRimChoice({...key,status});
      }
    }finally{if(clientRef.current===client)setAxisBusy(false)}
  };
  const distances = !crownBuffers?undefined:review?
    (review.flanks?.length?'局部估计 · ':'')+'近中 '+flankDistance(review,'mesial')+' · 远中 '+flankDistance(review,'distal')
      +(review.antagonist!=null?' · 对颌三维 '+mm(review.antagonist):'')
    :reviewError||'当前网格尚未复核';
  const contactSummary=distances&&review?.issues.length?distances+'。待复核 · '+review.issues.join('、'):distances;
  const modelCheck = design && selected ? modelReview(plan, tooth, selected, dentition?.teeth ?? []) : undefined;
  const downloadTicket=()=>exportPlan(plan,tooth,contactSummary,review?reviewTicket(review):undefined,
    {单冠: design?.manufacturingReport, 配套牙模: modelCheck, 装配测距: design?.contactReport,
      打印模型: models.issue || models.ticket});
  const currentSide=detection==='contacts'?review?.[contactSide]:null;
  const currentFlank=detection==='contacts'?design?.flankFaces?.[contactSide==='mesial'?0:1]:undefined;
  const neighborColors=useMemo(()=>contactOverlay(currentSide??null,+plan.proximal),[currentSide,plan.proximal]);
  const fitVisible=tool==='sculpt'&&!detection&&(!direct||pairedCrown)&&!maskMode&&!inOverview && toolsOpen && !wide;
  const fitMap=useMemo(()=>{
    if(tool==='export'&&!detection&&motionView&&crownReview?.paths){
      const path=crownReview.paths.find(p=>p.motion===motionView);
      if(path && path.values.length*3===crownBuffers?.positions.length)return motionOverlay(path.values);
    }
    if(tool==='export'&&!detection&&shadowView&&crownReview?.shadowValues&&crownBuffers)
      return shadowOverlay(crownReview.shadowValues,crownBuffers.positions,crownReview.shadow?.point);
    return fitVisible && fitExpanded ? fitOverlay(fitView,crownReview,contactDraft,currentComparison?.move):null;
  },[tool,detection,shadowView,motionView,crownBuffers,fitVisible,fitExpanded,fitView,crownReview,contactDraft,currentComparison]);
  const features=design && crownBuffers?.indices.length===design.crown.indices.length?
    design.features??[]:[];
  const featureColors=useMemo(()=>{
    const mark=features[featureIndex];
    if(tool!=='anatomy'||!mark||!crownBuffers||detection)return null;
    const p=crownBuffers.positions, k=mark.vertex*3;
    const colors=new Float32Array(p.length);
    for(let i=0;i<p.length;i+=3) {
      const d=Math.hypot(p[i]-p[k],p[i+1]-p[k+1],p[i+2]-p[k+2]);
      colors.set(d<0.45?[0.04,0.42,1]:[1,0.95,0.8],i);
    }
    return colors;
  },[tool,features,featureIndex,crownBuffers,detection]);
  const trimView = !overview && group === 0 && tool !== 'result' && tool !== 'export' && !inspectBoth;
  const needTarget = !selected && group === 0;
  const caseName = sampleActive ? '双颌示例 · ' + tooth : fileInfo?.name || tooth+' 号牙';
  const editing = !showSetup && !inOverview && (!!selected || !!crownBuffers) && !inspectBoth;
  const captureEdit = () => {
    const imported=editCrown && keepMesh(editCrown);
    const override=crownOverride && keepMesh(crownOverride);
    const generated=design && !override ? {...design,crown:keepMesh(design.crown)} : design;
    const crown=imported ?? override ?? generated?.crown ?? null;
    const version=(v?:Float32Array|null)=>v===crownBuffers?.positions ? crown?.positions : v;
    return {
      crown,imported,override,generated,mask:crownMask,plan,shape,designTooth,appliedCount,
      editCanUndo,sculptSteps,workingSide,editPivot,focus,reconSteps,reconCanUndo,seed,
      marginPoints,marginMeta,marginHistory,axis,fixed:fixedInsertion.current,
      generatedBefore:generatedForSelection.current,saved:version(savedVersion),redo:version(redoVersion),
      rimHistory:rimHistory && {...rimHistory,positions:version(rimHistory.positions)!},
      comparison:comparison && {...comparison,positions:version(comparison.positions)!},
      sinkApplied,sinkLocal,sinkCenter,sinkDepth,sinkExpansion,channelRadius,channelHeight,
    };
  };
  const editStart=useRef<ReturnType<typeof captureEdit>|null>(null);
  // Wait for automatic segmentation, then take exactly one checkpoint, not
  // one per tool change, camera move, mask read or brush sample.
  const sessionKind=!overview && !showSetup && !pickBusy &&
    (group===0 ? !!selected : !!crownBuffers) ? group : null;
  useLayoutEffect(()=>{
    const client=clientRef.current;
    if (sessionKind===null || !client) return;
    const start=editStart.current=captureEdit();
    void client.beginEdit().catch(err=>{
      if (editStart.current===start) setError('建立编辑恢复点失败，请先保存。'+String(err));
    });
    return ()=>{
      editStart.current=null;
      setExitOpen(false);
      void client.finishEdit(false).catch(()=>{ /* The case worker may already be disposed. */ });
    };
  },[sessionKind,selected,fileInfo?.caseId,tooth]);

  const hasChanges=()=>{
    const start=editStart.current;
    if (!start) return false;
    if (pendingEdit || !sameShape(shape,start.shape) ||
        plan.proximal!==start.plan.proximal || plan.occlusal!==start.plan.occlusal ||
        !sameValues(axis,start.axis,1e-7) || !sameValues(marginPoints,start.marginPoints) ||
        !sameMesh(focus,start.focus) || !sameMesh(crownBuffers,start.crown) ||
        !sameMask(crownMask,start.mask)) return true;
    if (trimView && axis && !sameValues(axisDraft,axis,1e-7)) return true;
    if (tool==='sink') return sinkLocal!==start.sinkLocal || sinkCenter!==start.sinkCenter ||
      sinkDepth!==start.sinkDepth || sinkExpansion!==start.sinkExpansion;
    return tool==='channel' && (!!channelCenter || channelTilt.some(v=>v!==0) ||
      channelRadius!==start.channelRadius || channelHeight!==start.channelHeight);
  };
  // Tab close/refresh can only use the browser's own confirmation. Compare
  // geometry at navigation time, never during a stroke or render.
  const hasChangesRef=useRef(hasChanges);
  useLayoutEffect(()=>{hasChangesRef.current=hasChanges});
  useEffect(()=>{
    if (sessionKind===null) return;
    const warn=(event:BeforeUnloadEvent)=>{
      if (!hasChangesRef.current()) return;
      event.preventDefault();
      event.returnValue=true;
    };
    window.addEventListener('beforeunload',warn);
    return ()=>window.removeEventListener('beforeunload',warn);
  },[sessionKind]);
  const requestExit=()=>{
    if (locked) return false;
    if (hasChanges()) {
      setExitError(undefined);
      setExitOpen(true);
      return false;
    }
    showOverview();
    return true;
  };
  const abandonEdit=async()=>{
    const start=editStart.current, client=clientRef.current;
    if (locked || !start || !client) return;
    setExitBusy(true);
    try {
      await client.finishEdit(true);
      if (editStart.current!==start) return;
      invalidateSculpt();
      marginVersionRef.current++;
      designTokenRef.current++;
      surveySeq.current++;
      fixedInsertion.current=start.fixed;
      generatedForSelection.current=start.generatedBefore;
      marginPointsRef.current=start.marginPoints;
      setMarginPoints(start.marginPoints);
      setMarginMeta(start.marginMeta);
      setMarginHistory(start.marginHistory);
      setSinkApplied(start.sinkApplied);
      setSinkLocal(start.sinkLocal);
      setSinkCenter(start.sinkCenter);
      setSinkDepth(start.sinkDepth);
      setSinkExpansion(start.sinkExpansion);
      setChannelRadius(start.channelRadius);
      setChannelHeight(start.channelHeight);
      setAxis(start.axis);
      if (start.axis) setAxisDraft([start.axis[0],start.axis[1],start.axis[2]]);
      setSeed(start.seed);
      setFocus(start.focus);
      setReconSteps(start.reconSteps);
      setReconCanUndo(start.reconCanUndo);
      setWorkingSide(start.workingSide);
      setPlan(start.plan);
      setContactDraft({proximal:start.plan.proximal,occlusal:start.plan.occlusal});
      setShape(start.shape);
      setShapeDraft(start.shape);
      resetTransformState();
      setAppliedCount(start.appliedCount);
      setDesign(start.generated);
      setDesignTooth(start.designTooth);
      setCrownOverride(start.override);
      setEditCrown(start.imported);
      setEditPivot(start.editPivot);
      setEditCanUndo(start.editCanUndo);
      setSculptSteps(start.sculptSteps);
      setCrownMask(start.mask);
      setSavedVersion(start.saved??null);
      setRedoVersion(start.redo??undefined);
      setRimHistory(start.rimHistory);
      setComparison(start.comparison);
      setRimChoice(undefined);
      setRimPreview(null);
      setHeat(null);
      setAxisInfo(null);
      setFocusColors(null);
      setSliceSegments(null);
      setAxisStatus(null);
      setShapeStatus(null);
      setMarginStatus(null);
      setSinkStatus(null);
      setDesignStatus(null);
      setReconStatus(null);
      setError(null);
      recheck(n=>n+1);
      setExitOpen(false);
      showOverview();
    } catch (err) {
      setExitError('恢复失败，已留在编辑页。'+String(err));
    } finally { setExitBusy(false); }
  };
  const exitDialog=exitOpen && <ExitEditDialog cancel={()=>setExitOpen(false)}
    confirm={()=>void abandonEdit()} busy={exitBusy} error={exitError}/>;
  const currentCase = fileInfo && {id:fileInfo.caseId, name:caseName, opened:fileInfo.opened, tooth,
    status:!crownBuffers ? '待设计' : blocked || needsContactReview ? '待复核' : '本地设计'};
  const details = detailsOpen && !showSetup && !wide && !!mesh && !!currentCase;
  const caseHeader = !showSetup && (inOverview || details);
  const returnToImage = () => {
    if (details && tool !== 'export' && tool !== 'result') setDetailsOpen(false);
    else openTool(null);
  };
  const openCasePanel = (panel:'result'|'export') => {
    // The two panels belong to the assembly view. In the margin editor
    // opening them in place would leave the wrong save/exit controls active.
    if (details && !inOverview) showOverview();
    openTool(panel);
  };
  const currentHeat = heat && heat.prep === prepCheck &&
    (detection === heat.mode || (detection==='slice' && heat.mode==='occlusion')) &&
    heat.positions === measured && heat.threshold === threshold ? heat : null;
  const liveMap=live && live.request===liveRequest && live.positions===measured &&
    (detection==='contacts' ? !review&&!reviewError : !currentHeat&&!heatStatus) ? live : undefined;
  const previewGap=liveMap?.request.side==='occlusion' ? liveMap : undefined;
  const compactGaps = editing && group === 1 && toolsOpen && !wide;
  const useScale = compactGaps && !checkOptions && detection==='occlusion' && !prepCheck &&
    !occlusionIssue && !heatStatus && (previewGap ? previewGap.valid>0 : !currentHeat || currentHeat.count>0);
  const measuredGaps = previewGap?.values ?? currentHeat?.values;
  const mesial = crownReview?.mesial?.values, distal = crownReview?.distal?.values;
  const hasNeighbor = !!measuredGaps && (mesial?.length===measuredGaps.length || distal?.length===measuredGaps.length);
  const scaleMap = useMemo(()=>useScale && measuredGaps
    ? crownGapMap(measuredGaps,gapScale,mesial,distal) : null,[useScale,measuredGaps,gapScale,mesial,distal]);
  const gaps = useMemo(() => !useScale && currentHeat?.mode === 'occlusion' ?
    occlusionMap(currentHeat.values,currentHeat.threshold,nearOnly) : previewGap,[useScale,currentHeat,nearOnly,previewGap]);
  const occlusalSamples = gaps ? gaps.colors.length/3 -
    (prepCheck ? 0 : editCrown?.outerOffset ?? crownOverride?.outerOffset ?? design?.innerVertexCount ?? 0) : 0;
  const heatColors = gaps?.colors ?? currentHeat?.colors;
  const checkOcclusion = () => {
    if (locked) return;
    if (detection === 'occlusion') {
      activateCheck(null);
      if (inOverview && alignedJaws) {
        setView({id:10});
        setAlpha(a=>{
          const next = { ...a };
          delete next['source'+oppositeIndex];
          delete next.focus;
          return next;
        });
      }
      return;
    }
    if (tool === 'channel' || (tool === 'transform' && transformPending)) {
      setError('请先应用或退出当前编辑，再进行咬合检测。');
      return;
    }
    if (tool === 'transform') openTool(null);
    setError(null);
    const prep = trimView || !crownBuffers;
    if (prep) {
      // Inspect a preparation without turning a click into a model brush stroke.
      if (tool !== 'model' && tool !== 'margin') {
        openTool('model');
        setReconBrushMode(false);
      }
    } else if (inspectBoth || tool === 'export' || tool === 'result') {
      openTool(null);
      setGroup(1);
    }
    setDrawing(false);
    setNearOnly(false);
    setDetection('occlusion');
    setWide(false);
    if (window.innerWidth <= 760) setLayerOpen(false);
    else setToolsOpen(true);
    if (!occlusionIssue) {
      setShowCrown(!prep);
      setShowInner(false);
      setCrownXray(false);
      setAlpha(a => ({...a,focus:100,crown:100,['source'+oppositeIndex]:0}));
      setView({id:9});
    }
  };
  const readings = useMemo(() => scaleMap?{values:scaleMap.values,prep:false,checkFront:false}:
    fitMap?{values:fitMap.values,prep:false,checkFront:false}:
    liveMap?{values:liveMap.values,prep:false,checkFront:inOverview && multiTooth}:
    currentSide?{values:currentSide.values,prep:false,checkFront:inOverview && multiTooth}:currentHeat && currentHeat.positions === measured ?
    {values:currentHeat.values,prep:prepCheck,checkFront:inOverview && multiTooth} : null,
    [scaleMap,fitMap,liveMap,currentSide,currentHeat,measured,prepCheck,inOverview,multiTooth]);
  const sinkLine = useMemo(() => tool !== 'sink' ? null :
    appliedSink && sinkLayers[2] ? {points:appliedSink.after,applied:true} :
    preview && sinkLayers[1] ? {points:preview.points,applied:false} : null,
    [tool,appliedSink,sinkLayers,preview]);
  const mapLimit=currentHeat?.limit ?? (detection === 'thickness' ? Math.max(1,threshold*2) : Math.max(0.4,threshold));
  const nearLabel = threshold.toFixed(2);
  const updatingGaps = !gaps || (!previewGap && (heatBusy || geometryBusy));
  const gapDetails = !updatingGaps && gaps && <>
    <div className="gap-count">≤ {nearLabel} mm · {gaps.near.toLocaleString()} / {gaps.valid.toLocaleString()} 个测点</div>
    {occlusalSamples > 0 && <div className="gap-count">对颌 Z 轴投影 · 覆盖 {(100*gaps.valid/occlusalSamples).toFixed(1)}% · 无读数 {(occlusalSamples-gaps.valid).toLocaleString()} 点</div>}
    {nearOnly && gaps.near===0 ?
      <p className="hint">阈值内没有测点，切回“间隙分布”查看距离。</p> :
      <p className="hint">蓝色表示负间隙，白色为超出显示范围或无读数。悬停查看毫米值。</p>}
  </>;
  const occlusionSummary = occlusionIssue || heatStatus ? <div className="missing-pair">
    <p role="status">{occlusionIssue || heatStatus}</p>
    <a target="_blank" rel="noopener" href="?demo=occlusion">打开双颌咬合示例 ↗</a>
  </div> : !updatingGaps && gaps?.min === null ? <p role="status">未测得有效间隙，请检查对颌模型的位置及方向。</p> : <>
    <div className="gap-mode" role="group" aria-label="咬合显示范围">
      <button aria-pressed={!nearOnly} onClick={()=>setNearOnly(false)}>间隙分布</button>
      <button aria-pressed={nearOnly} onClick={()=>setNearOnly(true)}>仅看阈值内</button>
    </div>
    <div className="gap-readout" role="status">
      <span>{prepCheck ? '预备体' : tooth+' 号冠'} · {previewGap?'顶点预览':'最小间隙'}</span>
      <strong>{updatingGaps ? '更新中…' : mm(gaps?.min)}</strong>
    </div>
    <div className={'gap-palette'+(nearOnly?' near-only':'')} aria-hidden="true"/>
    <div className={'gap-ticks'+(nearOnly?' near-only':'')}>
      <span>−0.10</span><span>0</span><span>{nearLabel}</span>
      {!nearOnly && !updatingGaps && <span>{gaps?.limit.toFixed(2)}</span>}
    </div>
    {!compactGaps && gapDetails}
  </>;
  const inspectionPanel=useScale ? <CrownGapScale scale={gapScale} change={setGapScale}
      available={hasNeighbor} estimated={!!crownReview?.flanks?.length} updating={!scaleMap || heatBusy || geometryBusy}/>
    :detection==='contacts' ? <ContactPanel report={review} error={reviewError}
      preview={liveMap}
      showFlank={showFlank} toggleFlank={currentFlank?.length?()=>setShowFlank(!showFlank):undefined}
      side={contactSide} change={setContactSide} recheck={repeatReview} disabled={locked||!!pendingEdit}
      adapt={direct?undefined:()=>void applyLocalEdit()} status={crownEditStatus}/>
    :detection==='slice' ? <div className="inspect-body">
    <div className="section-tools">
      <button aria-pressed={drawing} onClick={()=>setDrawing(!drawing)}>
        <Icon name="edit" size={16}/> {drawing ? '取消画线' : '绘制剖面'}
      </button>
      <button onClick={()=>{setDrawnPlane(null);setDrawing(false);setSliceAxis('y');setSliceOffset(0)}}>
        <Icon name="reset" size={15}/>复位
      </button>
    </div>
    {drawing && <p className="hint">按住左键拖过牙冠绘制剖面线</p>}
    {sectionPlane && sliceSegments && <Profile plane={sectionPlane} prep={prepSegments} crown={sliceSegments}
      inner={sectionLayers?.inner} outer={sectionLayers?.outer} opposing={sectionLayers?.opposing}
      minimum={minimumSegments?.minimum} uncertain={minimumSegments?.uncertain}
      minimumVisible={visibleAlpha.minimum>0} onMeasure={setSectionMarks}/>}
    {alignedJaws && <label className="check"><input type="checkbox" checked={showSectionJaw}
      onChange={e=>setShowSectionJaw(e.target.checked)}/>显示局部对颌截线</label>}
    {minimum && visibleAlpha.minimum>0 && <p className="hint">灰线为最小厚度参考面。两点距离不区分内外，实际最薄处请复核厚度检测。</p>}
    {sliceBusy && <p className="hint">正在计算截线…</p>}
    {sliceStatus && <p className="warn-box">{sliceStatus}</p>}
    <details><summary>剖面方向与偏移</summary>
      <div className="mode-row">{(['x','y','z'] as const).map(a=>
        <button key={a} aria-pressed={!drawnPlane && a===sliceAxis} onClick={()=>{
          setDrawnPlane(null); setDrawing(false); setSliceAxis(a)
        }}>{a.toUpperCase()}</button>)}</div>
      <Stepper label="偏移" value={sliceOffset} min={-20} max={20} step={0.1} change={n=>{
        setDrawnPlane(null);setDrawing(false);setSliceOffset(n)
      }} />
    </details>
  </div> : <div className="inspect-body">
    {detection==='occlusion' ? occlusionSummary : <>
      <div className="map-label"><span>{tooth} 号单冠</span>
        <span>{heatBusy || geometryBusy ? '更新中…' : '悬停查看数值'}</span>
      </div>
      <div className="scale-bar thickness"/>
      {minimum && <p className="hint">设计下限 · 侧壁 {minimum.minWall.toFixed(2)} mm，咬合面 {minimum.minOcclusal.toFixed(2)} mm，颈缘 {minimum.marginThickness.toFixed(2)} mm</p>}
      {!liningKey && <p className="hint">缺少可靠的内外壁分区，无法建立最小厚度参考面。</p>}
      <div className="map-label"><span>0.00</span><span>{mapLimit.toFixed(2)} mm</span></div>
      {heatStatus && <p className="warn-box" data-testid="heat-status">{heatStatus}</p>}
    </>}
    {detection==='occlusion' && canPair && !prepCheck &&
      <button className="sim-start" disabled={locked || !!pendingEdit} onClick={showPair}>
        <Icon name="axis" size={16}/>动态咬合模拟<Icon name="next" size={14}/>
      </button>}
    {detection==='occlusion' && design && !occlusionIssue && !prepCheck && !inspectBoth && <>
      <div className="mode-row review-passes" aria-label="运动干涉调整轮次">
        {([1,3] as const).map(n=><button key={n} type="button" aria-pressed={dynamicPasses===n}
          disabled={locked} data-testid={'dynamic-passes-'+n} onClick={()=>setDynamicPasses(n)}>
          {n===1?'单轮 ≤ 0.35 mm':'精修 ≤ 3 轮 / 0.70 mm'}</button>)}
      </div>
      <button className="line-action" data-testid="adapt-dynamic" onClick={()=>void applyDynamic()}
        disabled={locked || !!pendingEdit || guidance.lift!==0 || !!heatStatus}>
        按模拟运动减干涉</button>
      <small>模拟引导角 {guidance.angle}°{guidance.reverse?' · 已反向':''}。
        {guidance.lift!==0?'请先在动态咬合中将抬高复位为 0。':'调整时暂停笔刷，可撤销。请复核运动轨迹与壁厚。'}</small>
      {crownEditStatus && <p role="status" data-testid="dynamic-status">{crownEditStatus}</p>}
      {crownOverride?.canUndo && <button className="line-action" disabled={locked || !!pendingEdit}
        onClick={()=>void undoCrownEdit()}>撤销上次冠编辑</button>}
    </>}
    {!(detection==='occlusion' && occlusionIssue) &&
    <details><summary>检测阈值与统计</summary>
      {detection==='occlusion' && compactGaps && gapDetails}
      <Stepper label="阈值" test="heat-threshold" min={detection==='thickness'?0.05:0.01}
        max={detection==='thickness'?5:2} value={threshold}
        change={detection==='thickness'?setHeatThreshold:setOcclusionThreshold}/>
      {currentHeat && <dl className="stats" data-testid="heat-stats">
        <div><dt>低于阈值的面积</dt><dd>{(currentHeat.belowRatio*100).toFixed(2)}%</dd></div>
        <div><dt>有效点数</dt><dd>{currentHeat.count.toLocaleString()}</dd></div>
        {!!currentHeat.count && <div><dt>最小值</dt><dd>{currentHeat.min.toFixed(3)} mm</dd></div>}
      </dl>}
      <button className="line-action" onClick={()=>recheck(n=>n+1)}>重新检测</button>
    </details>}
  </div>;
  const chooseBrush = (kind: typeof sculptKind) => {
    if (locked) return;
    setBrushKind(kind);
    if (maskOperation(brushMode[kind])) {
      activateCheck(null);
      setMaskVisible(true);
    }
    setSculptStatus(null);
    if (!sculptMode) toggleSculptMode();
  };
  const changeMask = (op: 'clear' | 'invert' | 'soften' | 'undo') => {
    if (locked || !crownBuffers) return;
    if (op !== 'clear') {
      activateCheck(null);
      setMaskVisible(true);
    }
    sculptQueueRef.current.push({kind:'mask', op});
    void drainSculptQueue();
  };
  const brushSettingsButton = (editCrown || design) && <>
    {tool==='sculpt' && editCrown && !editCrown.outerOffset && <details className="lining-warning">
      <summary aria-label="未识别内冠分区" title="未识别内冠分区，请避开内壁和颈缘，编辑后复核壁厚。">!</summary>
      <span>未识别内冠分区，请避开内壁和颈缘，编辑后复核壁厚。</span>
    </details>}
    <button type="button" aria-label={tool==='sculpt'?'笔刷设置与保护':'高级调整'}
      title={tool==='sculpt'?'笔刷设置、区域保护与高级调整':'高级调整'} data-testid="brush-settings"
      aria-expanded={brushOptions} className="brush-settings-toggle"
      disabled={strokeActive} onClick={()=>setBrushOptions(v=>!v)}><Icon name="sliders" size={16}/></button>
  </>;
  const historyTools = tool === 'margin' || tool === 'sink' ? marginActions :
    tool === 'model' ? <div className="margin-actions">
      <button aria-label="撤销模型编辑" disabled={!reconCanUndo || locked} onClick={()=>void reconOp('undo')}><Icon name="undo"/></button>
      <button aria-label="重置模型" disabled={!reconCanUndo || locked} onClick={()=>void reconOp('reset')}><Icon name="reset"/></button>
    </div> : tool === 'sculpt' && maskMode ? <div className="margin-actions">
      {brushSettingsButton}
      <button data-testid="mask-undo" aria-label="撤销区域保护" title="撤销区域保护" disabled={locked}
        onClick={()=>changeMask('undo')}><Icon name="undo"/></button>
      <button data-testid="mask-clear" aria-label="清空区域保护" title="清空区域保护" disabled={locked || !protectedCount}
        onClick={()=>changeMask('clear')}><Icon name="reset"/></button>
    </div> : group === 1 ? <div className="margin-actions">
      {brushSettingsButton}
      <button data-testid="sculpt-undo" aria-label="撤销冠编辑" title="撤销冠编辑" disabled={locked || !(direct ? editCanUndo : crownOverride?.canUndo || sculptSteps)}
        onClick={()=>crownOverride ? void undoCrownEdit() : void sculptOp('undo')}><Icon name="undo"/></button>
      <button data-testid="sculpt-redo" aria-label="重做雕刻" title="重做雕刻"
        disabled={locked || !!crownOverride || !redoVersion || redoVersion!==crownBuffers?.positions}
        onClick={()=>void sculptOp('redo')}><Icon name="redo"/></button>
      <button data-testid="sculpt-reset" aria-label="重置雕刻" title="重置雕刻" disabled={locked || (direct ? !editCanUndo : !!crownOverride || !sculptSteps)}
        onClick={()=>void sculptOp('reset')}><Icon name="reset"/></button>
    </div> : null;
  useEffect(()=>{
    setContactDraft({proximal:plan.proximal,occlusal:plan.occlusal});
  },[plan,selected]);
  const redoContact = () => {
    const next={...plan,...contactDraft};
    if(direct){
      setPlan(next);
      setSavedVersion(null);
      return;
    }
    void runDesign(next);
  };
  // The quick buttons and the expanded table use exactly the same distance
  // fields. Open surfaces remain estimates and cannot enable local cutting.
  const showGap = (view:'mesial'|'distal'|'antagonist') => {
    activateCheck(null);
    const close=fitExpanded && view===fitView && !detection;
    setFitExpanded(!close);
    setFitView(close ? null : view);
  };
  const nearSide = crownReview?.mesial?.values ? 'mesial' : 'distal';
  const brushTools = [
    ['add','添加','沿牙面法线增加材料',0],
    ['remove','去除','沿牙面法线减少材料',1],
    ['smooth','光滑','双向滤波，减弱细小起伏并减少收缩',2],
    ['flatten','平滑','平坦处向拟合面靠拢，牙尖、牙嵴和沟窝处保留起伏',3],
  ] as const;
  const brushRow = (
    <div className="brush-grid crown-sculpt-grid" role="group" aria-label="牙冠笔刷">
      {brushTools.map(([kind,label,title,icon])=>
        <button key={kind} disabled={locked} data-testid={'brush-'+kind} title={title}
          aria-pressed={settingsKey===kind && sculptMode}
          onClick={()=>chooseBrush(kind)}>
          <BrushIcon index={icon}/>{label}
        </button>)}
    </div>
  );
  const protectionInfo = (!!protectedCount || maskMode) && <>
    <div className="mask-controls" role="group" aria-label="区域保护">
      <button data-testid="mask-toggle" disabled={locked} aria-pressed={maskVisible && !detection && !fitMap}
        title="隐藏保护色仍保留保护权重"
        onClick={()=>{
          if (detection) activateCheck(null);
          setFitView(null);
          setMaskVisible(!maskVisible || !!detection || !!fitMap);
        }}><i/>{maskVisible && !detection && !fitMap ? '隐藏保护' : '显示保护'}</button>
      {maskMode && <>
        <button data-testid="mask-invert" disabled={locked} onClick={()=>changeMask('invert')}>反选</button>
        <button data-testid="mask-soften" disabled={locked || !protectedCount}
          title="柔化保护边界" onClick={()=>changeMask('soften')}>柔化</button>
      </>}
    </div>
    <p className="mask-legend">
      <span data-testid="mask-count">{protectedCount.toLocaleString()} 个顶点受保护</span>
      {maskVisible && !detection && !fitMap ? <span>弱<i/>强</span> : <span>保护仍生效</span>}
    </p>
  </>;
  const brushSize = (
    <BrushControls radius={sculptRadius} strength={sculptStrength} setRadius={setSculptRadius}
      setStrength={setSculptStrength} radiusOnly={refineMode} disabled={strokeActive}/>
  );
  const brushProfileControls = <>
    {!refineMode && <>
    <label className="brush-field">硬度<input type="range" min="0" max="1" step="0.05"
      aria-label="笔刷硬度" data-testid="sculpt-hardness" value={hardness} disabled={strokeActive}
      onChange={e=>updateBrush({hardness:+e.target.value})}/>
      <output>{Math.round(hardness*100)}%</output></label>
    <div className="switch-row" role="group" aria-label="笔刷衰减">衰减
      <button disabled={strokeActive} aria-pressed={falloff==='gaussian'} onClick={()=>updateBrush({falloff:'gaussian'})}>高斯</button>
      <button disabled={strokeActive} aria-pressed={falloff==='smoothstep'} onClick={()=>updateBrush({falloff:'smoothstep'})}>平滑阶跃</button>
    </div>
    </>}
  </>;
  const canAdapt = !!(review?.mesial || review?.distal) && !review?.flanks?.length;
  const editMessage = tool==='sculpt' && !inOverview &&
    (sculptStatus || (!detection && crownEditStatus));
  const showMissing =
    tool !== 'export' && tool !== 'result' && (group === 0 ? needTarget : !crownBuffers);
  const status =
    (designBusy && demoStage === 'running'
      ? '正在生成 '+exampleTooth+' 号示例牙冠，完成后自动显示'+(demoName==='motion'?'动态咬合':demoName==='models'?'配套牙模':'咬合间隙')+'…' : stageStatus) ||
    error ||
    designStatus ||
    (!marginPoints ? marginStatus : null) ||
    (!editCrown ? editStatus : null);
  const resultCount =
    editCrown?.triangleCount ?? crownOverride?.triangleCount ?? design?.crownTriangleCount;

  if (inspectBoth && canPair && mesh && crownBuffers && !showSetup) {
    const lowerIndex=zCenters[0]<zCenters[1] ? 0 : 1;
    return <><JawSimulator model={{scan:mesh, lowerIndex, split:sources[0].triangleCount*3,
      upper:isUpperFdi(tooth),sample:sampleActive,tooth,placement:design?.placement,
      crown:crownBuffers,focus,part:selected?.component,patch:patchFaces,
      outerOffset:editCrown?.outerOffset ?? crownOverride?.outerOffset ?? design?.innerVertexCount ?? 0,
      lowerBounds:sources[lowerIndex].bounds}}
      threshold={occlusionThreshold} guidance={guidance} onGuidance={setGuidance}
      back={()=>chooseGroup(1)} overview={requestExit} download={()=>openTool('export')}/>{exitDialog}</>;
  }

  return (
    <div
      className={'app ' + (wide ? 'wide ' : '') + (caseHeader ? 'case-overview ' : '') +
        (details ? 'show-case-details' : editing ? 'edit-focus' : '')}
      onDragOver={(e) => {
        e.preventDefault();
        setDragging(true);
      }}
      onDragLeave={() => setDragging(false)}
      onDrop={(e) => {
        e.preventDefault();
        setDragging(false);
        if (locked || exitOpen) return;
        if (!showSetup) settings();
        changeSource(Array.from(e.dataTransfer.files));
      }}
    >
      <input
        type="file"
        hidden
        multiple
        ref={inputRef}
        accept=".stl,.ply,.obj,.scanInfo,.png"
        data-testid="file-input"
        onChange={(e) => {
          changeSource(Array.from(e.target.files ?? []));
          e.target.value = '';
        }}
      />
      <input
        type="file"
        hidden
        ref={appendInputRef}
        accept=".stl,.ply,.obj"
        data-testid="append-input"
        onChange={(e) => {
          const f = e.target.files?.[0];
          e.target.value = '';
          if (f) {
            if (sourceNames.includes(f.name)) {
              setError('已有同名模型，请核对后追加');
              return;
            }
            openTool(null);
            void handleAppendFile(f);
          }
        }}
      />
      {caseHeader && !wide && currentCase && mesh && <CaseRail current={currentCase} mesh={mesh} drafts={drafts}
        locked={locked} settings={settings} active={returnToImage} resume={manageDraft}/>}
      {adjustArch && models.parts.length > 0 && !showSetup && <Suspense fallback={<div role="status">正在加载牙模调整…</div>}>
        <PrintWorkspace models={models} initial={adjustArch} close={() => setAdjustArch(undefined)} />
      </Suspense>}
      <header className="app-header">
        <div className="wordmark">
          <i>
            <Icon name="tooth" size={22} />
          </i>
          艾珀<span>齿科设计</span>
        </div>
        {caseHeader ? <nav className="case-nav" aria-label="案例工作台">
          <button data-testid="case-details-tab" className={details?'chosen':''} aria-pressed={details}
            disabled={locked || !currentCase || !mesh} onClick={()=>setDetailsOpen(true)}>案例详情</button>
          <button className={!details && tool!=='export'?'chosen':''} aria-pressed={!details && tool!=='export'}
            disabled={locked} onClick={returnToImage}>影像数据</button>
          <button className={!details && tool==='export'?'chosen':''} aria-pressed={!details && tool==='export'}
            disabled={!crownBuffers || locked || !!pendingEdit} onClick={()=>openCasePanel('export')}>数据下载</button>
        </nav> : <nav className={showSetup ? 'flow-nav setup-nav' : 'flow-nav'}>
          <button
            className={showSetup && !printing ? 'chosen' : ''}
            onClick={() => showSetup ? showPrinting(false) : settings()}
            disabled={locked || (showSetup && !printing)}
          >
            设计需求
          </button>
          {showSetup && (
            <button type="button" className={'builder-entry' + (printing ? ' chosen' : '')} aria-pressed={printing}
              title="与牙冠共用一份口扫，设置配套牙模"
              disabled={locked} onClick={() => showPrinting(true)}>
              <Icon name="cube" size={19} />
              3D 模型 <small>Dental Model Builder</small>
            </button>
          )}
          {!showSetup && (
            <>
              {!direct && (
                <button
                  disabled={locked || !mesh}
                  onClick={() => chooseGroup(0)}
                  className={!inspectBoth && group === 0 && tool !== 'export' ? 'chosen' : ''}
                >
                  {selected ? '边缘线编辑' : '定位牙位'}
                </button>
              )}
              <button
                disabled={locked || !crownBuffers}
                onClick={() => chooseGroup(1)}
                className={!inspectBoth && group === 1 && tool !== 'export' ? 'chosen' : ''}
              >
                冠形态编辑
              </button>
              {!direct && (
                <button
                  disabled={locked || !canPair}
                  title={canPair ? '模拟上下颌开合、前伸与侧移' : '需分别导入已对齐的上下颌，并生成牙冠'}
                  className={inspectBoth ? 'chosen' : ''}
                  onClick={showPair}
                >
                  动态咬合
                </button>
              )}
              <button
                className={tool === 'export' ? 'chosen' : ''}
                disabled={locked || !crownBuffers}
                onClick={() => openTool('export')}
              >
                数据下载
              </button>
            </>
          )}
          {showSetup && mesh && (
            <button disabled={locked} onClick={leaveSetup}>
              返回工作台
            </button>
          )}
        </nav>}
        <div className="head-end">
          {showSetup ? (
            <span className="local">
              <i />
              {coreVersion ? '本地设计' : '加载中'}
            </span>
          ) : (
            <>
              <button title="设计需求" aria-label="调整参数" onClick={settings} disabled={locked}>
                <Icon name="sliders" />
              </button>
              <button
                title="下载设计单"
                aria-label="下载设计单"
                disabled={locked||!!pendingEdit}
                onClick={() => crownBuffers?openCasePanel('export'):downloadTicket()}
              >
                <Icon name="file" />
              </button>
              <button
                className="download"
                title="导出"
                disabled={!crownBuffers || locked || !!pendingEdit}
                onClick={() => openCasePanel('export')}
              >
                <Icon name="download" />
                <span>导出</span>
              </button>
            </>
          )}
        </div>
        <span className="sr-only" data-testid="core-version">
          {coreVersion}
        </span>
        <span className="sr-only" data-testid="core-ping">
          {corePing}
        </span>
        <span className="sr-only" data-testid="core-stack">
          {coreStack}
        </span>
      </header>
      {showSetup && demoStage && !error && <div className="demo-opening" role="status">
        <Icon name="inspect" size={28}/><strong>{demoName==='motion'?'动态咬合示例':demoName==='models'?'牙冠与牙模示例':'咬合检测示例'}</strong>
        <span>正在加载 {exampleTooth} 号牙和双颌模型…</span>
      </div>}
      {showSetup && (!demoStage || error) && (
        <Requirements
          drafts={drafts}
          manageDraft={manageDraft}
          plan={draft}
          change={setDraft}
          tooth={draftTooth}
          choose={setDraftTooth}
          mode={draftMode}
          file={fileLabel}
          fixedTooth={activePair?.tooth}
          aiSummary={activePair ? `双颌 · ${activePair.segments.length} 份分牙 · ${activePair.margin?.length ? activePair.margin.length/3+' 个边缘点':'无边缘线'}` : undefined}
          scanFiles={!useDemo && (draftMode === 'prep' || pendingCase.crown) ? files : undefined}
          scanImages={pendingCase.images}
          referenceIssue={files.length ? pendingCase.referenceIssue : undefined}
          switchMode={(m) => {
            ++choiceId.current;
            setPendingCase({images:[]});
            setLoadingExample(false);
            setDraftMode(m);
            setExample(false);
            setFiles([]);
            setError(null);
          }}
          upload={() => inputRef.current?.click()}
          importFolder={changeSource}
          modelTab={printing}
          setModelTab={showPrinting}
          demo={demo}
          submit={applyPlan}
          pending={loadingExample}
          checkingGroove={grooveBusy}
          error={error}
          hasMesh={!changingFile && isEditing}
          ready={!!coreVersion && !locked}
          cancel={isEditing ? leaveSetup : undefined}
        />
      )}
      {!showSetup && (
        <main inert={details} className={'studio ' + (detection && inOverview ? 'narrow-layers ' : '') + (tool === 'margin' || tool === 'sink' ? 'margin-studio ' : '') + (layerOpen ? 'with-left ' : '') + (toolsOpen ? 'with-right' : '')}>
          <div className="stage">
            <Viewport
              mesh={mesh}
              directionRef={directionRef}
              readings={readings}
              sinkLine={sinkLine}
              onSection={drawing && detection==='slice' ? p => { setDrawnPlane(p); setDrawing(false) } : undefined}
              sourceCounts={sources.map((s) => s.triangleCount)}
              selectedPart={selected?.component}
              channelPreview={channelPreview}
              onChannelPick={channelPreview && !locked ? p => setChannelCenter(throughPoint(channelPreview, p)) : undefined}
              onChannelTilt={channelPreview && !locked ? setChannelTilt : undefined}
              patchFaces={patchFaces}
              colorArch={!!design && !trimView && !inOverview && !inspectBoth}
              opposingSource={oppositeIndex}
              crownOuterOffset={editCrown?.outerOffset ?? crownOverride?.outerOffset ?? design?.innerVertexCount ?? 0}
              brushStamp={!pullBrush}
              reliefBrush={brushKind === 'add' || brushKind === 'remove'}
              singleDab={refineMode}
              updatingCrown={!maskMode && (strokeActive || sculptBusy)}
              brushStream={brushStream}
              crownMask={maskVisible && !detection && !fitMap && (tool==='sculpt'||tool==='deform') && protectedCount ? crownMask : null}
              painting={maskMode}
              sculptHardness={hardness}
              sculptFalloff={falloff}
              deformBrush={pullBrush}
              arapCore={activeArap ? coreRatio : 0}
              sculptStrength={sculptStrength}
              axisVector={tool === 'axis' ? axis : null}
              survey={(tool === 'axis' || tool === 'margin') && !inOverview && !rimPreview && !projectingMargin && alpha.focus > 0
                ? axisInfo : null}
              workingSide={workingSide}
              tooth={tooth}
              crownPlacement={design?.placement}
              alpha={showFlank&&currentFlank?.length?{...visibleAlpha,focus:100}:visibleAlpha}
              printLayers={assembly ? models.layers : undefined}
              view={view}
              inner={importMode === 'crown' ? null : (design?.inner ?? null)}
              crown={crownBuffers}
              minimumShell={!inspectBoth && !trimView && !pendingEdit && tool!=='channel' ? minimum??null : null}
              showInner={showInner && !trimView && tool !== 'channel'}
              showCrown={showCrown && !trimView}
              showModel={pairedCrown || (!editCrown && !(focus && !multiTooth))}
              crownXray={importMode === 'crown' ? false : crownXray}
              seed={!marginPoints || (tool === 'margin' && marginExtras) ? seed : null}
              marginPoints={inspectBoth ||
                (tool === 'margin' && !marginEditMode) ? null :
                tool === 'sink' ? sinkLayers[0] ? appliedSink?.before ?? marginPoints : null :
                tool === 'margin' ? rimPreview ?? marginPoints : registeredMargin??marginPoints??minimum?.margin??null}
              marginTool={marginTool}
              marginSnap={marginTool === 'point' ? marginSnap : lineSnap}
              marginPending={projectingMargin}
              marginHandles={handles}
              marginAxis={registeredAxis??axis}
              marginView={tool === 'margin' || tool === 'sink'}
              localOrbit={orbitMode === 'auto' ? editing || tool === 'margin' || tool === 'sink' : orbitMode === 'free'}
              rotationSpeed={rotationSpeed}
              zoomSpeed={zoomSpeed}
              sampleArch={sampleActive}
              onMarginEnd={finishMarginDrag}
              marginEditMode={(!locked || projectingMargin) && marginEditMode && tool === 'margin'}
              crownPivot={activeCrownPivot}
              crownTransform={transform}
              transformMode={transformMode}
              transformEnabled={
                tool === 'transform' &&
                showCrown &&
                (importMode === 'crown'
                  ? !!editCrown && !editBusy && !transformBusy && !sculptMode
                  : !!design &&
                    showCrown &&
                    !designBusy &&
                    !transformBusy &&
                    !sculptMode &&
                    !shapeBusy &&
                    !marginEditMode &&
                    !reconBrushMode &&
                    !crownOverride)
              }
              sculptMode={!drawing && (importMode === 'crown' ? editSculptEnabled : sculptEnabled)}
              sculptRadius={sculptRadius}
              focus={focus}
              flankFaces={showFlank?currentFlank:undefined}
              focusColors={currentHeat?.prep ? heatColors ?? null : focusColors ?? focus?.scanColors}
              crownColors={scaleMap?.colors??fitMap?.colors??liveMap?.colors??neighborColors??featureColors??(currentHeat && !currentHeat.prep ? heatColors ?? null : null)}
              sectionPlane={detection==='slice' ? drawnPlane??sectionPlane : null}
              onSectionMove={detection==='slice'&&!drawing ? setDrawnPlane : undefined}
              sectionMarks={detection==='slice' && sliceSegments ? sectionMarks : undefined}
              sectionSegments={detection==='slice' ? sliceSegments : null}
              prepSegments={detection==='slice' ? prepSegments : null}
              innerSegments={detection==='slice' ? sectionLayers?.inner : null}
              opposingSegments={detection==='slice' ? sectionLayers?.opposing : null}
              minimumSegments={sliceSegments ? minimumSegments?.minimum : null}
              uncertainSegments={sliceSegments ? minimumSegments?.uncertain : null}
              reconBrushMode={reconBrushMode}
              onReconBrush={(p) => void handleReconBrush(p)}
              onPickSeed={!locked && !inspectBoth && (awaitingPick ||
                (importMode !== 'crown' && tool === 'margin' && !!selected && (!marginPoints || marginExtras)))
                ? handlePickSeed : undefined}
              onMoveHandle={handleMoveHandle}
              onTransformChange={handleTransformChange}
              onSculpt={handleSculpt}
              onSculptStart={handleSculptStart}
              onSculptEnd={handleSculptEnd}
            />
          </div>
          <div className="studio-top">
            <button
              aria-label="图层管理"
              onClick={() => {
                setLayerOpen(!layerOpen);
                if (window.innerWidth <= 760) setToolsOpen(false);
              }}
            >
              <Icon name="layers" />
              模型
            </button>
            <button
              hidden={inspectBoth}
              aria-label="编辑工具"
              onClick={() => {
                setToolsOpen(!toolsOpen);
                if (window.innerWidth <= 760) setLayerOpen(false);
              }}
            >
              <Icon name="sliders" />
              工具
            </button>
          </div>
          {!wide && layerOpen && (
            <aside className="left-dock float-card scan-layers" aria-label="模型图层">
              {!inOverview && <div className="layer-target">
                <span>目标</span>
                <button className="target-value" disabled={locked} onClick={settings}
                  title="更换目标牙位" aria-label={'更换目标牙位，当前 '+tooth+' 号牙'}>
                  {tooth}<Icon name="next" size={13}/>
                </button>
                <button aria-label="折叠图层" title="折叠图层" onClick={() => setLayerOpen(false)}>
                  <Icon name="back" size={18} />
                </button>
              </div>}
              <div className="dock-title">
                原始模型文件
                <div className="layer-actions">
                  <button type="button" title="模型与视角设置" aria-label="模型与视角设置"
                    aria-expanded={layerOptions} onClick={()=>setLayerOptions(v=>!v)}>
                    <Icon name="sliders" size={16}/>
                  </button>
                  {inOverview && <button aria-label="折叠图层" title="折叠图层" onClick={() => setLayerOpen(false)}>
                    <Icon name="back" size={16}/>
                  </button>}
                </div>
              </div>
              {(!editCrown || pairedCrown) &&
                (!focus || multiTooth) &&
                layerOrder.map(i =>
                  row(
                    'source' + i,
                    (models.parts.some(p => p.index === i)
                      ? names[models.parts.find(p => p.index === i)!.arch]+'口扫'
                      : alignedJaws && !sampleActive
                      ? (zCenters[i] > zCenters[1-i] ? '上颌口扫' : '下颌口扫')
                      : sourceNames[i]?.includes('mouth-upper')
                      ? '上颌'
                      : sourceNames[i]?.includes('mouth-lower')
                        ? '下颌'
                        : sourceNames[i]) || '扫描模型 ' + (i + 1),
                    'arch',
                  ),
                )}
              {focus && row('focus', '预备体', 'tooth')}
              {layerOptions && <section className="layer-options" aria-label="模型与视角设置">
                {!direct && !(inOverview && alignedJaws) && (
                  <button
                    className="append"
                    data-testid="append-btn"
                    disabled={locked || !mesh}
                    onClick={() => appendInputRef.current?.click()}
                  >
                    <Icon name="add" size={15} />
                    追加模型
                  </button>
                )}
                <details className="view-preferences">
                  <summary>视角设置</summary>
                  <label>旋转方式
                    <select value={orbitMode} onChange={event => setOrbitMode(event.target.value)}>
                      <option value="auto">自动</option>
                      <option value="free">自由翻转</option>
                      <option value="jaw">绕牙弓轴</option>
                    </select>
                  </label>
                  <label>旋转速度
                    <select value={rotationSpeed} onChange={event => setRotationSpeed(Number(event.target.value))}>
                      <option value={0.5}>精细</option><option value={1}>标准</option><option value={1.5}>快速</option>
                    </select>
                  </label>
                  <label>滚轮缩放
                    <select value={zoomSpeed} onChange={event => setZoomSpeed(Number(event.target.value))}>
                      <option value={0.5}>精细</option><option value={1}>标准</option><option value={1.5}>快速</option>
                    </select>
                  </label>
                  <p>自动模式下，编辑单牙时可自由翻转，总览时绕牙弓轴旋转。浏览时双击牙面可设为旋转中心。</p>
                </details>
                {mesh?.scanColors && <p className="hint" data-testid="scan-color">{colorLabel}</p>}
                {caseRef?.tooth===tooth && <details className="check-info">
                  <summary>病例记录 · {caseRef.margin.length/3} 点原线</summary>
                  <p className="hint">就位轴 {caseRef.axis.map(n=>n.toFixed(3)).join(' / ')}<br/>
                    近中轴 {caseRef.mesial.map(n=>n.toFixed(3)).join(' / ')}<br/>
                    {caseRef.modelOrigin && <>原牙库中心 {caseRef.modelOrigin.map(n=>n.toFixed(2)).join(' / ')} mm<br/></>}
                    原牙库变换仅供对照。{!direct && '初始使用自动识别线，载入原线后可撤销。'}</p>
                  {trimView && tool==='margin' && <button className="btn" disabled={locked||!marginPoints}
                    onClick={()=>void useRecordedMargin()}>载入病例边缘线</button>}
                </details>}
                {multiTooth && !direct && !inspectBoth && !inOverview && (
                  <div className="tooth-list">
                    {!awaitingPick && dentStatus && <p className="hint">{dentStatus}</p>}
                    {selected && (
                      <p className="hint">
                        {patchFaces ? '局部网格 · ' + tooth + ' 号牙' : '目标分片 · ' + tooth + ' 号牙'}
                        {!selected.isPrep ? ' · 请核对预备体' : ''}
                      </p>
                    )}
                    {selected && (
                      <button
                        className="btn"
                        disabled={locked}
                        onClick={() => {
                          if (
                            (design || reconSteps) &&
                            !window.confirm('重新定位会清除当前设计，继续吗？')
                          )
                            return;
                          setLayerOptions(false);
                          startPickTarget();
                        }}
                      >
                        重新定位 {tooth} 号牙
                      </button>
                    )}
                  </div>
                )}
              </section>}
              <Views onView={(id) => setView({ id, animate: true })} />
              {(canBuildArch || design || crownBuffers || models.parts.length>0) && <>
                <div className="dock-title result-title">
                  AI设计结果
                  {crownBuffers && <button disabled={locked} onClick={() => openTool('result')}
                    aria-label="查看设计结果" title="查看设计结果">
                    <Icon name="file" size={16} />
                  </button>}
                </div>
                {!trimView && crownBuffers && row('crown', tooth + ' · 单冠', 'tooth')}
                {lining && <details className="check-info" data-testid="ai-lock">
                  <summary>AI 原冠 · 内壁及颈缘已保护</summary>
                  <p>内壁 {lining.innerCount} 点，颈缘 {lining.rimCount} 点。边缘线最大偏差 {lining.marginError.toFixed(3)} mm。就位方向 [{registeredAxis?.map(n=>n.toFixed(3)).join('，')}]。已载入 {registered?.segments.length} 份分牙。</p>
                </details>}
                {pairedCrown && !lining && <p className="warn-box">未能划分内外冠。测距可能包含内面，编辑前请手动保护内壁与颈缘。</p>}
                {!trimView && design && row('inner', '内表面', 'layers')}
                {!trimView && crownBuffers && (registeredMargin || marginPoints || minimum?.margin.length) ? row('margin','边缘线','layers') : null}
                {assembly && models.parts.map(({arch,job})=>job.valid &&
                  row(printKey(arch), names[arch]+'牙模', 'arch'))}
                {assembly && models.parts.map(({arch,job})=>job.valid?.die &&
                  row(dieKey(arch), plan.die, 'cube', plan.die === '额外代型' ? 0 : 100))}
                {!trimView && liningKey && !pendingEdit && tool!=='channel' && <div className="reference-layer" data-testid="minimum-reference">
                  <div className="dock-title" title="由当前内冠和分区厚度生成的只读参考面，不参与牙冠导出">
                    最小厚度模型
                    {minimum && <small>{minimum.minWall.toFixed(2)} mm</small>}
                  </div>
                  {reference.busy && <p role="status" className="hint">正在计算参考面…</p>}
                  {reference.error && <p className="warn-box">{reference.error}
                    <button className="line-action" onClick={reference.retry}>重新计算</button></p>}
                  {minimum && row('minimum',tooth+' · 最小厚度模型','tooth',80)}
                  {minimum && <details className="minimum-info">
                    <summary>{minimum.warning?'局部需复核 · 查看精度':'参考面精度'}</summary>
                    <p>内壁距离与分区设计值之差，按顶点和面心抽样。均方根 {minimum.rmsError.toFixed(3)} mm，最大 {minimum.maxError.toFixed(3)} mm。</p>
                    {!!minimum.uncertainFaces && <p>橙色面待复核，占三角面数的 {(300*minimum.uncertainFaces/minimum.indices.length).toFixed(1)}%。橙色截线不参与吸附和自动测距。</p>}
                    {minimum.warning && <p>{minimum.warning}</p>}
                    <p>参考面仅用于测量，不参与导出。</p>
                  </details>}
                </div>}
              </>}
              {canBuildArch && <button type="button" className="build-from-scan" data-testid="build-arch-only"
                title={needsPrintTarget
                  ? '半颌或局部需先点选目标牙' : '先生成一体牙模。分离代型随牙冠设计生成。'}
                disabled={!canPrintNow}
                onClick={()=>setAdjustArch(models.arch)}><Icon name="cube" size={17}/>先生成牙模<Icon name="next" size={14}/></button>}
              {models.issue && <p className="warn-box">{models.issue}
                {archOnly && <button className="line-action" onClick={()=>setAdjustArch(undefined)}>关闭</button>}</p>}
              {assembly && !reviewOpen && pendingPrint.length > 0 && <p role="status" className="hint" data-testid="print-progress">
                牙冠已生成，{pendingPrint.map(({arch,job}) => names[arch]+'正在'+(job.busy || '准备牙模')).join('，')}…
              </p>}
              {(!!design || !!contactSummary || (!archOnly && models.parts.length > 0)) && <>
                <button type="button" className="review-toggle" data-testid="model-review"
                  aria-expanded={reviewOpen} onClick={()=>setReviewOpen(v=>!v)}>
                  {models.parts.length ? '牙模检查与调整' : '设计核查'}
                  {(failedPrint || blocked || needsContactReview || models.warnings.length>0) &&
                    <strong role="status">{failedPrint ? '牙模失败' : blocked ? '未封闭' : '需复核'}</strong>}
                  <Icon name="next" size={14}/>
                </button>
                {reviewOpen && <section className="layer-reports">
                  {!archOnly && !models.issue && <ModelLayers models={models} adjust={setAdjustArch}
                    edit={() => { settings(); showPrinting(true); }} fit={showModels}
                    overview={assembly} locked={locked || !!pendingEdit} />}
                  {design && (
                    <p className="generated">
                      {blocked ? '网格未封闭' : needsContactReview ? '装配待复核' : '封闭网格'}　{resultCount?.toLocaleString()} 面
                    </p>
                  )}
                  {contactSummary && <details className="check-info" key={String(needsContactReview)} open={needsContactReview || undefined}><summary>当前冠测距与复核提示</summary>
                    <p className="hint">{distances}</p>
                    {review&&<CrownFindings report={review}/>}
                    {design?.contactReport&&<details className="check-info">
                      <summary>生成时测距（历史）</summary><p className="hint">{design.contactReport}</p>
                    </details>}
                  </details>}
                  {design && <details className="check-info" data-testid="prescription-report">
                    <summary>设计需求与生成核查</summary>
                    {axisStatus?.startsWith('已自动调整就位道') && <p className="hint">{axisStatus}</p>}
                    {design.manufacturingReport.split('\n').map((line,i)=>
                      <p key={i} className={/请复核|无法核查/.test(line)?'warn-box':'hint'}>{line}</p>)}
                    <p className="hint">{modelCheck}</p>
                    <small>冠颈部干涉在生成或调整开沟参数时核查，其余为生成时的采样结果。编辑后请重新检测。</small>
                  </details>}
                </section>}
              </>}
              {textureWarning && <p className="warn-box">{textureWarning}</p>}
              {editMultiSource && editCrown && (
                <button className="btn" onClick={repickCrownShell}>
                  重新选择牙冠
                </button>
              )}
              {multiTooth && !direct && !inspectBoth && !inOverview && awaitingPick && <>
                {dentStatus && <p className="hint">{dentStatus}</p>}
                {!sampleActive && <label className="hint">
                  <input type="checkbox" checked={exactPick} onChange={e=>setExactPick(e.target.checked)}/>
                  保留原始选点，不吸附平台中心
                </label>}
              </>}
            </aside>
          )}
          {fitVisible && fitExpanded && (design || pairedCrown) && <section className="float-card fit-popover" data-testid="gap-details"
            aria-label="三维测距" onKeyDown={e=>{if(e.key==='Escape'){setFitExpanded(false);setFitView(null)}}}>
            <button type="button" className="fit-close" aria-label="关闭三维测距"
              onClick={()=>{setFitExpanded(false);setFitView(null)}}><Icon name="close" size={15}/></button>
            <FitComparison report={crownReview} targets={contactDraft} dirty={contactDirty}
              view={fitView} select={setFitView} move={currentComparison?.move}
              transferred={currentComparison?.transferred} error={reviewError}/>
          </section>}
          {!wide && toolsOpen && !inspectBoth && (
            <ToolPanel
              key={inOverview ? 'overview' : group}
              tool={tool}
              group={group}
              direct={direct}
              segmented={!!registered?.segments.length}
              lining={!!lining}
              select={chooseGroup}
              actions={historyTools}
              advanced={brushOptions}
              checkOptions={checkOptions}
              toggleCheckOptions={()=>setCheckOptions(v=>!v)}
              refineOptions={!showMissing && (tool === 'margin' ? (
                <button type="button" className="refine-settings" title="自动吸附、咬合检测与边缘线详情"
                  aria-label="边缘线详情" aria-expanded={marginExtras}
                  onClick={() => setMarginExtras(!marginExtras)}>
                  <Icon name="sliders" size={16} />
                </button>
              ) : tool === 'model' && (
                <button type="button" className="refine-brush" data-testid="recon-brush-toggle" disabled={locked}
                  title={tooth + ' 号预备体 · 已编辑 ' + reconSteps + ' 步'}
                  onClick={() => setReconBrushMode(!reconBrushMode)}>
                  {reconBrushMode ? '暂停笔刷' : '开启模型笔刷'}
                </button>
              ))}
              overview={inOverview}
              detection={detection}
              pendingTransform={transformBusy || !!pendingEdit}
              detect={mode => {
                if (locked || pendingEdit) return;
                if (tool === 'transform' && !transformPending) openTool(null);
                if (mode === 'occlusion' || (!mode && detection === 'occlusion')) checkOcclusion();
                else activateCheck(mode);
              }}
              detectionBody={inspectionPanel}
              undercut={<div className="inspect-body">
                <strong>倒凹检测</strong>
                <div className="scale-bar undercut"/>
                <div className="map-label"><span>0.00</span><span>0.50 mm</span></div>
                {!seatBlocked && !surveyError && worst && <details>
                  <summary>边缘就位检查通过</summary>
                  {surveyPanel}
                </details>}
                <button type="button" className="line-action" data-testid="axis-optimize"
                  disabled={locked || !selected} onClick={() => void optimizeAxis()}>
                  {marginPoints ? '按边缘线优化就位道' : '自动优化就位道'}
                </button>
              </div>}
              groove={<>
                <div className="map-label"><span>开沟</span><strong>{plan.groove}</strong></div>
                {plan.groove === '是' && <>
                <div className="map-label"><span>开沟宽度</span><span>{plan.width} mm</span></div>
                <div className="map-label"><span>向龈端距离</span><span>{plan.gingival} mm</span></div>
                <div className="map-label"><span>向颌面距离</span><span>{plan.top} mm</span></div>
                </>}
                <p className="hint">{design?.manufacturingReport.split('\n').at(-1) ??
                  '生成时根据边缘线和就位轴模拟代型让位，核查冠颈部干涉。原始扫描保持不变。'}</p>
                {plan.groove === '是' && <p className="hint">{plan.die === '一体代型'
                  ? '一体代型保留牙弓，不切沟。'
                  : '独立代型按三维边缘线开沟。实际结果见配套牙模的几何核查。'}</p>}
                <button className="line-action" onClick={settings} disabled={locked}>调整开沟参数</button>
              </>}
              collapse={() => setToolsOpen(false)}
              hasCrown={!!crownBuffers}
              open={openTool}
            >
              {showMissing ? (
                <p className="hint">
                  {group === 0 ? '请先选择要修整的预备体。' : '请先选择预备体并生成牙冠。'}
                </p>
              ) : (
                <>
                  {tool === 'result' && (
                    <section className="panel">
                      {mesh && fileInfo ? (
                        <dl className="stats" data-testid="mesh-stats">
                          <div>
                            <dt>文件</dt>
                            <dd data-testid="stat-file">{fileInfo.name}</dd>
                          </div>
                          <div>
                            <dt>格式</dt>
                            <dd data-testid="stat-format">{fileInfo.format.toUpperCase()}</dd>
                          </div>
                          <div>
                            <dt>大小</dt>
                            <dd>{(fileInfo.size / 1024).toFixed(1)} KB</dd>
                          </div>
                          <div>
                            <dt>三角形</dt>
                            <dd data-testid="stat-triangles">{mesh.triangleCount.toLocaleString()}</dd>
                          </div>
                          <div>
                            <dt>顶点</dt>
                            <dd data-testid="stat-vertices">{mesh.vertexCount.toLocaleString()}</dd>
                          </div>
                          <div>
                            <dt>尺寸 (mm)</dt>
                            <dd data-testid="stat-size">{sizeText}</dd>
                          </div>
                          <div>
                            <dt>解析耗时</dt>
                            <dd>{fileInfo.elapsedMs.toFixed(0)} ms</dd>
                          </div>
                        </dl>
                      ) : null}
                      <label className="field">
                        <span>网格步长 (mm)</span>
                        <input
                          type="number"
                          step="0.01"
                          min="0.01"
                          max="0.1"
                          data-testid="param-grid-step"
                          value={gridStep}
                          onChange={(e) => setGridStep(Number(e.target.value))}
                        />
                      </label>
                      {design ? (
                        <>
                          <dl className="stats" data-testid="design-stats">
                            <div>
                              <dt>牙位</dt>
                              <dd data-testid="design-tooth">{designTooth ?? tooth} 号牙</dd>
                            </div>
                            <div>
                              <dt>内表面三角形</dt>
                              <dd data-testid="design-inner-tris">
                                {design.innerTriangleCount.toLocaleString()}
                              </dd>
                            </div>
                            <div>
                              <dt>牙冠三角形</dt>
                              <dd data-testid="design-crown-tris">
                                {design.crownTriangleCount.toLocaleString()}
                              </dd>
                            </div>
                            <div>
                              <dt>最小厚度</dt>
                              <dd data-testid="design-min-thickness">
                                {design.minThicknessMm.toFixed(3)} mm
                              </dd>
                            </div>
                            <div>
                              <dt>增厚面积</dt>
                              <dd>{design.thickenedAreaMm2.toFixed(2)} mm²</dd>
                            </div>
                            <div>
                              <dt>最大增厚位移</dt>
                              <dd>{design.maxThickeningMm.toFixed(3)} mm</dd>
                            </div>
                            <div>
                              <dt>水密封闭</dt>
                              <dd data-testid="design-closed">{design.crownClosed ? '是' : '否'}</dd>
                            </div>
                            <div>
                              <dt>计算耗时</dt>
                              <dd data-testid="design-elapsed">{design.elapsedMs.toFixed(0)} ms</dd>
                            </div>
                          </dl>
                          <p className="hint">生成时的最小厚度包含颈缘环带。变形、开孔后请重新检测。</p>
                        </>
                      ) : null}
                      {editCrown ? (
                        <>
                          <dl className="stats" data-testid="edit-stats">
                            <div>
                              <dt>牙冠三角形</dt>
                              <dd data-testid="edit-triangles">
                                {editCrown.triangleCount.toLocaleString()}
                              </dd>
                            </div>
                            <div>
                              <dt>顶点</dt>
                              <dd data-testid="edit-vertices">
                                {editCrown.vertexCount.toLocaleString()}
                              </dd>
                            </div>
                            <div>
                              <dt>水密封闭</dt>
                              <dd data-testid="edit-closed">{editCrown.closed ? '是' : '否'}</dd>
                            </div>
                            <div>
                              <dt>尺寸 (mm)</dt>
                              <dd data-testid="edit-size">
                                {(editCrown.bounds[3] - editCrown.bounds[0]).toFixed(2)} ×{' '}
                                {(editCrown.bounds[4] - editCrown.bounds[1]).toFixed(2)} ×{' '}
                                {(editCrown.bounds[5] - editCrown.bounds[2]).toFixed(2)}
                              </dd>
                            </div>
                          </dl>
                        </>
                      ) : null}

                      <button className="btn" onClick={settings}>
                        修改设计需求
                      </button>
                    </section>
                  )}
                  {tool==='anatomy' && <AnatomyPanel features={features} index={featureIndex} setIndex={setFeatureIndex}
                    apply={(radius,amount)=>void applyLocalEdit({radius,amount})}
                    disabled={locked||!!pendingEdit} status={crownEditStatus}/>}
                  {tool === 'export' && (
                    <section className="panel">
                      <ModelDownloads models={models} />
                      <h3>{tooth} 号牙 · 单冠</h3>
                      {crownBuffers && <ReviewPanel r={review} error={reviewError} retry={repeatReview}
                        rimPanel={<>
                          {previousRim&&<div className="review survey-panel" data-testid="rim-compare">
                            <b>调整前后 · 颈缘与装配</b>
                            <small>颈缘净余量 {mm(previousRim.rim)} → {mm(review?.shadow?.rim)}</small>
                            {dieIssue&&<small className="negative" data-testid="rim-die-warning">新方向下代型未生成。{dieIssue}</small>}
                            {models.fit?.error&&<small className="negative">{models.fit.error}</small>}
                            {(['jaw','die'] as const).map(k=>{
                              const a=previousRim[k],b=assemblyReport?.[k]?.volume;
                              if(a==null&&b==null)return null;
                              const worse=a!=null&&b!=null&&b>a;
                              return <small key={k} className={worse?'negative':''}>
                                {k==='jaw'?'牙模':'代型'}重叠 {a==null?'未测':volumeText(a)} → {b==null?'待复核':volumeText(b)} mm³
                                {worse&&' · 重叠增加，请复核'}
                              </small>;
                            })}
                            <button className="line-action" data-testid="rim-restore"
                              disabled={locked||!!pendingEdit||rimBlocked} onClick={()=>void runRim(0,undefined,true)}>
                              {axisBusy?'正在计算…':'恢复优化前的牙冠'}</button>
                            <small>可在后续编辑前恢复上一次方向及牙冠。</small>
                          </div>}
                          {design&&review?.shadow?.rim!=null&&review.shadow.rim<-.0005&&
                            <RimPanel proposal={currentRim?.proposal} limit={currentRim?.maxTiltDeg} status={currentRim?.status}
                              disabled={locked||!!pendingEdit} blocked={rimBlocked} run={runRim}/>}
                        </>}
                        motion={fitMap?motionView:undefined} toggleMotion={value=>{
                          activateCheck(null);setShowCrown(true);setAlpha(a=>({...a,crown:100}));
                          setShadowView(false);
                          setMotionView(fitMap&&motionView===value?undefined:value);
                        }}
                        showShadow={shadowView&&!!fitMap} toggleShadow={()=>{
                          if(!shadowView||!fitMap){activateCheck(null);setShowCrown(true);setAlpha(a=>({...a,crown:100}))}
                          setMotionView(undefined);
                          setShadowView(!shadowView||!fitMap);
                        }}/>}
                      {blocked ? (
                        <div className="warn-box">网格未封闭，请修复后再导出。</div>
                      ) : crownBuffers ? (
                        <>
                          <p className="hint">
                            已封闭 · {resultCount?.toLocaleString()}{' '}
                            个三角面。导出前请复核牙位、厚度及咬合。
                          </p>
                          <div className="transform-box" data-testid="export-panel">
                            <h3>{review?.selfIntersection?'检测到自交，已暂停导出':needsContactReview ? '导出待复核草稿' : '导出牙冠模型'}</h3>
                            <div className="row-actions">
                              <button
                                type="button"
                                className="btn"
                                data-testid="export-stl"
                                disabled={!review?.complete || !review.closed || !!review.selfIntersection || locked || !!pendingEdit}
                                onClick={() => void exportCrown('stl')}
                              >
                                {needsContactReview?'草稿':'导出'} STL
                              </button>
                              <button
                                type="button"
                                className="btn"
                                data-testid="export-ply"
                                disabled={!review?.complete || !review.closed || !!review.selfIntersection || locked || !!pendingEdit}
                                onClick={() => void exportCrown('ply')}
                              >
                                {needsContactReview?'草稿':'导出'} PLY
                              </button>
                              <button
                                type="button"
                                className="btn"
                                data-testid="export-obj"
                                disabled={!review?.complete || !review.closed || !!review.selfIntersection || locked || !!pendingEdit}
                                onClick={() => void exportCrown('obj')}
                              >
                                {needsContactReview?'草稿':'导出'} OBJ
                              </button>
                            </div>
                            {exportStatus ? (
                              <div className="kv">
                                <span className="k">导出状态</span>
                                <span className="v" data-testid="export-status">
                                  {exportStatus}
                                </span>
                              </div>
                            ) : null}
                            <p className="hint">
                              导出最近一次生成 / 变换 / 形态调整 / 雕刻后的真实牙冠网格（STL 二进制 / PLY
                              二进制 / OBJ 文本）。
                            </p>
                          </div>
                        </>
                      ) : (
                        <p className="hint">尚未生成牙冠</p>
                      )}
                      {crownBuffers && (
                        <button className="btn" disabled={!review?.complete||locked} onClick={downloadTicket}>
                          {direct?'下载复核报告':'下载设计及复核单'} · JSON
                        </button>
                      )}
                    </section>
                  )}
                  {tool === 'model' && (
                    <>
                      {' '}
                      <div className="transform-box" data-testid="model-edit-box">
                        <div className="brush-grid" role="group" aria-label="模型编辑笔刷">
                          {(['add','remove','smooth','flatten'] as ReconBrushKind[]).map((k,i)=>
                            <button key={k} aria-pressed={reconKind===k && reconBrushMode} data-testid={'recon-kind-'+k}
                              onClick={()=>{setReconKind(k);setReconStatus(null);setReconBrushMode(true)}}>
                              <BrushIcon index={i}/>{['添加','去除','光滑','平滑'][i]}
                            </button>)}
                        </div>
                        <BrushControls radius={reconRadius} strength={reconStrength} setRadius={setReconRadius} setStrength={setReconStrength} model/>
                        <p className="sr-only" role="status" data-testid="recon-state">{tooth} 号预备体 · 已编辑 {reconSteps} 步</p>
                        {reconStatus && <p className="warn-box" data-testid="recon-status">{reconStatus}</p>}
                      </div>
                    </>
                  )}
                  {tool === 'axis' && (
                    <>
                      {' '}
                      <div className="transform-box" data-testid="axis-box">
                        <button className="line-action" disabled={locked || !selected} onClick={()=>{
                          const direction = directionRef.current?.();
                          if (direction) void applyAxis(direction);
                        }}><Icon name="sliders" size={16}/>设定当前视图为就位道</button>
                        {axisStatus && <p className="hint" data-testid="axis-status">{axisStatus}</p>}
                        {(seatBlocked || surveyError) && surveyPanel}
                        {axisBusy && <p className="hint" role="status">正在检查预备体与候选方向…</p>}
                        <details><summary>手动设置方向与详细测量</summary>
                        {axisInfo && <p className="hint">倒凹占比 {(axisInfo.ratio*100).toFixed(2)}% · 面积判定 {axisInfo.mapLimit.toFixed(2)} mm，灰色为选区外。</p>}
                        <label className="field">
                          <span>就位方向 X</span>
                          <input
                            type="number"
                            step="0.01"
                            data-testid="axis-x"
                            value={numValue(axisDraft[0], 3)}
                            onChange={(e) => {
                              const v = Number(e.target.value);
                              if (Number.isFinite(v)) setAxisDraft((p) => [v, p[1], p[2]]);
                            }}
                          />
                        </label>
                        <label className="field">
                          <span>就位方向 Y</span>
                          <input
                            type="number"
                            step="0.01"
                            data-testid="axis-y"
                            value={numValue(axisDraft[1], 3)}
                            onChange={(e) => {
                              const v = Number(e.target.value);
                              if (Number.isFinite(v)) setAxisDraft((p) => [p[0], v, p[2]]);
                            }}
                          />
                        </label>
                        <label className="field">
                          <span>就位方向 Z</span>
                          <input
                            type="number"
                            step="0.01"
                            data-testid="axis-z"
                            value={numValue(axisDraft[2], 3)}
                            onChange={(e) => {
                              const v = Number(e.target.value);
                              if (Number.isFinite(v)) setAxisDraft((p) => [p[0], p[1], v]);
                            }}
                          />
                        </label>
                        <div className="row-actions">
                          <button
                            type="button"
                            className="btn"
                            data-testid="axis-apply"
                            disabled={locked}
                            onClick={() => void applyAxis(axisDraft)}
                          >
                            设置就位方向
                          </button>
                          <button
                            type="button"
                            className="btn"
                            data-testid="axis-analyze"
                            disabled={locked || !selected}
                            onClick={() => void runAxisAnalyze()}
                          >
                            分析倒凹
                          </button>
                        </div>
                        {axisInfo ? (
                          <dl className="stats" data-testid="axis-stats">
                            <div>
                              <dt>倒凹面积占比</dt>
                              <dd data-testid="axis-ratio">{(axisInfo.ratio * 100).toFixed(2)}%</dd>
                            </div>
                            <div>
                              <dt>倒凹面积</dt>
                              <dd data-testid="axis-undercut-area">
                                {axisInfo.undercutArea.toFixed(2)} mm²
                              </dd>
                            </div>
                            <div>
                              <dt>总面积</dt>
                              <dd>{axisInfo.totalArea.toFixed(2)} mm²</dd>
                            </div>
                            <div>
                              <dt>选区顶点 / 面</dt>
                              <dd data-testid="axis-vertices">{axisInfo.regionVertices} / {axisInfo.regionFaces}</dd>
                            </div>
                          </dl>
                        ) : null}
                        </details>
                      </div>
                    </>
                  )}
                  {tool === 'sink' && <div className="sink-form" data-testid="sink-box">
                    <div className="switch-row"><span>下沉类型</span>
                      <button aria-pressed={!sinkLocal} onClick={()=>{setSinkApplied(null);setSinkLocal(false)}}>整体下沉</button>
                      <button aria-pressed={sinkLocal} onClick={()=>{setSinkApplied(null);setSinkLocal(true)}}>局部下沉</button>
                    </div>
                    {sinkLocal && <label className="brush-field">弧段中心<input aria-label="弧段中心" type="range" min="0" max="100"
                      value={sinkCenter} onChange={e=>{setSinkApplied(null);setSinkCenter(+e.target.value)}}/><output>{sinkCenter}%</output></label>}
                    <Stepper label="下沉距离" min={0.05} max={2} step={0.05} test="sink-depth"
                      value={sinkDepth} change={n=>{setSinkApplied(null);setSinkDepth(n)}}/>
                    <Stepper label="外扩距离" min={0} max={1} step={0.05}
                      value={sinkExpansion} change={n=>{setSinkApplied(null);setSinkExpansion(n)}}/>
                    <details className="rim-views"><summary>边缘线视图</summary>
                      {['原始边缘线','预览边缘线','下沉后边缘线'].map((l,i)=>
                        <label key={l}><input type="checkbox" checked={sinkLayers[i]}
                          disabled={i===2 ? !appliedSink : i===1 && !!appliedSink}
                          onChange={()=>setSinkLayers(list=>list.map((v,k)=>k===i?!v:v))}/>
                          <i/>{l}</label>)}
                    </details>
                    <button className="line-action" data-testid="sink-btn" disabled={locked || sinkBusy || (!appliedSink && !preview)}
                      onClick={()=>{if(appliedSink) setSinkApplied(null); else applySink()}}>
                      <Icon name="margin" size={16}/>{appliedSink ? '继续下沉' : sinkBusy ? '计算预览中…' : '应用边缘线下沉'}
                    </button>
                    {sinkStatus && <p className="hint" data-testid="sink-status">{sinkStatus}</p>}
                  </div>}
                  {tool === 'margin' && (
                    <>
                      {' '}
                      <div className="transform-box" data-testid="margin-tool-box">
                        <h3>边缘线编辑（点模式 / 线模式）</h3>
                        <div className="margin-modes" role="group" aria-label="边缘线编辑模式">
                          <button type="button" aria-pressed={marginTool === 'point'}
                            title="拖动蓝点，相邻控制点保持不动" data-testid="margin-mode-point"
                            onClick={() => { setMarginExtras(false); setMarginTool('point'); }}>
                            <Icon name="point" size={18} />
                            点模式
                          </button>
                          <button type="button" aria-pressed={marginTool === 'line'}
                            title="从蓝线起笔，画到附近任意一段蓝线旁松开，即可自动接线。" data-testid="margin-mode-line"
                            onClick={() => { setMarginExtras(false); setMarginTool('line'); }}>
                            <Icon name="curve" size={18} />
                            线模式
                          </button>
                          {marginTool === 'point' && <label title="拖动控制点时自动吸附到附近的牙面折角">
                            <input type="checkbox" checked={marginSnap} data-testid="margin-snap"
                              onChange={e => setMarginSnap(e.target.checked)} />
                            自动吸附
                          </label>}
                        </div>
                        {marginExtras && <div className="margin-options">
                          {marginTool === 'line' && <label title="开启后细线会贴近牙面折角，点模式的设置单独保留">
                            <input type="checkbox" checked={lineSnap} data-testid="line-snap"
                              onChange={e => setLineSnap(e.target.checked)} />
                            自动吸附
                          </label>}
                          <button type="button" className="line-action" disabled={locked || !!pendingEdit}
                            aria-pressed={detection === 'occlusion'} onClick={checkOcclusion}>
                            <Icon name="inspect" size={16}/>{detection === 'occlusion' ? '关闭咬合' : '查看咬合'}
                          </button>
                        </div>}
                      </div>
                      {marginStatus && <div className="warn-box" role="alert" data-testid="margin-status">{marginStatus}</div>}
                      {marginPoints && (marginExtras || seatBlocked || surveyError ? surveyPanel :
                        worst && !status && !marginStatus && (
                          <div className="margin-confirmation" role="status">
                            <Icon name="check" size={16}/>边缘就位检查通过
                          </div>
                        ))}
                      {mesh && importMode === 'prep' && (marginExtras || !marginPoints) ? (
                        <section className="panel section" data-testid="margin-panel">
                          <h2>
                            <span className="step-no">4</span>边缘线调整
                          </h2>
                          <button type="button" className="btn" disabled={!marginPoints}
                            onClick={() => setView({ id: 9 })}>聚焦牙位</button>
                          <div className="kv">
                            <span className="k">种子点</span>
                            <span className="v" data-testid="seed-point">
                              {seed ? fmtPoint(seed) : '—'}
                            </span>
                          </div>
                          <div className="kv">
                            <span className="k">插入轴</span>
                            <span className="v" data-testid="axis-vector">
                              {axis ? fmtPoint(axis) : '—'}
                            </span>
                          </div>
                          <p className="hint">
                            点击牙面可移动种子点。重新识别后可撤销。
                          </p>

                          <button
                            type="button"
                            className="btn"
                            data-testid="detect-btn"
                            disabled={!seed || !axis || locked}
                            onClick={() => {
                              if (seed && axis) void runDetect(seed, axis);
                            }}
                          >
                            {marginBusy ? '正在识别边缘线…' : '重新识别边缘线'}
                          </button>

                          {marginPoints && marginMeta ? (
                            <>
                              <dl className="stats" data-testid="margin-stats">
                                <div>
                                  <dt>采样点数</dt>
                                  <dd data-testid="margin-points">{pointCount}</dd>
                                </div>
                                <div>
                                  <dt>周长</dt>
                                  <dd data-testid="margin-length">{currentLength.toFixed(2)} mm</dd>
                                </div>
                                <div>
                                  <dt>控制点</dt>
                                  <dd data-testid="margin-handles">{handleCount}</dd>
                                </div>
                              </dl>
                              <div className="checks">
                                <label>
                                  <input
                                    type="checkbox"
                                    data-testid="toggle-margin"
                                    checked={marginEditMode}
                                    onChange={(e) => setMarginEditMode(e.target.checked)}
                                  />
                                  显示边缘线与控制点
                                </label>
                              </div>
                              {design && !marginEditMode ? (
                                <p className="hint">
                                  牙冠不透明显示时边缘线会被遮挡；勾选「显示边缘线与控制点」即可在牙冠上继续调整边缘线（调整后需重新生成）。
                                </p>
                              ) : null}
                            </>
                          ) : null}
                        </section>
                      ) : null}
                    </>
                  )}
                  {tool === 'shape' && design && (
                    <>
                      {' '}
                      <div className="transform-box" data-testid="shape-panel">
                        <h3>牙冠形态（解剖模板参数）</h3>
                        <label className="field">
                          <span>近远中宽度倍率</span>
                          <input
                            type="number"
                            step="0.01"
                            data-testid="shape-mesiodistal"
                            value={numValue(shapeDraft.mesiodistal, 3)}
                            onChange={(e) => patchShape('mesiodistal', e.target.value)}
                          />
                        </label>
                        <label className="field">
                          <span>颊舌向宽度倍率</span>
                          <input
                            type="number"
                            step="0.01"
                            data-testid="shape-buccolingual"
                            value={numValue(shapeDraft.buccolingual, 3)}
                            onChange={(e) => patchShape('buccolingual', e.target.value)}
                          />
                        </label>
                        <label className="field">
                          <span>牙冠高度倍率</span>
                          <input
                            type="number"
                            step="0.01"
                            data-testid="shape-height"
                            value={numValue(shapeDraft.height, 3)}
                            onChange={(e) => patchShape('height', e.target.value)}
                          />
                        </label>
                        <label className="field">
                          <span>咬合磨耗 (0–1)</span>
                          <input
                            type="number"
                            step="0.05"
                            data-testid="shape-wear"
                            value={numValue(shapeDraft.wear, 3)}
                            onChange={(e) => patchShape('wear', e.target.value)}
                          />
                        </label>
                        <label className="field">
                          <span>牙尖高度倍率</span>
                          <input
                            type="number"
                            step="0.01"
                            data-testid="shape-cusp"
                            value={numValue(shapeDraft.cuspHeight, 3)}
                            onChange={(e) => patchShape('cuspHeight', e.target.value)}
                          />
                        </label>
                        <div className="kv">
                          <span className="k">形态状态</span>
                          <span className="v" data-testid="shape-state">
                            {shapeBusy
                              ? '算法重算中…'
                              : shapeDirty
                                ? '已修改（未应用）'
                                : shapeIsDefault
                                  ? '默认形态'
                                  : '已应用自定义形态'}
                          </span>
                        </div>
                        {shapeStatus ? (
                          <div className="warn-box" data-testid="shape-status">
                            {shapeStatus}
                          </div>
                        ) : null}
                        <div className="row-actions">
                          <button
                            type="button"
                            className="btn primary"
                            data-testid="shape-apply"
                            disabled={!shapeDirty || shapeBusy || designBusy || transformBusy}
                            onClick={applyShape}
                          >
                            {shapeBusy ? '正在重算…' : '应用形态'}
                          </button>
                          <button
                            type="button"
                            className="btn"
                            data-testid="shape-reset"
                            disabled={shapeBusy || designBusy || (!shapeDirty && shapeIsDefault)}
                            onClick={resetShape}
                          >
                            恢复默认形态
                          </button>
                        </div>
                        <p className="hint">
                          由算法按 DentCraft anatomy 参数重建牙冠模板并重新装配（自动就位 + 厚度矫正 +
                          认证）；应用后会重置位置变换与雕刻。
                        </p>
                      </div>
                    </>
                  )}
                  {tool === 'transform' && (
                    <>
                      {' '}
                      {awaitingPick ? (
                        <div className="warn-box" data-testid="edit-pick-hint">
                          请在三维模型上点击要编辑的那颗牙冠（其余牙齿保持原样）
                        </div>
                      ) : null}
                      {editStatus ? (
                        <div className="warn-box" data-testid="edit-status">
                          {editStatus}
                        </div>
                      ) : null}
                      {editCrown ? (
                        <div className="transform-box" data-testid="edit-transform-panel">
                          <CrownTransformFields mode={transformMode} onMode={setTransformMode}
                            value={transform} onChange={patchTransform} />
                          <div className="kv">
                            <span className="k">变换状态</span>
                            <span className="v" data-testid="transform-state">
                              {transformBusy || editBusy
                                ? '算法重算中…'
                                : transformPending
                                  ? '预览中（未应用）'
                                  : sculptSteps > 0
                                    ? `网格已调整（${sculptSteps} 步）`
                                    : '原始位置'}
                            </span>
                          </div>
                          {transformStatus ? (
                            <div className="warn-box" data-testid="transform-status">
                              {transformStatus}
                            </div>
                          ) : null}
                          <div className="row-actions">
                            <button
                              type="button"
                              className="btn primary"
                              data-testid="transform-apply"
                              disabled={
                                !transformPending ||
                                editBusy ||
                                transformBusy ||
                                sculptBusy ||
                                exportBusy
                              }
                              onClick={() => void applyEditTransform()}
                            >
                              {transformBusy ? '正在写入…' : '应用变换并写入网格'}
                            </button>
                            <button
                              type="button"
                              className="btn"
                              data-testid="transform-reset"
                              disabled={!transformPending || transformBusy}
                              onClick={() => {
                                setTransform(IDENTITY_TRANSFORM);
                                setTransformStatus(null);
                              }}
                            >
                              重置预览
                            </button>
                          </div>
                          <p className="hint">
                            预览只作用于视图；“应用变换并写入网格”会把平移 / 旋转 /
                            缩放烘焙进导入牙冠的真实顶点（可撤销 / 重置）。
                          </p>
                        </div>
                      ) : design ? (
                        <div className="transform-box" data-testid="transform-panel">
                          <CrownTransformFields mode={transformMode} onMode={setTransformMode}
                            value={transform} onChange={patchTransform} />
                          <div className="kv">
                            <span className="k">变换状态</span>
                            <span className="v" data-testid="transform-state">
                              {transformBusy
                                ? '算法重算中…'
                                : transformPending
                                  ? '预览中（未应用）'
                                  : appliedCount > 0
                                    ? `已应用 ${appliedCount} 次`
                                    : '自动就位'}
                            </span>
                          </div>
                          {transformStatus ? (
                            <div className="warn-box" data-testid="transform-status">
                              {transformStatus}
                            </div>
                          ) : null}
                          <div className="row-actions">
                            <button
                              type="button"
                              className="btn primary"
                              data-testid="transform-apply"
                              disabled={!canApplyTransform}
                              onClick={() => void applyTransform(false)}
                            >
                              {transformBusy ? '正在重算…' : '应用变换并重算'}
                            </button>
                            <button
                              type="button"
                              className="btn"
                              data-testid="transform-reset"
                              disabled={!transformPending || transformBusy}
                              onClick={() => {
                                setTransform(IDENTITY_TRANSFORM);
                                setTransformStatus(null);
                              }}
                            >
                              重置预览
                            </button>
                          </div>
                          <button
                            type="button"
                            className="btn"
                            data-testid="transform-restore"
                            disabled={!canRestorePivot}
                            onClick={() => void applyTransform(true)}
                          >
                            恢复自动就位
                          </button>
                          <p className="hint">
                            在视口拖动坐标轴可实时预览；“应用变换并重算”会把变换参数交给算法重新生成牙冠（颈缘适配、厚度矫正、自交/水密认证），而不是简单移动旧网格。
                          </p>
                        </div>
                      ) : null}
                    </>
                  )}
                  {tool === 'sculpt' && (editCrown || design) && (
                    <div className="transform-box sculpt-panel" data-testid="sculpt-panel">
                      {brushRow}
                      {brushSize}
                      {brushOptions && <div className="brush-advanced" data-testid="brush-options">
                        <button className="line-action" data-testid="sculpt-toggle" disabled={locked}
                          onClick={toggleSculptMode}>{sculptMode ? '暂停笔刷' : '开启雕刻笔刷'}</button>
                        {brushProfileControls}
                        <div className="switch-row protection-mode" role="group" aria-label="修改保护">
                          <button data-testid="brush-paint" disabled={locked} aria-pressed={maskMode==='paint' && sculptMode}
                            onClick={()=>chooseBrush('paint')}><BrushIcon index={6}/>涂保护</button>
                          <button data-testid="brush-erase" disabled={locked} aria-pressed={maskMode==='erase' && sculptMode}
                            onClick={()=>chooseBrush('erase')}><BrushIcon index={7}/>擦保护</button>
                        </div>
                        <button className="line-action refine-patch" data-testid="brush-refine"
                          aria-pressed={refineMode && sculptMode} disabled={locked} onClick={()=>chooseBrush('refine')}>
                          优化局部网格
                        </button>
                      </div>}
                      {!brushOptions && maskMode && <p className="hint">当前工具 · {maskMode==='paint'?'涂保护':'擦保护'}</p>}
                      {protectionInfo}
                      {refineMode && <p className="hint">单击外冠，优化平缓、未保护区域的细长三角面。</p>}
                      {((!direct && design) || pairedCrown) && <>
                        <fieldset className="fit-inputs" disabled={locked || !!maskMode}>
                          <Stepper label="邻接距离" value={+contactDraft.proximal} min={-0.5} max={1}
                            change={n=>setContactDraft(d=>({...d,proximal:n.toFixed(2)}))}/>
                          <button className="fit-quick" type="button" title="查看邻接距离，展开后可切换近中与远中"
                            aria-label="查看邻接距离" disabled={!crownReview?.[nearSide]?.values}
                            aria-pressed={fitVisible && (fitView==='mesial'||fitView==='distal')}
                            onClick={()=>showGap(fitView==='distal'?'distal':nearSide)}><ContactIcon side="proximal"/></button>
                          <Stepper label="静态咬合距离" value={+contactDraft.occlusal} min={-0.5} max={2}
                            change={n=>setContactDraft(d=>({...d,occlusal:n.toFixed(2)}))}/>
                          <button className="fit-quick" type="button" title="查看静态咬合距离"
                            aria-label="查看静态咬合距离" disabled={!crownReview?.opposingValues}
                            aria-pressed={fitVisible && fitView==='antagonist'}
                            onClick={()=>showGap('antagonist')}><ContactIcon side="occlusal"/></button>
                        </fieldset>
                        {pairedCrown ? <button className="line-action contact-action" disabled={locked||!!maskMode||!contactDirty}
                          data-testid="record-contact" onClick={redoContact} title="仅更新复核目标，不自动修改牙冠">
                          <ContactIcon/>保存间距目标
                        </button> : <button className="line-action contact-action" data-testid="apply-contact"
                          title={!contactDirty && !canAdapt ? '缺少可靠邻牙分区，已暂停自动调整。可修改目标间距重新拟合。'
                            : contactDirty ? '按新间距重新拟合并保留雕刻' : '按当前目标间距调整邻接和咬合，保留壁厚和保护区域约束'}
                          disabled={locked || !!maskMode || (contactDirty ? !!designDisabled : !!pendingEdit || !canAdapt)}
                          onClick={contactDirty ? redoContact : ()=>void applyLocalEdit()}>
                          <ContactIcon/>{contactDirty?'应用间距并保留编辑':'按目标调整接触点'}
                        </button>}
                      </>}
                    </div>
                  )}

                  {(tool === 'deform' || tool === 'channel') && (
                    <>
                      {' '}
                      <div className="transform-box" data-testid="crown-edit-box">
                        {tool === 'deform' && <div className="switch-row">
                          <button aria-pressed={localDeform} disabled={locked} onClick={()=>{
                            setLocalDeform(true);setSculptMode(true)
                          }}>局部变形</button>
                          <button aria-pressed={!localDeform} disabled={locked}
                            onClick={()=>{setLocalDeform(false);setSculptMode(false)}}>整体变形</button>
                        </div>}
                        {tool === 'deform' && localDeform ? <>
                            <div className="switch-row arap-row" role="group" aria-label="局部变形方式">
                              {operations.map((kind,i)=><button key={kind} data-testid={'arap-'+kind}
                                aria-pressed={arapKind===kind} disabled={locked} onClick={()=>setArapKind(kind)}>
                                {['平移','旋转','缩放','沿咬合向'][i]}</button>)}
                            </div>
                            <BrushControls radius={sculptRadius} strength={sculptStrength} setRadius={setSculptRadius} setStrength={setSculptStrength}/>
                            <label className="brush-field">移动区<input type="range" min="10" max="65" step="1"
                              aria-label="移动区占半径比例" value={Math.round(coreRatio*100)} disabled={locked}
                              onChange={e=>setCoreRatio(+e.target.value/100)}/>
                              <output>{(coreRatio*sculptRadius).toFixed(2)} mm</output></label>
                            {(arapKind==='rotate' || arapKind==='occlusal') && <>
                              <div className="switch-row arap-row" role="group" aria-label="变形轴">
                                轴向{(['auto','x','y','z'] as const).map(k=><button key={k} disabled={locked}
                                  aria-pressed={basis===k} onClick={()=>setBasis(k)}>{k==='auto'?'自动':k.toUpperCase()}</button>)}
                              </div>
                              {basis==='auto' && <p className="hint">{direct
                                ? '按牙位估算为 '+(isUpperFdi(tooth)?'−Z':'+Z')+'，请核对导入方向。'
                                : '使用当前牙冠的咬合轴。'}</p>}
                            </>}
                            <p className="hint">{{
                              translate:'拖动牙尖或牙嵴，中心保形，周围牙面柔性跟随。',
                              rotate:'左右拖动，绕选定轴旋转。',
                              scale:'上拖放大，下拖缩小。',
                              occlusal:'上下拖动，沿选定轴升降咬合面。'
                            }[arapKind]}青色为移动区，蓝色为过渡区，圈外固定。</p>
                            {direct && !editCrown?.outerOffset && <p className="hint">未识别内冠分区，请避开内壁和颈缘，编辑后复核壁厚。</p>}
                          {sculptStatus && <p className="warn-box" data-testid="sculpt-status">{sculptStatus}</p>}
                        </> : tool === 'deform' ? (
                          <>
                            <div className="mode-row" role="group" aria-label="变形类型">
                              {(
                                [
                                  ['bulge', '膨隆'],
                                  ['taper', '收窄 / 外扩'],
                                  ['stretch', '拉伸 / 压缩'],
                                ] as [DeformKind, string][]
                              ).map(([k, label]) => (
                                <button
                                  key={k}
                                  type="button"
                                  className={`btn mode${deformKind === k ? ' active' : ''}`}
                                  data-testid={`deform-kind-${k}`}
                                  onClick={() => setDeformKind(k)}
                                >
                                  {label}
                                </button>
                              ))}
                            </div>
                            <label className="field">
                              <span>作用半径 (mm，0.5–12)</span>
                              <input
                                type="number"
                                step="0.1"
                                min="0.5"
                                max="12"
                                data-testid="deform-radius"
                                value={deformRadius}
                                onChange={(e) => {
                                  const v = Number(e.target.value);
                                  if (!Number.isFinite(v)) return;
                                  setDeformRadius(Math.min(12, Math.max(0.5, v)));
                                }}
                              />
                            </label>
                            <label className="field">
                              <span>变形量（膨隆 -2–2 mm；收窄 -0.6–0.6；拉伸 -0.6–1）</span>
                              <input
                                type="number"
                                step="0.05"
                                data-testid="deform-amount"
                                value={deformAmount}
                                onChange={(e) => {
                                  const v = Number(e.target.value);
                                  if (Number.isFinite(v)) setDeformAmount(v);
                                }}
                              />
                            </label>
                            <button
                              type="button"
                              className="btn"
                              data-testid="deform-btn"
                              disabled={
                                !crownBuffers || crownEditBusy || heatBusy || designBusy || transformBusy
                              }
                              onClick={() => void applyCrownDeform()}
                            >
                              {crownEditBusy ? '算法处理中…' : '应用牙冠变形'}
                            </button>
                          </>
                        ) : (
                          <>
                            {' '}
                            <Stepper label="预览高度" value={channelHeight} min={1} max={40} step={0.5} change={setChannelHeight}/>
                            <Stepper label="直径" value={channelRadius*2} min={1} max={7} step={0.1} change={n=>setChannelRadius(n/2)}/>
                            <p className="hint">点击冠面定位，拖动橙色端点调节倾角，Esc 取消拖动。应用后沿预览轴贯穿牙冠。</p>
                            <button type="button" className="btn" disabled={locked} onClick={resetChannel}>
                              居中并复正 · 当前倾角 {(Math.atan(Math.hypot(...channelTilt)) * 180 / Math.PI).toFixed(1)}°
                            </button>
                            <button
                              type="button"
                              className="btn"
                              data-testid="channel-btn"
                              disabled={
                                !showCrown || !crownBuffers || locked || heatBusy
                              }
                              onClick={() => void applyScrewChannel()}
                            >
                              {crownEditBusy ? '处理中…' : '应用'}
                            </button>
                          </>
                        )}
                        {crownEditStatus && <p className="warn-box" data-testid="crown-edit-status">{crownEditStatus}</p>}
                        {tool==='deform' && !localDeform && <p className="hint">易翻折区域会自动减小位移，应用后请复核厚度和咬合。</p>}
                        {tool==='deform' && !localDeform && crownEditStatus?.includes('网格折叠') &&
                          <button className="line-action" onClick={()=>{
                            setDeformAmount(deformAmount/2);
                            setCrownEditStatus('已减半变形量，请确认后再应用。');
                          }}>变形量减半</button>}
                      </div>
                    </>
                  )}
                </>
              )}
            </ToolPanel>
          )}
          {!wide && !toolsOpen && !inspectBoth && (
            <button className="dock-reopen reopen-tools" aria-label="展开工具" onClick={() => setToolsOpen(true)}>
              <Icon name="sliders" />
            </button>
          )}
          {!wide && !layerOpen && (
            <button className="dock-reopen" aria-label="展开图层" onClick={() => setLayerOpen(true)}>
              <Icon name="layers" />
            </button>
          )}
          {!wide && !toolsOpen && detection==='occlusion' && <div className="occlusion-float float-card">
            <strong>咬合检测</strong>
            <div className="inspect-body">{occlusionSummary}</div>
          </div>}
          {!status && editMessage && <div role="status" className="notice" data-testid={sculptStatus?'sculpt-status':'crown-edit-status'}>
            {editMessage}
            <button type="button" onClick={()=>sculptStatus?setSculptStatus(null):setCrownEditStatus(null)}>关闭</button>
          </div>}
          {status && (
            <div role="status" className={'notice ' + (locked ? 'working' : '')}>
              {locked && <i />}
              {status}
              {canPrintNow && (awaitingPick || designStatus || marginStatus) &&
                <button type="button" data-testid="print-without-crown"
                  onClick={()=>setAdjustArch(models.arch)}>仅生成一体牙模</button>}
              {error ? <button onClick={() => setError(null)}>关闭</button>
                : designStatus && !locked && <button onClick={()=>setDesignStatus(null)}>关闭</button>}
            </div>
          )}
          {tool === 'margin' && <MarginHelp />}
          <button
            className="expand"
            title={wide ? '退出全屏' : '全屏视图'}
            aria-label="全屏视图"
            onClick={() => setWide(!wide)}
          >
            <Icon name="full" />
          </button>
        </main>
      )}
      {details && <CaseDetails current={currentCase} models={models} plan={plan} direct={direct} paired={pairedCrown}
        fullArch={multiTooth} size={sizeText} triangles={mesh.triangleCount} locked={locked || !!pendingEdit}
        adjust={direct ? modelTab=>editRequirements(modelTab,true) : undefined}
        results={()=>openCasePanel('result')} error={error}/>}
      {!showSetup && !wide && !details && (
        <footer className={'case-bar' + (trimView && editing ? ' refine-bar' : '')}>
          {inOverview ? <span role="status" className={'case-note' + (savedVersion && savedVersion === crownBuffers?.positions ? ' saved' : '')}>
            {tooth} 号牙 · {pendingEdit ? pendingEdit + '未应用' : savedVersion && savedVersion === crownBuffers?.positions ? (pairedCrown?'双颌病例已保存至此浏览器':'单冠草稿已保存至此浏览器') : '本地案例'}
          </span>
            : editing ? <button className="exit-trim" disabled={locked} onClick={requestExit}>
              <Icon name="undo" size={16}/>{trimView ? '退出模型修整':'退出冠编辑'}
            </button> : <strong>{tooth} 号牙</strong>}
          {!inOverview && !editing && <span>定位目标牙</span>}
          {!inOverview && !editing && currentCase && mesh && <button className="edit-case-info" aria-label="案例详情"
            title="案例详情" disabled={locked || !!pendingEdit} onClick={()=>setDetailsOpen(true)}>
            <Icon name="file" size={16}/><span>案例详情</span></button>}
          <div />
          {editing && !trimView && !pendingEdit && !locked && needsContactReview &&
            <aside className="pending-edit" role="status">
              {review?.issues[0] ?? (reviewError?'复测失败':'正在复测邻接…')}
            </aside>}
          {placementJob && <aside className="placement-job" role="status">
            <progress aria-label="就位进度" value={placementJob.step-1} max={placementJob.count}/>
            <span>{placementJob.label} · {placementJob.step}/{placementJob.count}</span>
            <button type="button" onClick={()=>clientRef.current?.cancelPlacement()}>取消重算</button>
          </aside>}
          {editing && !trimView && pendingEdit && !transformBusy &&
            <aside className="pending-edit" role="status">
              {pendingEdit}未应用，请应用后保存
              <button disabled={locked} onClick={discardDraft}>放弃未应用修改</button>
            </aside>}
          {!editing && !trimView && (crownBuffers || selected) && <button
            className="occlusion-entry" disabled={locked || !!pendingEdit} aria-pressed={detection==='occlusion'}
            onClick={checkOcclusion}>
            <Icon name="inspect" size={16}/>{detection==='occlusion' ? '关闭咬合' : '查看咬合'}
          </button>}
          {inOverview && <button disabled={locked} onClick={settings}>设计需求</button>}
          {inOverview && pairedCrown && <button disabled={locked||!!pendingEdit} data-testid="save-registered-case"
            title="在本机浏览器保存双颌、原冠、编辑记录与设计需求" onClick={()=>void saveActiveCrown()}>{savingCrown?'保存中…':'保存病例'}</button>}
          {canPair && inOverview &&
            <button disabled={locked||!!pendingEdit} onClick={showPair} className="motion-entry"
              title="模型开合、前伸与左右侧移">动态咬合</button>}
          {trimView && !direct && selected && <button className="primary-action" data-testid="design-btn"
            title={(design || generatedForSelection.current ? '保存并重新生成 ' : '保存并生成 ') + tooth + ' 号牙冠' + (multiTooth ? '与牙模' : '')}
            disabled={locked || designDisabled} onClick={() => void runDesign()}>
            {designBusy ? '生成中…' : '保存'}
          </button>}
          {editing && !trimView && <button className="primary-action" disabled={locked || !crownBuffers || !!pendingEdit}
            data-testid="save-crown-draft" title={pairedCrown?'在本机浏览器保存双颌、原冠、编辑记录与设计需求':'在此浏览器保存当前单冠及保护区，可从设计需求继续编辑。上下颌、牙模和撤销历史不随草稿保存。'}
            onClick={()=>void saveActiveCrown()}>{savingCrown?'保存中…':'保存'}</button>}
          {inOverview && !crownBuffers && <button className="primary-action" disabled={locked || !selected}
            onClick={()=>chooseGroup(0)}>继续修整</button>}
          {(inOverview || inspectBoth) && crownBuffers && <button className="primary-action"
             disabled={locked} onClick={()=>openTool('export')}>{models.parts.length ? '下载牙冠与牙模' : '下载牙冠'} <Icon name="download" size={15}/></button>}
        </footer>
      )}
      {exitDialog}
      {dragging && <div className="drop-mask">松开导入 STL / PLY / OBJ</div>}
    </div>
  );
}
