import { useEffect, useRef } from 'react';
import * as THREE from 'three';
import { MarginProbe, type MarginScene } from '../viewer/MarginProbe';
import { MarginTube } from '../viewer/MarginTube';
import { MarginInk } from '../viewer/MarginInk';
import { DentalCameraControls } from '../viewer/DentalCameraControls';
import { DentalCamera } from '../viewer/DentalCamera';
import { SurfacePicker } from '../viewer/SurfacePicker';
import { PrintAssembly, type PrintLayer } from '../viewer/PrintAssembly';
import { standardDirections, standardDistance, visibleBounds } from '../viewer/standardView';
import { ChannelHandle } from '../viewer/ChannelHandle';
import { BrushPreview } from '../viewer/BrushPreview';
import { SectionContours, projectSection, moveSection, paintSection } from '../viewer/SectionGuide';
import type { MaskOperation } from '../features/crown-editor/crownBrush';
import { brushPick, StrokeSampler, strokeMetric, strokeSpacing, type BrushPick } from '../viewer/StrokeSampler';
import type { ChannelPreview, Point3, Tilt } from '../features/crown-editor/channel';
import { cachedSurface, prepareSurface } from '../features/margin-editor/marginSection';
import { TransformControls } from 'three/examples/jsm/controls/TransformControls.js';
import type { AxisAnalyzeResult, CrownPlacementData, MeshBuffers, OpenStlResult } from '../workers/worker';
import type { CrownTransform, TransformMode } from '../features/crown-editor/transform';

import type { SectionMark, SectionPlane } from '../features/inspection/sectionMeasure';

export type { PrintLayer };

interface ViewportProps {
  directionRef: { current: (() => number[] | undefined) | null };
  readings?: {values: Float32Array; prep:boolean; checkFront:boolean} | null;
  sinkLine?: {points:Float32Array;applied:boolean} | null;
  onSection?: (p:SectionPlane) => void;
  onSectionMove?: (p:SectionPlane) => void;
  sectionPlane?: SectionPlane | null;
  sectionMarks?: SectionMark[];
  sourceCounts: number[];
  patchFaces?: Uint32Array;
  colorArch: boolean;
  opposingSource: number;
  axisVector: number[] | null;
  channelPreview: ChannelPreview | null;
  selectedPart?: number;
  workingSide: number;
  tooth: number;
  crownPlacement?: CrownPlacementData;
  alpha: Record<string, number>;
  printLayers?: PrintLayer[];
  view: { id: number; animate?: boolean };
  mesh: OpenStlResult | null;
  inner: MeshBuffers | null;
  minimumShell?: (MeshBuffers & {uncertainFaces?:number}) | null;
  crown: MeshBuffers | null;
  showInner: boolean;
  showCrown: boolean;
  /** 是否显示导入的主网格（牙冠直接编辑模式下只显示牙冠对象，主网格仅用于取景） */
  showModel: boolean;
  crownXray: boolean;
  seed: [number, number, number] | null;
  marginPoints: Float32Array | null;
  marginHandles: number[];
  marginAxis: number[] | null;
  marginView: boolean;
  localOrbit: boolean;
  rotationSpeed: number;
  zoomSpeed: number;
  marginTool: 'point' | 'line';
  marginSnap: boolean;
  marginPending: boolean;
  sampleArch: boolean;
  onMarginEnd: (cancelled: boolean, reason?: string, endSample?: number | null) => void;
  /** 任务 6：边缘线编辑模式——即使牙冠不透明也强制显示边缘线与控制点 */
  marginEditMode: boolean;
  /** 牙冠当前算法就位原点（模型坐标，毫米），作为变换手柄的旋转/缩放枢轴 */
  crownPivot: [number, number, number] | null;
  /** 未确认的增量变换（预览） */
  crownTransform: CrownTransform;
  transformMode: TransformMode;
  transformEnabled: boolean;
  /** 任务 6：牙冠局部雕刻笔刷——开启时在牙冠表面按住左键拖动即形变表面 */
  crownOuterOffset: number;
  brushStamp: boolean;
  reliefBrush?: boolean;
  singleDab?: boolean;
  painting?: MaskOperation;
  crownMask?: Float32Array | null;
  updatingCrown?: boolean;
  brushStream?: {current: ((patches:Uint32Array[])=>void)|null};
  deformBrush: boolean;
  arapCore?: number;
  sculptStrength: number;
  sculptHardness: number;
  sculptFalloff: 'gaussian' | 'smoothstep';
  sculptMode: boolean;
  sculptRadius: number;
  /** 任务 9：选中目标牙的叠加网格（数据修整对象，贴合主模型显示编辑结果） */
  focus?: MeshBuffers | null;
  /** 任务 9：选中牙网格顶点色（就位道倒凹热力图） */
  focusColors?: Float32Array | null;
  flankFaces?: Uint32Array;
  survey?: AxisAnalyzeResult | null;
  /** 任务 9：牙冠顶点色（厚度 / 咬合热力图） */
  crownColors?: Float32Array | null;
  /** 任务 9：剖面图解线段（扁平 x1,y1,z1,x2,y2,z2 ...） */
  sectionSegments?: Float32Array | null;
  innerSegments?: Float32Array | null;
  prepSegments?: Float32Array | null;
  minimumSegments?: Float32Array | null;
  uncertainSegments?: Float32Array | null;
  opposingSegments?: Float32Array | null;
  /** 任务 9：模型编辑笔刷模式（点击目标牙表面触发 onReconBrush） */
  reconBrushMode?: boolean;
  onReconBrush?: (point: [number, number, number]) => void;
  onChannelPick?: (p: Point3) => void;
  onChannelTilt?: (tilt: Tilt) => void;
  onPickSeed?: (point: [number, number, number]) => void;
  onMoveHandle: (pointIndex: number, point: Point3, batch?: Point3[]) => void;
  onTransformChange: (t: CrownTransform) => void;
  onSculpt: (hit: Point3, delta: Point3, pick?: BrushPick, gesture?: [number,number]) => void;
  /** 一笔雕刻开始（按下）/结束（抬起），用于把多次形变合并为一条撤销记录 */
  onSculptStart: () => void;
  onSculptEnd: () => void;
}

interface Live extends MarginScene {
  invalidate?: () => void;
  preparing: number;
  onPrepared?: () => void;
  refreshHover?: () => void;
  readings: ViewportProps['readings'];
  marginView: boolean;
  marginPending: boolean;
  camera: DentalCamera | null;
  renderer: THREE.WebGLRenderer | null;
  controls: DentalCameraControls | null;
  transformControls: TransformControls | null;
  content: THREE.Group | null;
  meshObj: THREE.Mesh | null;
  print: PrintAssembly;
  innerObj: THREE.Mesh | null;
  crownObj: THREE.Mesh | null;
  /** 牙冠变换外层组（TransformControls 挂载对象；位于当前就位枢轴） */
  crownOuter: THREE.Group | null;
  crownPivot: THREE.Vector3 | null;
  /** 任务 9：选中目标牙的叠加网格对象 */
  focusObj: THREE.Mesh | null;
  /** 雕刻笔刷光标 */
  brush: BrushPreview | null;
  modelRadius: number;
  onMarginEnd: ViewportProps['onMarginEnd'];
  cancelMargin?: () => void;
  crownOuterOffset: number;
  brushStamp: boolean;
  singleDab: boolean;
  sculptMode: boolean;
  sculptRadius: number;
  arapCore?: number;
  showModel: boolean;
  channel?: ChannelHandle;
  onChannelPick?: ViewportProps['onChannelPick'];
  onChannelTilt?: ViewportProps['onChannelTilt'];
  onPickSeed?: ViewportProps['onPickSeed'];
  onMoveHandle: ViewportProps['onMoveHandle'];
  onTransformChange: (t: CrownTransform) => void;
  onSculpt: ViewportProps['onSculpt'];
  onSculptStart: () => void;
  onSculptEnd: () => void;
  reconBrushMode: boolean;
  onReconBrush: (point: [number, number, number]) => void;
}

function disposeObject(root: THREE.Object3D) {
  root.traverse((child) => {
    const node = child as THREE.Mesh;
    if (node.geometry) node.geometry.dispose();
    const mat = node.material as THREE.Material | THREE.Material[] | undefined;
    if (Array.isArray(mat)) mat.forEach((m) => m.dispose());
    else mat?.dispose();
  });
}

function toNdc(e: MouseEvent, renderer: THREE.WebGLRenderer, rect = renderer.domElement.getBoundingClientRect()): THREE.Vector2 {
  return new THREE.Vector2(
    ((e.clientX - rect.left) / rect.width) * 2 - 1,
    -((e.clientY - rect.top) / rect.height) * 2 + 1,
  );
}

function makeMeshObject(data: MeshBuffers, material: THREE.Material): THREE.Mesh {
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(data.positions, 3));
  geometry.setAttribute('normal', new THREE.BufferAttribute(data.normals, 3));
  geometry.setIndex(new THREE.BufferAttribute(data.indices, 1));
  geometry.computeBoundingSphere();
  return new THREE.Mesh(geometry, material);
}

export default function Viewport({
  directionRef, readings, sinkLine, onSection, onSectionMove,
  sectionPlane = null, sectionMarks = [],
  mesh,
  sourceCounts,
  patchFaces,
  colorArch,
  opposingSource,
  axisVector,
  channelPreview,
  onChannelPick,
  onChannelTilt,
  selectedPart,
  workingSide,
  tooth,
  crownPlacement,
  alpha,
  printLayers,
  view,
  inner,
  minimumShell = null,
  crown,
  showInner,
  showCrown,
  showModel,
  crownXray,
  seed,
  marginPoints,
  marginHandles,
  marginAxis,
  marginView,
  localOrbit = marginView,
  rotationSpeed = 1,
  zoomSpeed = 1,
  marginTool,
  marginSnap,
  marginPending,
  sampleArch,
  onMarginEnd,
  marginEditMode,
  crownPivot,
  crownTransform,
  transformMode,
  transformEnabled,
  crownOuterOffset = 0,
  brushStamp,
  reliefBrush = false,
  singleDab = false,
  painting,
  crownMask = null,
  updatingCrown = false,
  brushStream,
  deformBrush = false,
  arapCore = 0,
  sculptStrength = 0.6,
  sculptHardness,
  sculptFalloff,
  sculptMode,
  sculptRadius,
  focus = null,
  focusColors = null,
  flankFaces,
  survey = null,
  crownColors = null,
  sectionSegments = null,
  innerSegments = null, prepSegments = null, minimumSegments = null, uncertainSegments = null, opposingSegments = null,
  reconBrushMode = false,
  onReconBrush,
  onPickSeed,
  onMoveHandle,
  onTransformChange,
  onSculpt,
  onSculptStart,
  onSculptEnd,
}: ViewportProps) {
  const hostRef = useRef<HTMLDivElement>(null);
  const readingRef = useRef<HTMLOutputElement>(null);
  const liveRef = useRef<Live>({
    readings: null,
    preparing: 0,
    marginView: false,
    camera: null,
    renderer: null,
    controls: null,
    transformControls: null,
    content: null,
    meshObj: null,
    print: new PrintAssembly(),
    innerObj: null,
    crownObj: null,
    crownOuter: null,
    crownPivot: null,
    focusObj: null,
    brush: null,
    modelRadius: 1,
    handles: [],
    marginPoints: null,
    marginAxis: null,
    marginHandles: [],
    marginEditMode: false,
    marginTool: 'point',
    marginSnap: true,
    marginPending: false,
    onMarginEnd: () => {},
    crownOuterOffset: 0,
    brushStamp: false,
    singleDab: false,
    sculptMode: false,
    sculptRadius: 1.5,
    showModel: true,
    onMoveHandle: () => {},
    onTransformChange: () => {},
    onSculpt: () => {},
    onSculptStart: () => {},
    onSculptEnd: () => {},
    reconBrushMode: false,
    onReconBrush: () => {},
  });
  const lineRef = useRef<MarginTube | null>(null);
  const focusRef = useRef<THREE.Mesh | null>(null);
  const sectionRef = useRef<SectionContours | null>(null);
  const guideRef = useRef<SVGSVGElement>(null);
  const sectionState = useRef<{plane:SectionPlane|null; marks:SectionMark[]}>({plane:null,marks:[]});
  const guideDrag = useRef<{
    id:number; x:number; y:number; normal:THREE.Vector2; start:SectionPlane; preview:SectionPlane;
  }|null>(null);
  const probeRef = useRef<MarginProbe | null>(null);
  const handleGroupRef = useRef<THREE.Group | null>(null);
  const seedRef = useRef<THREE.Sprite | null>(null);
  const innerRef = useRef<THREE.Mesh | null>(null);
  const minimumRef = useRef<THREE.Mesh | null>(null);
  const crownRef = useRef<THREE.Mesh | null>(null);
  useEffect(()=>{
    if(!brushStream)return;
    brushStream.current=patches=>{
      const geometry=crownRef.current?.geometry;
      if(!geometry)return;
      liveRef.current.brush?.applyPatches(geometry,patches);
      liveRef.current.invalidate?.();
    };
    return ()=>{brushStream.current=null};
  },[brushStream]);
  const savedMarginView = useRef<{
    target: THREE.Vector3; orientation: THREE.Quaternion; distance: number;
  } | null>(null);
  const lastViewWasMargin = useRef(false);
  /** 牙冠变换外层组（用于清理与调试） */
  const crownRootRef = useRef<THREE.Group | null>(null);

  // 原生指针事件读取最新回调
  useEffect(() => {
    const live = liveRef.current;
    const plane = onSection ? null : sectionPlane;
    if (plane !== sectionState.current.plane) guideDrag.current = null;
    sectionState.current = {plane, marks:sectionMarks};
    if (!marginEditMode || !marginPoints || marginTool !== live.marginTool) {
      live.cancelMargin?.();
      probeRef.current?.hide();
    }
    live.marginPoints = marginPoints;
    live.marginAxis = marginAxis;
    live.marginHandles = marginHandles;
    live.marginEditMode = marginEditMode;
    live.marginTool = marginTool;
    live.marginSnap = marginSnap;
    live.marginPending = marginPending;
    live.marginView = marginView;
    if (live.controls) {
      live.controls.marginOrbit = localOrbit;
      live.controls.rotationSpeed = rotationSpeed;
      live.controls.zoomSpeed = zoomSpeed;
    }
    const changed = live.readings !== readings;
    if (changed && readingRef.current) readingRef.current.hidden = true;
    live.readings = readings;
    live.onMarginEnd = onMarginEnd;
    live.onPickSeed = onPickSeed;
    live.onChannelPick = onChannelPick;
    live.onChannelTilt = onChannelTilt;
    live.onMoveHandle = onMoveHandle;
    live.onTransformChange = onTransformChange;
    live.onSculpt = onSculpt;
    live.onSculptStart = onSculptStart;
    live.onSculptEnd = onSculptEnd;
    live.crownOuterOffset = crownOuterOffset;
    live.brushStamp = brushStamp;
    live.singleDab = singleDab;
    live.sculptMode = sculptMode;
    live.sculptRadius = sculptRadius;
    live.arapCore = arapCore;
    live.showModel = showModel;
    live.reconBrushMode = reconBrushMode;
    live.onReconBrush = onReconBrush ?? (() => {});
    if (changed && readings) live.refreshHover?.();
  });

  // 初始化场景（只做一次）
  useEffect(() => {
    const host = hostRef.current!;
    const live = liveRef.current;
    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0xf5f7fa);

    const camera = new DentalCamera();
    camera.up.set(0, 0, 1);
    camera.position.set(0, -120, 90);

    const renderer = new THREE.WebGLRenderer({ antialias: true });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    host.appendChild(renderer.domElement);

    const controls = new DentalCameraControls(camera, renderer.domElement);
    controls.marginOrbit = localOrbit;
    controls.rotationSpeed = rotationSpeed;
    controls.zoomSpeed = zoomSpeed;
    controls.smoothZoom = true;
    const picker = new SurfacePicker();

    scene.add(new THREE.HemisphereLight(0xffffff, 0xc3c9d2, 1.23));
    const key = new THREE.DirectionalLight(0xffffff, 2.0);
    key.position.set(120, -150, 180);
    scene.add(key);
    const fill = new THREE.DirectionalLight(0xf4f8ff, 1.24);
    fill.position.set(-140, 120, -80);
    scene.add(fill);
    const rim = new THREE.DirectionalLight(0xffffff, 0.8);
    rim.position.set(0, 200, -150);
    scene.add(rim);
    // Keep detail on the working wall while rotating under either arch.
    const inspectionLight = new THREE.DirectionalLight(0xfffaf3, 0.94);
    inspectionLight.position.set(-0.4, 0.48, 1);
    camera.add(inspectionLight, inspectionLight.target);
    scene.add(camera);

    const content = new THREE.Group();
    scene.add(content);
    const channel = new ChannelHandle();
    live.channel = channel;
    content.add(channel);

    const brush = new BrushPreview();
    brush.visible = false;
    content.add(brush);

    // 任务 5：牙冠变换手柄（移动 / 旋转 / 缩放），挂到当前就位枢轴组上
    const transformControls = new TransformControls(camera, renderer.domElement);
    transformControls.setSize(0.82);
    transformControls.setSpace('world');
    transformControls.setMode('translate');
    transformControls.addEventListener('dragging-changed', (event) => {
      const dragging = (event as unknown as { value: boolean }).value;
      controls.enabled = !dragging;
    });
    transformControls.addEventListener('objectChange', () => {
      const st = liveRef.current;
      const outer = st.crownOuter;
      const pivot = st.crownPivot;
      const tc = st.transformControls;
      if (!outer || !pivot || !tc) return;
      const axisName = tc.axis ?? 'XYZ';
      let scale = outer.scale.x;
      if (tc.mode === 'scale') {
        // 缩放模式统一为等比缩放：按拖动轴读取比例，并把预览对象归一到等比
        if (axisName === 'X') scale = outer.scale.x;
        else if (axisName === 'Y') scale = outer.scale.y;
        else if (axisName === 'Z') scale = outer.scale.z;
        else {
          const comps: number[] = [];
          if (axisName.includes('X')) comps.push(outer.scale.x);
          if (axisName.includes('Y')) comps.push(outer.scale.y);
          if (axisName.includes('Z')) comps.push(outer.scale.z);
          scale = comps.length > 0 ? comps.reduce((s, v) => s + v, 0) / comps.length : outer.scale.x;
        }
        scale = Math.min(2.0, Math.max(0.5, scale));
        outer.scale.setScalar(scale);
      }
      const euler = new THREE.Euler().setFromQuaternion(outer.quaternion, 'XYZ');
      st.onTransformChange({
        tx: outer.position.x - pivot.x,
        ty: outer.position.y - pivot.y,
        tz: outer.position.z - pivot.z,
        rx: THREE.MathUtils.radToDeg(euler.x),
        ry: THREE.MathUtils.radToDeg(euler.y),
        rz: THREE.MathUtils.radToDeg(euler.z),
        scale,
      });
    });
    scene.add(transformControls.getHelper());

    // React updates, camera input and transform handles share one frame request.
    // No render loop is needed while the viewport is stationary.
    let frame: number | null = null;
    const invalidate = () => {
      if (frame === null) frame = requestAnimationFrame(draw);
    };
    live.invalidate = invalidate;
    controls.onChange = invalidate;
    transformControls.addEventListener('change', invalidate);
    renderer.domElement.addEventListener('webglcontextrestored', invalidate);

    const resize = () => {
      const w = host.clientWidth || 1;
      const h = host.clientHeight || 1;
      probeRef.current?.hide();
      renderer.setSize(w, h, false);
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      invalidate();
    };
    resize();
    const ro = new ResizeObserver(resize);
    ro.observe(host);

    const probe = new MarginProbe(live, content, camera, renderer.domElement);
    probeRef.current = probe;
    const ink = new MarginInk();
    content.add(ink);
    let lastPointer: MouseEvent | null = null;
    let pendingHover = false;
    live.onPrepared = () => { if (pendingHover) invalidate(); };
    function draw() {
      frame = null;
      flushDrag();
      if (pendingHover && lastPointer && !controls.isNavigating && (controls.enabled || sculptRef.current?.stamp)) {
        pendingHover = false;
        inspectHover(lastPointer);
      }
      inspectionLight.visible = live.marginView;
      if (sectionRef.current) sectionRef.current.visible = !guideDrag.current;
      renderer.render(scene, camera);
      const {plane,marks} = sectionState.current;
      if (plane && guideRef.current) {
        const preview = guideDrag.current?.preview;
        const projection = projectSection(preview ?? plane, camera, content.position,
          host.clientWidth, host.clientHeight);
        paintSection(guideRef.current, projection, preview ? [] : marks);
      }
    }

    live.camera = camera;
    live.renderer = renderer;
    live.controls = controls;
    live.transformControls = transformControls;
    live.content = content;
    live.meshObj = null;
    live.innerObj = null;
    live.crownObj = null;
    live.crownOuter = null;
    live.crownPivot = null;
    live.focusObj = null;
    live.brush = brush;
    live.handles = [];

    // 原生指针事件：控制点拖动 + 种子点选择 + 牙冠雕刻笔刷
    const raycaster = new THREE.Raycaster();
    const pickEditable = (obj: THREE.Mesh) => {
      const hit = picker.pick(obj, raycaster);
      if (!hit) return null;
      // An aligned copy of the same tooth must not capture the stroke. An
      // opaque arch in front of it, however, must not allow painting through.
      for (const part of live.print.parts.values()) {
        if (part.visible && !part.material.transparent &&
            picker.blocked(part, raycaster, hit.distance - 0.02)) return null;
      }
      return hit;
    };
    type MarginDrag = {
      pointerId: number; sample: number; start: THREE.Vector3; loop: Float32Array;
      origin: THREE.Vector2; offset: THREE.Vector2; moved: boolean;
      last: THREE.Vector2; pending: THREE.Vector2[]; dirty: boolean;
      previous: THREE.Vector3; sampler?: StrokeSampler; focus: THREE.Mesh | null; touch:boolean;
    };
    const dragRef: { current: MarginDrag | null } = { current: null };
    const clickRef: { current: { x: number; y: number } | null } = { current: null };
    type Stroke = {
      pointerId: number; sampler: StrokeSampler; stamp: boolean; singleDab: boolean;
      topology: THREE.BufferGeometry['index'];
      metric: THREE.Vector2; lastCursor: THREE.Vector2;
      anchor: BrushPick; plane: THREE.Plane; last: THREE.Vector3;
    };
    const sculptRef: { current: Stroke | null } = { current: null };
    const camDir = new THREE.Vector3();

    /** 把笔刷光环放到牙冠表面命中点，并按表面法线取向；无命中时隐藏。 */
    const updateBrush = (hit: THREE.Intersection | null) => {
      const st = liveRef.current;
      const b = st.brush;
      if (!b) return;
      if (!st.sculptMode || !hit || !st.content) {
        b.visible = false;
        return;
      }
      const p = hit.point.clone().sub(st.content.position);
      b.position.copy(p);
      b.scale.setScalar(Math.max(st.sculptRadius, 0.05));
      if (hit.face && st.crownObj) {
        const local = st.crownObj.worldToLocal(hit.point.clone());
        b.project(st.crownObj.geometry, local, hit.face, st.crownOuterOffset);
      }
      const normal = hit.normal ?? hit.face?.normal;
      const n = normal
        ? normal.clone().transformDirection(hit.object.matrixWorld)
        : new THREE.Vector3(0, 0, 1);
      if (n.lengthSq() < 1e-8) n.set(0, 0, 1);
      b.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), n);
      b.visible = true;
    };

    const hideHover = () => {
      pendingHover = false;
      if (readingRef.current) readingRef.current.hidden = true;
      if (!dragRef.current) probe.hide();
      if (!sculptRef.current) updateBrush(null);
      invalidate();
    };
    const queueHover = () => {
      if (!lastPointer || !controls.enabled || controls.isNavigating ||
          (!live.sculptMode && !probe.enabled && !live.readings)) return;
      pendingHover = true;
      invalidate();
    };
    live.refreshHover = queueHover;
    function closeDrag(cancelled: boolean, reason?: string) {
      const drag = dragRef.current;
      if (!drag) return;
      const anchor = !cancelled && drag.sampler && drag.moved
        ? probe.pick(drag.last,drag.touch,drag.previous) : null;
      ink.reset();
      dragRef.current = null;
      controls.enabled = true;
      if (renderer.domElement.hasPointerCapture(drag.pointerId)) renderer.domElement.releasePointerCapture(drag.pointerId);
      if (cancelled || !lastPointer) hideHover();
      else queueHover();
      live.onMarginEnd(cancelled, reason, anchor?.sample ?? null);
      invalidate();
    }
    live.cancelMargin = () => closeDrag(true);

    // Accumulate coalesced pointer events before the next render. Raycast
    // samples along the screen path, never interpolate across a hidden surface.
    function advanceMargin(drag: MarginDrag, event: PointerEvent) {
      lastPointer = event.pointerType === 'touch' ? null : event;
      const rect = renderer.domElement.getBoundingClientRect();
      const append = (e: MouseEvent) => {
        if (!drag.moved && Math.hypot(e.clientX-drag.origin.x, e.clientY-drag.origin.y)<2) return;
        const next = toNdc(e, renderer, rect).add(drag.offset);
        if (drag.last.equals(next)) return;
        if (!(Math.abs(next.x)<=1 && Math.abs(next.y)<=1)) {
          closeDrag(true);
          return;
        }
        drag.moved = drag.dirty = true;
        drag.sampler?.append(next, cursor => drag.pending.push(cursor));
        drag.last.copy(next);
      };
      if (drag.sampler) for (const part of event.getCoalescedEvents?.() ?? []) {
        append(part);
        if (!dragRef.current) return;
      }
      append(event);
    }
    function flushDrag() {
      const drag = dragRef.current;
      if (!drag?.dirty) return;
      drag.dirty = false;
      if (!probe.enabled || live.focusObj !== drag.focus) return closeDrag(true);
      if (!drag.sampler) {
        const point = probe.inspect(drag.last,drag);
        if (!point) return closeDrag(true,'控制点已离开可见牙面，已恢复原边缘线。');
        live.onMoveHandle(drag.sample, point.toArray());
        return;
      }
      const pending = drag.pending;
      if (!pending.length || pending[pending.length-1].distanceToSquared(drag.last)>1e-16) pending.push(drag.last);
      const batch: Point3[] = [];
      const previous = drag.previous.clone();
      for (let i=0; i<pending.length; i++) {
        const hit = probe.inspect(pending[i],drag,false,i===pending.length-1);
        // A large depth change across a 0.08 mm screen step can be a jump
        // to a different tooth wall. Never bridge it with a fitted curve.
        if (!hit || hit.distanceTo(drag.previous)>0.8)
          return closeDrag(true,'重描跨过遮挡或离开牙面，已恢复原线。请旋转至可见角度后分段描画。');
        batch.push(hit.toArray());
        drag.previous.copy(hit);
      }
      pending.length = 0;
      ink.append(previous,batch);
      live.onMoveHandle(drag.sample, batch[batch.length-1], batch);
    }
    controls.onNavigationChange = moving => {
      if (moving) hideHover();
      else queueHover();
    };

    // Sample a single cursor position per frame. Never decimate actual edits.
    function inspectHover(event: MouseEvent) {
      const cursor = toNdc(event, renderer);
      const { crownObj, focusObj, meshObj, readings, sculptMode } = live;
      const label = readingRef.current;
      if (label) label.hidden = true;
      if (Math.abs(cursor.x) > 1 || Math.abs(cursor.y) > 1) {
        updateBrush(null);
        return;
      }
      // Hover can wait for the remaining index slices. Presses and drags use
      // the complete geometry immediately, even during warmup.
      if (probe.enabled && !sculptMode) {
        if (live.preparing && (!cachedSurface(focusObj!.geometry) ||
            (meshObj?.visible && !cachedSurface(meshObj.geometry)))) pendingHover = true;
        else probe.inspect(cursor);
      }
      if (!sculptMode && !readings) return;
      raycaster.setFromCamera(cursor, camera);
      const brushHit = sculptMode && crownObj ? pickEditable(crownObj) : null;
      if (sculptMode) updateBrush(brushHit);
      if (!readings || !label) return;
      const obj = readings.prep ? focusObj : crownObj;
      if (!obj?.visible) return;
      const hit = sculptMode && obj === crownObj ? brushHit : pickEditable(obj);
      if (!hit?.face || !hit.barycoord) return;
      if (readings.checkFront && meshObj?.visible) {
        if (live.preparing && !cachedSurface(meshObj.geometry)) {
          pendingHover = true;
          return;
        }
        if (picker.blocked(meshObj, raycaster, hit.distance - 0.02)) return;
      }
      const { a, b, c } = hit.face, weights = hit.barycoord, values = readings.values;
      const mm = weights.x * values[a] + weights.y * values[b] + weights.z * values[c];
      if (!Number.isFinite(mm)) return;
      const box = host.getBoundingClientRect();
      label.textContent = mm.toFixed(2) + ' mm';
      const x = event.clientX - box.left, y = event.clientY - box.top;
      const left = x > box.width - 145, below = y < 58;
      label.className = 'probe-reading' + (left ? ' to-left' : '') + (below ? ' below' : '');
      label.style.left = x + (left ? -44 : 44) + 'px';
      label.style.top = y + (below ? 32 : -32) + 'px';
      label.hidden = false;
    }

    const onPointerDown = (e: PointerEvent) => {
      if (e.target !== renderer.domElement) return;
      lastPointer = e.pointerType === 'touch' ? null : e;
      pendingHover = false;
      if (readingRef.current) readingRef.current.hidden = true;
      const st = liveRef.current;
      if (!st.meshObj || !st.camera || !st.renderer || !st.controls) return;
      clickRef.current = null;
      // Alt + 左键允许在牙冠、边缘线控制点或变换手柄上直接翻转视图。
      if (!e.isPrimary || e.button !== 0 || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
      if (st.onChannelTilt && channel.visible) {
        raycaster.setFromCamera(toNdc(e, renderer), camera);
        if (channel.begin(e.pointerId, raycaster, camera)) {
          e.preventDefault();
          e.stopPropagation();
          controls.enabled = false;
          renderer.domElement.setPointerCapture(e.pointerId);
          invalidate();
          return;
        }
      }
      // 任务 9：模型编辑笔刷——只记录点击，抬起时命中选择牙表面施加笔刷
      if (st.reconBrushMode) {
        clickRef.current = { x: e.clientX, y: e.clientY };
        return;
      }
      // 任务 6：雕刻模式——按住牙冠表面开始一笔雕刻
      if (st.sculptMode) {
        if (!st.crownObj || !st.crownObj.visible || !st.content) return;
        const cursor = toNdc(e, st.renderer);
        raycaster.setFromCamera(cursor, st.camera);
        const hit = pickEditable(st.crownObj);
        const anchor = hit && brushPick(hit);
        if (!hit || !anchor) return;
        const normal = st.camera.getWorldDirection(camDir).clone().negate();
        const plane = new THREE.Plane().setFromNormalAndCoplanarPoint(normal, hit.point);
        const spacing = strokeSpacing(st.sculptRadius);
        const metric = strokeMetric(st.camera, hit.point);
        const sampler = new StrokeSampler(cursor, metric,
          st.brushStamp ? spacing : Math.min(spacing, st.arapCore ? 0.05 : 0.2));
        const local = st.crownObj.worldToLocal(hit.point.clone());
        sculptRef.current = {
          metric, lastCursor:cursor.clone(),
          last: local, anchor, sampler, stamp: st.brushStamp, plane, pointerId: e.pointerId,
          topology: st.crownObj.geometry.index, singleDab: st.singleDab,
        };
        e.preventDefault();
        e.stopPropagation();
        renderer.domElement.setPointerCapture(e.pointerId);
        st.controls.enabled = false;
        st.onSculptStart();
        if (st.brushStamp) st.onSculpt(local.toArray(), [0, 0, 0], anchor);
        updateBrush(hit);
        invalidate();
        return;
      }
      // 变换手柄正在交互（悬停命中坐标轴或拖动中）时不触发控制点拖动/种子点选择
      const tc = st.transformControls;
      if (tc && tc.object !== undefined && (tc.axis !== null || tc.dragging)) return;
      if (probe.enabled) {
        if (st.marginPending || e.target !== st.renderer.domElement) return;
        const cursor = toNdc(e, st.renderer);
        const touch = e.pointerType === 'touch';
        const pick = probe.pick(cursor, touch);
        if (pick) {
          pendingHover = false;
          const last = cursor.clone().add(pick.offset);
          const sampler = st.marginTool === 'line'
            ? new StrokeSampler(last, strokeMetric(camera,pick.point.clone().add(content.position)),0.08)
            : undefined;
          // The pencil starts on the picked edge but then follows the actual
          // cursor. Only a control handle keeps its original grab offset.
          dragRef.current = { sample: pick.sample, start: pick.point, offset: sampler ? new THREE.Vector2() : pick.offset,
            pointerId: e.pointerId, loop: st.marginPoints!, focus: st.focusObj,
            sampler, touch, last, pending: [], dirty: false, previous: pick.point.clone(),
            origin: new THREE.Vector2(e.clientX, e.clientY), moved: false };
          probe.inspect(cursor, undefined, touch);
          invalidate();
          e.preventDefault();
          e.stopPropagation();
          st.renderer.domElement.setPointerCapture(e.pointerId);
          st.controls.enabled = false;
          return;
        }
      }
      clickRef.current = { x: e.clientX, y: e.clientY };
    };

    function advanceStroke(stroke: Stroke, event: PointerEvent, ending = false) {
      // Local edge changes invalidate the original triangle locator.
      if (stroke.singleDab) return;
      const obj = live.crownObj;
      if (!live.sculptMode || !obj?.visible || live.brushStamp !== stroke.stamp ||
          obj.geometry.index !== stroke.topology) return;
      const rect = renderer.domElement.getBoundingClientRect();
      if (!rect.width || !rect.height) return;
      const emit = (cursor: THREE.Vector2) => {
        if (stroke.stamp && (Math.abs(cursor.x) > 1 || Math.abs(cursor.y) > 1)) return;
        raycaster.setFromCamera(cursor, camera);
        if (stroke.stamp) {
          // A chord between surface hits could cut through a cusp or bridge a gap.
          const hit = pickEditable(obj);
          const pick = hit && brushPick(hit);
          if (hit && pick) live.onSculpt(obj.worldToLocal(hit.point.clone()).toArray(), [0, 0, 0], pick);
          return;
        }
        // A pull keeps its original material point, including off the silhouette.
        const next = raycaster.ray.intersectPlane(stroke.plane, new THREE.Vector3());
        if (!next) return;
        obj.worldToLocal(next);
        const delta = next.clone().sub(stroke.last);
        if (delta.length() < 1e-7) return;
        const gesture = cursor.clone().sub(stroke.lastCursor).multiply(stroke.metric);
        stroke.lastCursor.copy(cursor);
        live.onSculpt(stroke.last.toArray(), delta.toArray(), stroke.anchor, gesture.toArray());
        stroke.last.copy(next);
        brush.position.copy(next);
      };
      for (const point of event.getCoalescedEvents?.() ?? []) {
        stroke.sampler.append(toNdc(point, renderer, rect), emit);
      }
      const cursor = toNdc(event, renderer, rect);
      stroke.sampler.append(cursor, emit);
      // Flush the actual release position for pulls. A full-strength dab
      // below the spacing threshold would double a short click.
      if (ending && !stroke.stamp) emit(cursor);
      if (!ending && stroke.stamp) {
        lastPointer = event;
        pendingHover = true;
      }
      invalidate();
    }

    const onPointerMove = (e: PointerEvent) => {
      const st = liveRef.current;
      if (!e.isPrimary) return;
      const click = clickRef.current;
      if (click && Math.hypot(e.clientX - click.x, e.clientY - click.y) > 4) clickRef.current = null;
      if (!st.meshObj || !st.camera || !st.renderer || !st.content) return;
      if (channel.pointerId !== undefined) {
        if (e.pointerId !== channel.pointerId) return;
        raycaster.setFromCamera(toNdc(e, renderer), camera);
        const tilt = channel.move(raycaster);
        if (tilt) st.onChannelTilt?.(tilt);
        e.preventDefault();
        return;
      }
      const sculpt = sculptRef.current;
      if (sculpt) {
        if (e.pointerId !== sculpt.pointerId) return;
        advanceStroke(sculpt, e);
        e.preventDefault();
        return;
      }
      const drag = dragRef.current;
      if (!drag) {
        if (e.target !== renderer.domElement || e.pointerType === 'touch') return;
        lastPointer = e;
        if (!e.buttons) queueHover();
        return;
      }
      if (drag.pointerId !== e.pointerId) return;
      advanceMargin(drag,e);
      invalidate();
    };

    const finishChannel = (cancel: boolean) => {
      const id = channel.pointerId;
      if (id === undefined) return;
      const initial = channel.finish();
      if (cancel && initial) live.onChannelTilt?.(initial.tilt);
      controls.enabled = true;
      if (renderer.domElement.hasPointerCapture(id)) renderer.domElement.releasePointerCapture(id);
      invalidate();
    };

    const onPointerUp = (e: PointerEvent) => {
      if (!e.isPrimary) return;
      const st = liveRef.current;
      if (channel.pointerId !== undefined) {
        if (channel.pointerId === e.pointerId) finishChannel(e.type === 'pointercancel');
        return;
      }
      if (e.type === 'pointercancel') {
        clickRef.current = null;
        lastPointer = null;
        pendingHover = false;
      } else if (e.target === renderer.domElement && e.pointerType !== 'touch') lastPointer = e;
      if (sculptRef.current) {
        if (e.pointerId !== sculptRef.current.pointerId) return;
        if (e.type !== 'pointercancel') advanceStroke(sculptRef.current, e, true);
        sculptRef.current = null;
        if (renderer.domElement.hasPointerCapture(e.pointerId)) renderer.domElement.releasePointerCapture(e.pointerId);
        if (st.controls) st.controls.enabled = true;
        st.onSculptEnd();
        if (e.type === 'pointercancel' || e.pointerType === 'touch' || !lastPointer) hideHover();
        else queueHover();
        return;
      }
      const drag = dragRef.current;
      if (drag) {
        if (drag.pointerId !== e.pointerId) return;
        const end = toNdc(e, renderer);
        const cancel = e.type === 'pointercancel' || Math.abs(end.x) > 1 || Math.abs(end.y) > 1;
        if (!cancel) {
          advanceMargin(drag,e);
          flushDrag();
        }
        closeDrag(cancel);
        return;
      }
      if (st.sculptMode) return;
      const click = clickRef.current;
      clickRef.current = null;
      if (!click || !st.meshObj || !st.camera || !st.renderer || !st.content) return;
      if (Math.hypot(e.clientX - click.x, e.clientY - click.y) > 4) return;
      if (!st.onChannelPick && !st.reconBrushMode && !st.onPickSeed) return;
      raycaster.setFromCamera(toNdc(e, st.renderer), st.camera);
      if (st.onChannelPick && st.crownObj?.visible) {
        const hit = pickEditable(st.crownObj);
        if (hit && !(st.meshObj.visible && picker.blocked(st.meshObj, raycaster, hit.distance - 0.02))) {
          const p = hit.point.clone().sub(st.content.position);
          st.onChannelPick([p.x, p.y, p.z]);
        }
        return;
      }
      // 任务 9：模型编辑笔刷命中选中牙（叠加网格优先）后回调笔刷中心点
      if (st.reconBrushMode) {
        if (!st.focusObj?.visible) return;
        const hit = pickEditable(st.focusObj);
        if (!hit) return;
        const fp = hit.point.clone().sub(st.content.position);
        st.onReconBrush([fp.x, fp.y, fp.z]);
        return;
      }
      const hit = pickEditable(st.focusObj ?? st.meshObj);
      if (!hit) return;
      const p = hit.point.sub(st.content.position);
      st.onPickSeed?.([p.x, p.y, p.z]);
    };

    const onDoubleClick = (event: MouseEvent) => {
      if (event.button !== 0 || event.altKey || event.ctrlKey || event.shiftKey || event.metaKey ||
          !controls.enabled || live.sculptMode || live.onPickSeed || live.reconBrushMode ||
          live.onChannelPick || live.marginEditMode || transformControls.object) return;
      raycaster.setFromCamera(toNdc(event, renderer), camera);
      let closest: THREE.Intersection | null = null;
      for (const obj of [live.crownObj, live.innerObj, live.focusObj, live.meshObj, ...live.print.parts.values()]) {
        if (!obj?.visible) continue;
        const hit = picker.pick(obj, raycaster);
        if (hit && (!closest || hit.distance < closest.distance)) closest = hit;
      }
      if (closest) controls.focusAt(closest.point);
    };

    const cancelDrag = (event: Event) => {
      if (event instanceof KeyboardEvent && event.key !== 'Escape') return;
      if (event.type === 'lostpointercapture' && event instanceof PointerEvent &&
          sculptRef.current?.pointerId === event.pointerId) {
        sculptRef.current = null;
        controls.enabled = true;
        live.onSculptEnd();
        hideHover();
      }
      if (channel.pointerId !== undefined && (!(event instanceof PointerEvent) || event.pointerId === channel.pointerId)) {
        finishChannel(true);
      }
      const drag = dragRef.current;
      if (!drag || (event instanceof PointerEvent && event.pointerId !== drag.pointerId)) return;
      closeDrag(true);
    };

    const onPointerLeave = () => {
      lastPointer = null;
      hideHover();
    };

    const onWheel = (event: WheelEvent) => {
      if (controls.enabled) lastPointer = event;
    };
    const onBlur = (event: Event) => {
      clickRef.current = null;
      onPointerLeave();
      controls.stopNavigation();
      cancelDrag(event);
      if (sculptRef.current) {
        sculptRef.current = null;
        controls.enabled = true;
        updateBrush(null);
        live.onSculptEnd();
      }
    };

    host.addEventListener('pointerdown', onPointerDown, true);
    renderer.domElement.addEventListener('dblclick', onDoubleClick);
    renderer.domElement.addEventListener('wheel', onWheel, { passive: true });
    host.addEventListener('pointerleave', onPointerLeave);
    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', onPointerUp);
    window.addEventListener('pointercancel', onPointerUp);
    window.addEventListener('blur', onBlur);
    window.addEventListener('keydown', cancelDrag);
    renderer.domElement.addEventListener('lostpointercapture', cancelDrag);

    const layerInfo = () => ({
      minimum: !!minimumRef.current?.visible,
      hasMinimum: !!minimumRef.current,
      minimumOpacity: (Array.isArray(minimumRef.current?.material)
        ? minimumRef.current.material[0] : minimumRef.current?.material)?.opacity ?? 0,
      minimumFaces: (minimumRef.current?.geometry.index?.count ?? 0)/3,
      marginVisible: !!lineRef.current?.visible,
      marginOpacity: lineRef.current?.material.opacity ?? 0,
    });
    (window as unknown as Record<string, unknown>).__aierViewport = {
      projectionInfo: () => ({
        parallel:camera.isOrthographicCamera, heightMm:camera.top-camera.bottom,
        near:camera.near, far:camera.far, standoff:camera.position.distanceTo(controls.target),
        scanSides: Array.isArray(live.meshObj?.material) ? live.meshObj.material.map(m=>m.side) : [],
      }),
      printInfo: () => Array.from(live.print.parts, ([key, part]) => ({
        key, visible: part.visible, opacity: part.material.opacity,
        faces: part.geometry.index!.count / 3, toScan: part.matrix.toArray(),
      })),
      visibility: () => {
        const st = liveRef.current;
        return {
          ...layerInfo(),
          model: st.meshObj?.visible ?? false,
          inner: st.innerObj?.visible ?? false,
          crown: st.crownObj?.visible ?? false,
          hasInner: !!st.innerObj,
          hasCrown: !!st.crownObj,
          inkSegments: ink.visible ? ink.geometry.instanceCount : 0,
          sectionVisible: probe.sectionVisible,
          handlesVisible: !!handleGroupRef.current?.visible,
        };
      },
      handleScreenPositions: () => {
        const st = liveRef.current;
        if (!st.camera || !st.renderer) return [];
        const rect = st.renderer.domElement.getBoundingClientRect();
        const v = new THREE.Vector3();
        return st.handles.map((h) => {
          h.getWorldPosition(v);
          v.project(st.camera!);
          return [
            rect.left + (v.x * 0.5 + 0.5) * rect.width,
            rect.top + (-v.y * 0.5 + 0.5) * rect.height,
          ];
        });
      },
      /** 任务 5：当前变换手柄状态（供界面调试与自动化验收读取） */
      transformInfo: () => {
        const st = liveRef.current;
        const tc = st.transformControls;
        const outer = st.crownOuter;
        const pivot = st.crownPivot;
        if (!tc || !outer || !pivot) return null;
        const e = new THREE.Euler().setFromQuaternion(outer.quaternion, 'XYZ');
        return {
          attached: tc.object === outer,
          helperVisible: tc.getHelper().visible,
          mode: tc.mode,
          axis: tc.axis,
          dragging: tc.dragging,
          pivot: [pivot.x, pivot.y, pivot.z],
          position: [outer.position.x - pivot.x, outer.position.y - pivot.y, outer.position.z - pivot.z],
          eulerDeg: [
            THREE.MathUtils.radToDeg(e.x),
            THREE.MathUtils.radToDeg(e.y),
            THREE.MathUtils.radToDeg(e.z),
          ],
          scale: outer.scale.x,
        };
      },
      /** 变换手柄某轴（X/Y/Z/XYZ 等）当前可点击位置（屏幕坐标），用于自动化拖动验证 */
      gizmoScreenPoint: (axis: string) => {
        const st = liveRef.current;
        const tc = st.transformControls;
        if (!tc || tc.object === undefined || !st.camera || !st.renderer) return null;
        const helper = tc.getHelper();
        const gizmo = helper.children[0] as unknown as {
          picker?: Record<string, THREE.Group>;
        };
        const picker = gizmo.picker?.[tc.mode];
        if (!picker) return null;
        scene.updateMatrixWorld(true);
        const handle = picker.children.find((c) => c.name === axis && c.visible && c.scale.x > 1e-6);
        if (!handle) return null;
        const geo = (handle as THREE.Mesh).geometry as THREE.BufferGeometry;
        // geometry 的偏移已在 setupGizmo 中烘焙进顶点，取可点击区域的中心（旋转模式取圆环上的顶点）
        const local = new THREE.Vector3();
        if (tc.mode === 'rotate') {
          const pos = geo.getAttribute('position') as THREE.BufferAttribute;
          local.fromBufferAttribute(pos, 0);
        } else {
          if (!geo.boundingBox) geo.computeBoundingBox();
          geo.boundingBox!.getCenter(local);
        }
        const v = handle.localToWorld(local.clone());
        v.project(st.camera);
        const rect = st.renderer.domElement.getBoundingClientRect();
        return [rect.left + (v.x * 0.5 + 0.5) * rect.width, rect.top + (-v.y * 0.5 + 0.5) * rect.height];
      },
      /** 任务 6：雕刻笔刷状态（供界面调试与自动化验收读取） */
      sculptInfo: () => {
        const st = liveRef.current;
        const b = st.brush;
        return {
          enabled: st.sculptMode,
          cursorVisible: b?.visible ?? false,
          positionVersion: (st.crownObj?.geometry.attributes.position as THREE.BufferAttribute | undefined)?.version,
          maskVisible: b?.maskVisible ?? false,
          cursorPosition: b && b.visible ? [b.position.x, b.position.y, b.position.z] : null,
          radius: st.sculptRadius,
        };
      },
      /** 当前可见（未被模型遮挡）的控制点屏幕坐标：供大牙列模型下定位可拖动的控制点 */
      visibleHandleScreenPositions: () => {
        const st = liveRef.current;
        if (!st.camera || !st.renderer || !st.meshObj) return [];
        const rect = st.renderer.domElement.getBoundingClientRect();
        const rc = new THREE.Raycaster();
        const world = new THREE.Vector3();
        const out: number[][] = [];
        // 选中牙存在时只以选中牙网格做遮挡测试：整口网格含对颌牙，会从相机方向把选中牙的控制点全挡住
        const targetObj = st.focusObj && st.focusObj.visible ? st.focusObj : st.meshObj;
        for (const h of st.handles) {
          h.getWorldPosition(world);
          const p = world.clone().project(st.camera);
          const sx = rect.left + (p.x * 0.5 + 0.5) * rect.width;
          const sy = rect.top + (-p.y * 0.5 + 0.5) * rect.height;
          rc.setFromCamera(
            new THREE.Vector2(
              ((sx - rect.left) / rect.width) * 2 - 1,
              -(((sy - rect.top) / rect.height) * 2 - 1),
            ),
            st.camera,
          );
          const hits = rc.intersectObject(targetObj, false);
          if (hits.length === 0 || hits[0].point.distanceTo(world) < 1.5) out.push([sx, sy]);
        }
        return out;
      },
      /** 任务 9：热力图 / 剖面 / 叠加网格渲染状态（供界面调试与自动化验收读取） */
      heatInfo: () => {
        const st = liveRef.current;
        const crown = st.crownObj;
        const focus = st.focusObj;
        const crownGeo = crown?.geometry as THREE.BufferGeometry | undefined;
        const crownMat = crown?.material as THREE.MeshStandardMaterial | undefined;
        const focusGeo = focus?.geometry as THREE.BufferGeometry | undefined;
        const focusMat = focus?.material as THREE.MeshStandardMaterial | undefined;
        return {
          ...layerInfo(),
          crownColored: !!crownMat?.vertexColors,
          scanColorCount: st.meshObj?.geometry.getAttribute('color')?.count ?? 0,
          crownColorCount: crownGeo?.getAttribute('color')?.count ?? 0,
          focusColored: !!focusMat?.vertexColors,
          flankFaceCount: ((focus?.getObjectByName('flank') as THREE.Mesh|undefined)?.geometry.index?.count??0)/3,
          focusColorCount: focusGeo?.getAttribute('color')?.count ?? 0,
          hasFocus: !!focus,
          sectionCount: sectionRef.current?.count('crown') ?? 0,
          innerSectionCount: sectionRef.current?.count('inner') ?? 0,
          prepSectionCount: sectionRef.current?.count('prep') ?? 0,
          minimumSectionCount: sectionRef.current?.count('minimum') ?? 0,
          opposingSectionCount: sectionRef.current?.count('opposing') ?? 0,
          sectionMarkCount: sectionState.current.plane ? sectionState.current.marks.length : 0,
          sectionGuideVisible: guideRef.current?.querySelector('[data-guide-line]')?.getAttribute('visibility') === 'visible',
          reconBrushMode: st.reconBrushMode,
        };
      },
      /** 模型坐标 → 屏幕坐标（供自动化点击全牙列模型上的目标牙） */
      modelScreenPoint: (p: number[]) => {
        const st = liveRef.current;
        if (!st.camera || !st.renderer || !st.content) return null;
        scene.updateMatrixWorld(true);
        const world = st.content.localToWorld(new THREE.Vector3(p[0], p[1], p[2]));
        const projected = world.clone().project(st.camera);
        const rect = st.renderer.domElement.getBoundingClientRect();
        return [
          rect.left + (projected.x * 0.5 + 0.5) * rect.width,
          rect.top + (-projected.y * 0.5 + 0.5) * rect.height,
        ];
      },
      /** 牙冠外表面沿给定方向最靠外顶点的屏幕坐标（供自动化定位雕刻目标） */
      crownExtremeScreenPoint: (axis: number[]) => {
        const st = liveRef.current;
        const obj = st.crownObj;
        if (!obj || !st.camera || !st.renderer || !st.content) return null;
        const pos = obj.geometry.getAttribute('position') as THREE.BufferAttribute;
        const ax = axis[0];
        const ay = axis[1];
        const az = axis[2];
        let best = -Infinity;
        let bestIdx = 0;
        for (let i = 0; i < pos.count; i++) {
          const d = pos.getX(i) * ax + pos.getY(i) * ay + pos.getZ(i) * az;
          if (d > best) {
            best = d;
            bestIdx = i;
          }
        }
        scene.updateMatrixWorld(true);
        const world = obj.localToWorld(
          new THREE.Vector3(pos.getX(bestIdx), pos.getY(bestIdx), pos.getZ(bestIdx)),
        );
        const projected = world.clone().project(st.camera);
        const rect = st.renderer.domElement.getBoundingClientRect();
        return [
          rect.left + (projected.x * 0.5 + 0.5) * rect.width,
          rect.top + (-projected.y * 0.5 + 0.5) * rect.height,
        ];
      },
      /** 牙冠外表面沿给定方向最靠外顶点的模型坐标（毫米） */
      crownExtremePoint: (axis: number[]) => {
        const st = liveRef.current;
        const obj = st.crownObj;
        if (!obj) return null;
        const pos = obj.geometry.getAttribute('position') as THREE.BufferAttribute;
        let best = -Infinity;
        let bestIdx = 0;
        for (let i = 0; i < pos.count; i++) {
          const d = pos.getX(i) * axis[0] + pos.getY(i) * axis[1] + pos.getZ(i) * axis[2];
          if (d > best) {
            best = d;
            bestIdx = i;
          }
        }
        return [pos.getX(bestIdx), pos.getY(bestIdx), pos.getZ(bestIdx)];
      },
    };

    return () => {
      host.removeEventListener('pointerdown', onPointerDown, true);
      renderer.domElement.removeEventListener('dblclick', onDoubleClick);
      renderer.domElement.removeEventListener('wheel', onWheel);
      host.removeEventListener('pointerleave', onPointerLeave);
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', onPointerUp);
      window.removeEventListener('pointercancel', onPointerUp);
      window.removeEventListener('blur', onBlur);
      window.removeEventListener('keydown', cancelDrag);
      renderer.domElement.removeEventListener('lostpointercapture', cancelDrag);
      delete (window as unknown as Record<string, unknown>).__aierViewport;
      live.invalidate = live.onPrepared = live.refreshHover = live.cancelMargin = undefined;
      live.channel = undefined;
      renderer.domElement.removeEventListener('webglcontextrestored', invalidate);
      transformControls.removeEventListener('change', invalidate);
      if (frame !== null) cancelAnimationFrame(frame);
      probe.dispose();
      probeRef.current = null;
      ro.disconnect();
      transformControls.detach();
      transformControls.dispose();
      scene.remove(transformControls.getHelper());
      disposeObject(content);
      live.print.parts.clear();
      controls.dispose();
      renderer.dispose();
      if (renderer.domElement.parentElement === host) {
        host.removeChild(renderer.domElement);
      }
      live.camera = null;
      live.renderer = null;
      live.controls = null;
      live.transformControls = null;
      live.content = null;
      live.meshObj = null;
      live.innerObj = null;
      live.crownObj = null;
      live.crownOuter = null;
      live.crownPivot = null;
      live.focusObj = null;
      live.brush = null;
      live.handles = [];
      lineRef.current = null;
      focusRef.current = null;
      sectionRef.current = null;
      guideDrag.current = null;
      handleGroupRef.current = null;
      seedRef.current = null;
      innerRef.current = null;
      minimumRef.current = null;
      crownRef.current = null;
      crownRootRef.current = null;
    };
  }, []);

  // 网格数据变化时重建对象并对准相机
  useEffect(() => {
    const live = liveRef.current;
    const content = live.content;
    const camera = live.camera;
    const controls = live.controls;
    if (!content || !camera || !controls) return;

    controls.stopNavigation();
    if (live.meshObj) {
      content.remove(live.meshObj);
      disposeObject(live.meshObj);
      live.meshObj = null;
    }
    content.position.set(0, 0, 0);
    (content.userData as Record<string, unknown>).focusFramed = false;
    live.modelRadius = 1;
    if (!mesh) return;

    const [minX, minY, minZ, maxX, maxY, maxZ] = mesh.bounds;
    const center = new THREE.Vector3((minX + maxX) / 2, (minY + maxY) / 2, (minZ + maxZ) / 2);
    content.position.copy(center).negate();

    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(mesh.positions, 3));
    geometry.setAttribute('normal', new THREE.BufferAttribute(mesh.normals, 3));
    geometry.setIndex(new THREE.BufferAttribute(mesh.indices, 1));
    geometry.computeBoundingSphere();

    const material = new THREE.MeshStandardMaterial({
      color: 0xc4c4c8,
      // Intraoral scans are often open sheets. The reverse side must still
      // cover the farther arch without adding geometry to the source data.
      side: THREE.DoubleSide,
      roughness: 0.62,
      metalness: 0.04,
    });
    const counts =
      sourceCounts.length && sourceCounts.reduce((a, b) => a + b, 0) === mesh.triangleCount
        ? sourceCounts
        : [mesh.triangleCount];
    let start = 0;
    const materials = counts.map((count, i) => {
      geometry.addGroup(start, count * 3, i);
      start += count * 3;
      return i ? material.clone() : material;
    });
    const object = new THREE.Mesh(geometry, materials);
    object.visible = live.showModel;
    content.add(object);
    live.meshObj = object;

    const radius = Math.max(geometry.boundingSphere?.radius ?? 10, 1e-3);
    live.modelRadius = radius;
    const fov = THREE.MathUtils.degToRad(camera.fov);
    const distance = (radius / Math.sin(fov / 2)) * 1.15;
    camera.up.set(0, 0, 1);
    camera.position.set(0, -0.62, 0.78).normalize().multiplyScalar(distance);
    controls.target.set(0, 0, 0);
    controls.minDistance = radius * 0.05;
    controls.maxDistance = distance * 6;
    controls.aim();
  }, [mesh]);

  // 边缘线曲线 + 可拖动控制点
  useEffect(() => {
    const live = liveRef.current;
    const content = live.content;
    if (!content) return;

    const count = marginPoints ? marginPoints.length/3 : 0;
    if (lineRef.current && lineRef.current.count !== count) {
      content.remove(lineRef.current);
      lineRef.current.geometry.dispose();
      lineRef.current.material.dispose();
      lineRef.current = null;
    }
    if (handleGroupRef.current && (count<3 || live.handles.length !== marginHandles.length)) {
      content.remove(handleGroupRef.current);
      disposeObject(handleGroupRef.current);
      handleGroupRef.current = null;
      live.handles = [];
    }
    if (!marginPoints || count<3 || !Number.isInteger(count)) return;
    if (!lineRef.current) {
      lineRef.current = new MarginTube(count);
      content.add(lineRef.current);
    }
    const radius = lineRef.current.update(marginPoints,marginAxis);
    if (!handleGroupRef.current) {
      const group = new THREE.Group();
      const geo = new THREE.SphereGeometry(1, 20, 14);
      for (let i = 0; i < marginHandles.length; i++) {
        const handle = new THREE.Mesh(geo, new THREE.MeshPhongMaterial({
          specular: 0x8888aa, shininess: 36, transparent: true, depthTest: true, depthWrite: false,
        }));
        handle.userData.handleIndex = i;
        live.handles.push(handle);
        group.add(handle);
      }
      content.add(group);
      handleGroupRef.current = group;
    }
    for (const [index, i] of marginHandles.entries()) {
      const m = live.handles[index];
      m.position.fromArray(marginPoints,i*3);
      m.userData.radius = radius;
    }
    probeRef.current?.syncHandles();
  }, [marginPoints, marginHandles, marginAxis]);

  // 内表面（真实算法：倒凹填补 + 粘接间隙 + 边缘封闭）
  useEffect(() => {
    const live = liveRef.current;
    const content = live.content;
    if (!content) return;
    if (innerRef.current) {
      content.remove(innerRef.current);
      disposeObject(innerRef.current);
      innerRef.current = null;
    }
    live.innerObj = null;
    if (!inner) return;
    const material = new THREE.MeshStandardMaterial({
      color: 0xf2a33c,
      roughness: 0.55,
      metalness: 0.02,
      side: THREE.DoubleSide,
      transparent: true,
      opacity: 0.88,
      depthWrite: false,
    });
    const object = makeMeshObject(inner, material);
    object.renderOrder = 2;
    object.visible = showInner;
    content.add(object);
    innerRef.current = object;
    live.innerObj = object;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [inner]);

  // 以预备体为基准的最低厚度包络，保持在扫描坐标系内，不随外冠拖动或参与拾取。
  useEffect(() => {
    const {content} = liveRef.current;
    if (!content) return;
    if (minimumRef.current) {
      content.remove(minimumRef.current);
      disposeObject(minimumRef.current);
      minimumRef.current = null;
    }
    if (!minimumShell?.indices.length) return;
    const shell = makeMeshObject(minimumShell, new THREE.MeshStandardMaterial({
      color:0x85858d, roughness:0.73, side:THREE.DoubleSide,
    }));
    if(minimumShell.uncertainFaces){
      const end=minimumShell.indices.length-3*minimumShell.uncertainFaces;
      shell.geometry.addGroup(0,end,0);
      shell.geometry.addGroup(end,3*minimumShell.uncertainFaces,1);
      shell.material=[shell.material as THREE.Material,
        new THREE.MeshStandardMaterial({color:0xf39a40,roughness:.73,side:THREE.DoubleSide})];
    }
    shell.name = 'minimum-thickness';
    shell.renderOrder = 2.5;
    shell.raycast = () => {};
    content.add(shell);
    minimumRef.current = shell;
  }, [minimumShell]);

  // 牙冠（真实算法：参数化模板 + 自动放置 + 厚度矫正 + 颈缘缝合）
  // 外层组 crownOuter 位于当前算法就位枢轴（placement.origin），变换预览/手柄都作用在它上面；
  // 子组 offset 反向平移枢轴，使几何体仍保持模型坐标系。
  useEffect(() => {
    const live = liveRef.current;
    const content = live.content;
    if (!content) return;
    // A stroke normally only changes positions and normals. Preserve GPU
    // buffers, material, and the transform hierarchy until topology changes.
    const existing = crownRef.current?.geometry;
    const pivot = new THREE.Vector3(...(crownPivot ?? [0, 0, 0]));
    if (existing && crown && live.brush && live.crownPivot?.equals(pivot) &&
        existing.index?.array === crown.indices &&
        existing.attributes.position.array.length === crown.positions.length &&
        existing.attributes.normal.array.length === crown.normals.length) {
      live.brush.updateCrown(existing, crown.positions, crown.normals, updatingCrown);
      return;
    }
    if (crownRootRef.current) {
      content.remove(crownRootRef.current);
      disposeObject(crownRootRef.current);
      crownRootRef.current = null;
    }
    crownRef.current = null;
    live.crownObj = null;
    live.crownOuter = null;
    live.crownPivot = null;
    if (!crown) return;
    const material = new THREE.MeshStandardMaterial({
      color: 0xfff8e7,
      roughness: 0.42,
      metalness: 0.02,
      transparent: crownXray,
      opacity: crownXray ? 0.42 : 1,
      depthWrite: !crownXray,
    });
    live.brush?.bind(material);
    const object = makeMeshObject(crown, material);
    (object.geometry.attributes.position as THREE.BufferAttribute).setUsage(THREE.DynamicDrawUsage);
    (object.geometry.attributes.normal as THREE.BufferAttribute).setUsage(THREE.DynamicDrawUsage);
    object.renderOrder = crownXray ? 3 : 1;
    object.visible = showCrown;

    const outer = new THREE.Group();
    outer.position.copy(pivot);
    const offset = new THREE.Group();
    offset.position.copy(pivot).negate();
    offset.add(object);
    outer.add(offset);
    content.add(outer);

    crownRootRef.current = outer;
    crownRef.current = object;
    live.crownOuter = outer;
    live.crownPivot = pivot;
    live.crownObj = object;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [crown, crownPivot]);

  useEffect(() => {
    const geometry=crownRef.current?.geometry;
    if (!updatingCrown && geometry) {
      cachedSurface(geometry)?.finishStroke();
      geometry.computeBoundingSphere();
    }
  }, [updatingCrown]);

  // 任务 5：把未确认的增量变换应用到预览外层组（与算法端 CrownPlacement 变换完全一致的语义：
  // 以枢轴为基准：先等比缩放、再旋转、最后平移；绕模型坐标轴）
  useEffect(() => {
    const outer = liveRef.current.crownOuter;
    const pivot = liveRef.current.crownPivot;
    if (!outer || !pivot) return;
    outer.position.set(
      pivot.x + crownTransform.tx,
      pivot.y + crownTransform.ty,
      pivot.z + crownTransform.tz,
    );
    outer.quaternion.setFromEuler(
      new THREE.Euler(
        THREE.MathUtils.degToRad(crownTransform.rx),
        THREE.MathUtils.degToRad(crownTransform.ry),
        THREE.MathUtils.degToRad(crownTransform.rz),
        'XYZ',
      ),
    );
    outer.scale.setScalar(crownTransform.scale);
    outer.updateMatrixWorld(true);
  }, [crownTransform, crown, crownPivot]);

  // 变换手柄挂载 / 模式 / 可用状态
  useEffect(() => {
    const live = liveRef.current;
    const tc = live.transformControls;
    const outer = live.crownOuter;
    if (!tc) return;
    tc.setMode(transformMode);
    if (transformEnabled && outer) {
      if (tc.object !== outer) tc.attach(outer);
      tc.getHelper().visible = true;
    } else {
      if (tc.object !== undefined) tc.detach();
      tc.getHelper().visible = false;
    }
  }, [transformEnabled, transformMode, crown, crownPivot]);

  // 显隐与半透明切换
  useEffect(() => {
    if (innerRef.current) innerRef.current.visible = showInner;
    if (crownRef.current) crownRef.current.visible = showCrown;
    if (liveRef.current.meshObj) liveRef.current.meshObj.visible = showModel;
  }, [showInner, showCrown, showModel, mesh]);

  useEffect(() => {
    const object = crownRef.current;
    if (!object) return;
    const material = object.material as THREE.MeshStandardMaterial;
    material.transparent = crownXray;
    material.opacity = crownXray ? 0.42 : 1;
    material.depthWrite = !crownXray;
    material.needsUpdate = true;
    object.renderOrder = crownXray ? 3 : 1;
  }, [crownXray]);

  // 编辑时同样遵守三维深度，背面的轮廓和控制点由牙面自然遮挡。
  useEffect(() => {
    const opacity = marginEditMode || marginView ? 1 : (alpha.margin ?? 100)/100;
    const hide = (marginView && alpha.focus === 0) || opacity <= 0;
    if (hide) probeRef.current?.hide();
    if (lineRef.current) {
      lineRef.current.renderOrder = marginView ? 25 : 5;
      lineRef.current.material.opacity = opacity;
      lineRef.current.visible = !hide;
    }
    if (handleGroupRef.current) handleGroupRef.current.visible = !hide && marginEditMode && marginTool === 'point';
    const hideSeed = showCrown && !!crown && !crownXray && !marginEditMode;
    if (seedRef.current) seedRef.current.visible = !hide && !!seed && !hideSeed;
  }, [showCrown, crown, crownXray, marginPoints, marginHandles, seed, marginEditMode, marginTool, marginView, alpha.focus, alpha.margin]);

  // The preparation and margin use the same parent and model coordinates.
  // Depth-test sample points; only the two endpoints stay visible through the die.
  useEffect(() => {
    const root = liveRef.current.content;
    const peak = survey?.overhang;
    if (!root || !peak || !survey?.obstructions.length) return;
    const group = new THREE.Group();
    const dots = new THREE.BufferGeometry();
    dots.setAttribute('position', new THREE.BufferAttribute(survey.obstructions, 3));
    const samples = new THREE.Points(dots, new THREE.PointsMaterial({
      color: 0xc300cb, size: 4, sizeAttenuation: false, depthWrite: false,
    }));
    samples.renderOrder = 20;
    const endpoints = new THREE.BufferGeometry().setFromPoints([
      new THREE.Vector3().fromArray(peak.point), new THREE.Vector3().fromArray(peak.marginPoint),
    ]);
    const through = { transparent: true, depthTest: false, depthWrite: false };
    const guide = new THREE.Line(endpoints, new THREE.LineBasicMaterial({...through, color: 0xffffff}));
    guide.renderOrder = 27;
    const marks = new THREE.Points(endpoints, new THREE.PointsMaterial({
      ...through, color: 0xcc00b6, size: 9, sizeAttenuation: false,
    }));
    marks.renderOrder = 28;
    group.add(samples, guide, marks);
    root.add(group);
    return () => {
      root.remove(group);
      dots.dispose();
      endpoints.dispose();
      samples.material.dispose();
      guide.material.dispose();
      marks.material.dispose();
    };
  }, [survey, focus]);

  // 种子点标记
  useEffect(() => {
    const live = liveRef.current;
    const content = live.content;
    if (!content) return;
    if (!seed) return;
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 128;
    const ctx = canvas.getContext('2d')!;
    ctx.beginPath();
    ctx.lineWidth = 3;
    ctx.arc(64, 64, 10, 0, Math.PI * 2);
    ctx.fillStyle = '#f92532';
    ctx.fill();
    ctx.strokeStyle = 'white';
    ctx.stroke();
    const texture = new THREE.CanvasTexture(canvas);
    texture.colorSpace = THREE.SRGBColorSpace;
    const marker = new THREE.Sprite(new THREE.SpriteMaterial({
      map: texture, depthTest: false, depthWrite: false, transparent: true,
    }));
    marker.position.set(...seed);
    marker.scale.setScalar(1.05);
    marker.renderOrder = 26;
    content.add(marker);
    seedRef.current = marker;
    return () => {
      content.remove(marker);
      marker.material.dispose();
      texture.dispose();
      seedRef.current = null;
    };
  }, [seed]);

  // 任务 6：雕刻笔刷半径与可见性同步（关闭雕刻、隐藏牙冠或没有牙冠时隐藏光标）
  useEffect(() => {
    const live = liveRef.current;
    const brush = live.brush;
    if (!brush) return;
    brush.scale.setScalar(Math.max(sculptRadius, 0.05));
    brush.settings(deformBrush, sculptStrength, sculptHardness, sculptFalloff, arapCore, painting, reliefBrush);
    if (!sculptMode || !crown || !showCrown) brush.visible = false;
    else live.refreshHover?.();
  }, [sculptMode, sculptRadius, sculptStrength, sculptHardness, sculptFalloff, deformBrush, arapCore, painting, reliefBrush, crown, showCrown]);

  // Keep the mask on its own GPU channel. Measurement colors take priority.
  useEffect(() => {
    const obj = crownRef.current;
    if (obj) liveRef.current.brush?.setMask(obj.geometry, crownColors ? null : crownMask);
  }, [crownMask, crown, crownPivot, crownColors]);

  // 任务 9：选中目标牙叠加网格（数据修整对象；稍微偏移深度避免与原网格 z-fighting）
  useEffect(() => {
    const live = liveRef.current;
    const content = live.content;
    const camera = live.camera;
    const controls = live.controls;
    if (!content) return;
    if (focusRef.current) {
      content.remove(focusRef.current);
      disposeObject(focusRef.current);
      focusRef.current = null;
      live.focusObj = null;
    }
    if (!focus) return;
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(focus.positions, 3));
    geometry.setAttribute('normal', new THREE.BufferAttribute(focus.normals, 3));
    geometry.setIndex(new THREE.BufferAttribute(focus.indices, 1));
    geometry.computeBoundingSphere();
    const colored = !!focusColors && focusColors.length === focus.positions.length;
    const material = new THREE.MeshStandardMaterial({
      color: colored ? 0xffffff : 0xc4c4c8,
      side: THREE.DoubleSide,
      roughness: 0.55,
      metalness: 0.04,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
      vertexColors: colored,
    });
    if (colored && focusColors) {
      geometry.setAttribute('color', new THREE.BufferAttribute(focusColors, 3));
    }
    const object = new THREE.Mesh(geometry, material);
    object.renderOrder = 4;
    content.add(object);
    focusRef.current = object;
    live.focusObj = object;

    // 首次载入选中牙时，把相机对准该牙（仅在已上传主模型后做一次）
    const bs = geometry.boundingSphere;
    if (
      camera &&
      controls &&
      bs &&
      view.id !== 8 &&
      !(content.userData as Record<string, unknown>).focusFramed
    ) {
      (content.userData as Record<string, unknown>).focusFramed = true;
      const r = Math.max(bs.radius, 2);
      const fov = THREE.MathUtils.degToRad(camera.fov);
      const dist = (r / Math.sin(fov / 2)) * 2.2;
      const target = bs.center.clone().add(content.position);
      controls.target.copy(target);
      camera.position
        .copy(target)
        .add(new THREE.Vector3(0, -0.72, 0.55).normalize().multiplyScalar(dist));
      controls.aim();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focus]);

  // Use exact patch triangle IDs. Vertex colours would bleed across the
  // boundary into adjacent gingiva and the preparation.
  useEffect(()=>{
    const parent=focusRef.current;
    if(!parent || !focus || !flankFaces?.length)return;
    const indices=new Uint32Array(3*flankFaces.length);
    for(let i=0;i<flankFaces.length;i++){
      const start=3*flankFaces[i];
      if(start+2>=focus.indices.length)return;
      indices.set(focus.indices.subarray(start,start+3),3*i);
    }
    const geometry=new THREE.BufferGeometry();
    geometry.setAttribute('position',parent.geometry.getAttribute('position'));
    geometry.setAttribute('normal',parent.geometry.getAttribute('normal'));
    geometry.setIndex(new THREE.BufferAttribute(indices,1));
    const material=new THREE.MeshStandardMaterial({color:0x18cebc,side:THREE.DoubleSide,
      polygonOffset:true,polygonOffsetFactor:-3,polygonOffsetUnits:-3});
    const patch=new THREE.Mesh(geometry,material);
    patch.name='flank';
    patch.renderOrder=5;
    patch.raycast=()=>{};
    parent.add(patch);
    return ()=>{parent.remove(patch);geometry.dispose();material.dispose()};
  },[focus,flankFaces]);

  // 任务 9：选中牙顶点色（就位道倒凹热力图）与清除
  useEffect(() => {
    const obj = focusRef.current;
    if (!obj) return;
    const geo = obj.geometry as THREE.BufferGeometry;
    const mat = obj.material as THREE.MeshStandardMaterial;
    const posAttr = geo.getAttribute('position') as THREE.BufferAttribute | undefined;
    const count = posAttr?.count ?? 0;
    // The scan's selected triangles are already removed. Pulling the prep
    // forward by a slope-dependent bias buries the tube on steep side walls.
    mat.polygonOffset = !marginView;
    if (marginView && count && focusColors?.length !== count * 3) {
      // Warm enamel on the occlusal face and amber on the side walls.
      const normals = geo.getAttribute('normal');
      const colors = new Float32Array(count * 3);
      const side = new THREE.Color(0xf6a727), top = new THREE.Color(0xffe2a2);
      const shade = new THREE.Color();
      const axis = marginAxis ? new THREE.Vector3().fromArray(marginAxis).normalize()
        : new THREE.Vector3(0,0,workingSide);
      const normal = new THREE.Vector3();
      for (let i = 0; i < count; i++) {
        const t = THREE.MathUtils.smoothstep(normal.fromBufferAttribute(normals,i).dot(axis), 0.22, 1);
        shade.lerpColors(side, top, t).toArray(colors, 3 * i);
      }
      geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
      mat.vertexColors = true;
      mat.color.set(0xffffff);
    } else if (focusColors && focusColors.length === count * 3) {
      geo.setAttribute('color', new THREE.BufferAttribute(focusColors, 3));
      mat.vertexColors = true;
      mat.color.set(0xffffff);
    } else {
      geo.deleteAttribute('color');
      mat.vertexColors = false;
      mat.color.set(colorArch ? 0xd0a478 : 0xccccce);
    }
    mat.needsUpdate = true;
  }, [focusColors, focus, colorArch, marginView, marginAxis, workingSide]);

  // 任务 9：牙冠顶点色（壁厚 / 咬合热力图）
  useEffect(() => {
    const obj = crownRef.current;
    if (!obj) return;
    const geo = obj.geometry as THREE.BufferGeometry;
    const mat = obj.material as THREE.MeshStandardMaterial;
    const posAttr = geo.getAttribute('position') as THREE.BufferAttribute | undefined;
    const count = posAttr?.count ?? 0;
    if (crownColors && crownColors.length === count * 3) {
      geo.setAttribute('color', new THREE.BufferAttribute(crownColors, 3));
      mat.vertexColors = true;
      mat.color.set(0xffffff);
    } else {
      geo.deleteAttribute('color');
      mat.vertexColors = false;
      mat.color.set(0xfff8e7);
    }
    mat.needsUpdate = true;
  }, [crownColors, crown]);

  // 三维交线和右侧剖面窗共享同一批实测线段。仅替换更新的图层。
  useEffect(() => {
    const {content} = liveRef.current;
    if (!content) return;
    if (!sectionRef.current) {
      sectionRef.current = new SectionContours();
      content.add(sectionRef.current);
    }
    const lines = sectionRef.current;
    lines.setLayer('crown', sectionSegments, showCrown);
    lines.setLayer('inner', innerSegments, showInner || showCrown);
    lines.setLayer('minimum', minimumSegments, (alpha.minimum ?? 0) > 0);
    lines.setLayer('uncertain', uncertainSegments, (alpha.minimum ?? 0) > 0);
    lines.setLayer('prep', prepSegments, (alpha.focus ?? 100) > 0);
    lines.setLayer('opposing', opposingSegments, showModel && (alpha['source'+opposingSource] ?? 100) > 0);
  }, [sectionSegments, innerSegments, minimumSegments, uncertainSegments, prepSegments, opposingSegments,
      alpha, showCrown, showInner, showModel, opposingSource]);

  useEffect(() => {
    const live = liveRef.current;
    const opacity = (m: THREE.Material, n: number) => {
      m.visible = n > 0;
      m.opacity = n / 100;
      m.transparent = n < 100;
      m.depthWrite = n === 100;
    };
    const surface = live.meshObj?.material;
    if (Array.isArray(surface)) surface.forEach((m, i) => opacity(m, alpha['source' + i] ?? 100));
    if (focusRef.current) {
      const n = alpha.focus ?? 100;
      focusRef.current.visible = n > 0;
      opacity(focusRef.current.material as THREE.Material, n);
    }
    if (innerRef.current) opacity(innerRef.current.material as THREE.Material, alpha.inner ?? 100);
    if (minimumRef.current) {
      const n = alpha.minimum ?? 0;
      minimumRef.current.visible = n > 0;
      const material=minimumRef.current.material;
      if(Array.isArray(material))material.forEach(m=>opacity(m,n));
      else opacity(material,n);
    }
    if (crownRef.current) opacity(crownRef.current.material as THREE.Material, alpha.crown ?? 100);
  }, [alpha, mesh, focus, inner, minimumShell, crown, crownXray, showCrown, showInner]);

  // Print results are in bed coordinates. The scan's parent already applies
  // scene centering, so only the inverse build transform belongs on each part.
  useEffect(() => {
    const live = liveRef.current;
    if (!live.content || (!printLayers?.length && !live.print.parts.size)) return;
    live.print.update(live.content, printLayers ?? [], alpha);
    live.refreshHover?.();
  }, [printLayers, alpha]);

  useEffect(() => {
    const obj = liveRef.current.meshObj;
    if (!obj || !mesh || !Array.isArray(obj.material)) return;
    const { labels, indices } = mesh;
    const draw = indices.slice();
    if (focus && patchFaces) {
      for (const f of patchFaces) draw[3 * f + 2] = draw[3 * f + 1] = draw[3 * f];
    } else if (focus && selectedPart !== undefined && labels) {
      for (let i = 0; i < draw.length; i += 3) {
        if (labels[draw[i]] === selectedPart) draw[i + 2] = draw[i + 1] = draw[i];
      }
    }
    obj.geometry.setIndex(new THREE.BufferAttribute(draw, 1));
  }, [mesh, !!focus, selectedPart, patchFaces]);

  useEffect(() => {
    const obj = liveRef.current.meshObj;
    if (!obj || !mesh || !Array.isArray(obj.material)) return;
    const shadeDemo = (marginView || colorArch) && sampleArch && mesh.labels;
    if (mesh.scanColors) {
      obj.geometry.setAttribute('color', new THREE.BufferAttribute(mesh.scanColors, 3));
    } else if (shadeDemo) {
      // Only demo_jaw has known soft-tissue components (first part in each arch).
      const colors = new Float32Array(shadeDemo.length * 3);
      const tissue = new THREE.Color(0xe98e7f), enamel = new THREE.Color(0xf5dfbe);
      for (let i = 0; i < shadeDemo.length; i++) {
        (shadeDemo[i] % 17 === 0 ? tissue : enamel).toArray(colors, i * 3);
      }
      obj.geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    } else {
      obj.geometry.deleteAttribute('color');
    }
    obj.material.forEach((material, i) => {
      const mat = material as THREE.MeshStandardMaterial;
      mat.vertexColors = !!(mesh.scanColors || shadeDemo);
      mat.color.set(mat.vertexColors ? 0xffffff : marginView ? 0xead6b9 :
        colorArch && (obj.geometry.groups.length === 1 || opposingSource !== i) ? 0xd6a879 : 0xcacacd);
      mat.needsUpdate = true;
    });
  }, [mesh, opposingSource, colorArch, marginView, sampleArch]);

  useEffect(() => {
    liveRef.current.channel?.updatePreview(showCrown ? channelPreview : null);
  }, [channelPreview, showCrown]);

  useEffect(() => {
    const content = liveRef.current.content;
    if (!axisVector || !focus || !content) return;
    const dir = new THREE.Vector3(...axisVector).normalize();
    const base = new THREE.Box3().setFromArray(focus.positions).getCenter(new THREE.Vector3());
    const glyph = new THREE.ArrowHelper(dir, base, 13, 0x3565ed, 1.5, 0.7);
    const disc = new THREE.Mesh(new THREE.CircleGeometry(1.35, 64),
      new THREE.MeshBasicMaterial({color:0x366cff,side:THREE.DoubleSide,depthTest:false,
        depthWrite:false,transparent:true,opacity:0.36}));
    disc.quaternion.setFromUnitVectors(new THREE.Vector3(0,0,1),dir);
    disc.position.copy(base).addScaledVector(dir, 5);
    disc.renderOrder=42;
    content.add(glyph,disc);
    return () => {
      content.remove(glyph,disc);
      disposeObject(disc);
      glyph.dispose();
    };
  }, [axisVector, focus]);

  // A sunk rim can be hidden behind the shoulder from the axial view. Restore
  // the working pose on return from the crown, scoped to this preparation.
  useEffect(() => {
    savedMarginView.current = null;
    lastViewWasMargin.current = false;
  }, [mesh, tooth, selectedPart, focus]);

  useEffect(() => {
    const { camera, controls } = liveRef.current;
    if (!camera || !controls) return;
    if (lastViewWasMargin.current && !marginView && showCrown && crown) {
      savedMarginView.current = {
        target: controls.target.clone(),
        orientation: camera.quaternion.clone(),
        distance: controls.distance,
      };
    }
    lastViewWasMargin.current = marginView;
  }, [marginView, showCrown, crown, mesh, tooth, selectedPart, focus]);

  // Fit depth separately from magnification. Include the whole scan and
  // registered parts even if a layer is temporarily hidden. A camera gesture
  // never walks the source vertices or rebuilds the picking index.
  useEffect(() => {
    const live=liveRef.current;
    if (!mesh || !live.camera || !live.controls || !live.content) return;
    const bounds=new THREE.Box3(new THREE.Vector3().fromArray(mesh.bounds),
      new THREE.Vector3().fromArray(mesh.bounds,3)).translate(live.content.position);
    for (const obj of [live.focusObj,live.crownObj,live.innerObj,minimumRef.current,...live.print.parts.values()]) {
      if (!obj) continue;
      obj.updateWorldMatrix(true,false);
      const geo=obj.geometry;
      if (!geo.boundingSphere) geo.computeBoundingSphere();
      if (geo.boundingSphere) bounds.union(geo.boundingSphere.clone().applyMatrix4(obj.matrixWorld)
        .getBoundingBox(new THREE.Box3()));
    }
    live.camera.cover(bounds,live.controls.target);
  }, [mesh,focus,crown,crownPivot,crownTransform,inner,minimumShell,printLayers]);

  useEffect(() => {
    const { camera, controls, content, meshObj } = liveRef.current;
    if (!camera || !controls || !content || !meshObj) return;
    // The full-canvas editor and the case overview have different viewport
    // widths. ResizeObserver can run after this effect on a tool transition.
    const host = hostRef.current;
    if (host?.clientWidth && host.clientHeight) {
      camera.aspect = host.clientWidth / host.clientHeight;
      camera.updateProjectionMatrix();
    }
    const id = view.id;
    controls.stopNavigation();
    // 仅在进入/重新请求编辑视图时取景，笔刷更新网格时保持用户的相机姿态。
    if (id === 9 && marginView && marginPoints && marginAxis) {
      const saved = savedMarginView.current;
      if (saved) {
        savedMarginView.current = null;
        controls.target.copy(saved.target);
        camera.quaternion.copy(saved.orientation);
        controls.place(saved.distance);
        return;
      }
      controls.frameMargin(marginPoints, content.position, marginAxis);
      return;
    }
    if (id === 9 && crownRef.current?.visible) {
      controls.frameCrown(crownRef.current, tooth, workingSide, crownPlacement);
      return;
    }
    const poleUp = id === 3 ? new THREE.Vector3(0, -1, 0) : undefined;
    let dir = camera.position.clone().sub(controls.target).normalize();
    let distance = controls.distance;
    const center = controls.target.clone();
    if (id === 9 && focusRef.current) {
      const box = marginPoints && marginPoints.length > 6
        ? new THREE.Box3().setFromArray(marginPoints).translate(content.position)
        : new THREE.Box3().setFromObject(focusRef.current);
      const span = box.getSize(new THREE.Vector3());
      box.getCenter(center);
      const width = Math.max(span.x, span.y, 5);
      const height = width * (marginPoints && marginPoints.length > 6 ? 2.2 : 1.85);
      distance =
        (height * 0.5) /
          Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)) /
          Math.min(1.12, camera.aspect);
      dir = new THREE.Vector3(-0.07, -0.012, workingSide).normalize();
    } else if (id === 10 && mesh) {
      center.set(0, 0, 0);
      dir = new THREE.Vector3(0, -1, 0.08).normalize();
      distance =
        ((mesh.bounds[3] - mesh.bounds[0]) * 0.69) /
          Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)) /
          Math.min(1.55, camera.aspect);
    } else if (id === 8 && mesh) {
      const [x, y, z, X, Y, Z] = mesh.bounds;
      center.set(0, 0, 0);
      const extent = Math.max((X - x) / camera.aspect, Y - y, 1);
      const multi = mesh.componentCount > 1;
      distance = multi
        ? (extent * 0.57) / Math.tan(THREE.MathUtils.degToRad(camera.fov / 2))
        : Math.max(extent, Z - z) * 2.1;
      dir = multi
        ? new THREE.Vector3(0, -0.08, workingSide).normalize()
        : new THREE.Vector3(0, -0.78, 0.68).normalize();
    } else if (id === 11 || standardDirections[id]) {
      const parts = liveRef.current.print.parts;
      dir = new THREE.Vector3(...standardDirections[id === 11 ? 0 : id]);
      const box = visibleBounds([meshObj, focusRef.current, crownRef.current, innerRef.current, minimumRef.current, ...parts.values()]);
      if (channelPreview && showCrown) {
        const { axis, center: pivot, height, radius } = channelPreview;
        const half = new THREE.Vector3(...axis).multiplyScalar(height / 2);
        const shaft = new THREE.Box3().setFromPoints([
          new THREE.Vector3(...pivot).add(half), new THREE.Vector3(...pivot).sub(half),
        ]);
        box.union(shaft.expandByScalar(radius));
      }
      if (!box.isEmpty()) {
        box.getCenter(center);
        if (id === 11) {
          // Frame the assembly on explicit request. Receiving worker results
          // or changing layer visibility must never reset a user's camera.
          const size = box.getSize(new THREE.Vector3());
          distance = Math.max(size.x / camera.aspect, size.z, 1) *
            0.63 / Math.tan(THREE.MathUtils.degToRad(camera.fov / 2));
        } else distance = standardDistance(box, camera);
        if (parts.size) {
          controls.maxDistance = Math.max(controls.maxDistance, distance * 3);
        }
      }
    } else {
      const target =
        (id === 6 && [crownRef.current, minimumRef.current, focusRef.current, innerRef.current].find(obj=>obj?.visible)) ||
        meshObj;
      const bound = new THREE.Box3().setFromObject(target).getBoundingSphere(new THREE.Sphere());
      center.copy(bound.center);
      distance =
        (Math.max(1, bound.radius) * 1.18) /
        Math.sin(THREE.MathUtils.degToRad(camera.fov / 2)) /
        Math.min(1, camera.aspect);
      if (id === 7) dir = new THREE.Vector3(0, -0.62, 0.78).normalize();
    }
    if (view.animate) {
      if (id === 6) controls.focusAt(center, distance);
      else controls.transitionTo(dir, distance, center, poleUp);
      return;
    }
    controls.target.copy(center);
    if (id === 6) controls.place(distance);
    else {
      camera.position.copy(controls.target).addScaledVector(dir, distance);
      controls.aim(poleUp);
    }
  }, [view, mesh, workingSide]);

  const strokeRef = useRef<SVGLineElement>(null);
  const startRef = useRef<{x:number;y:number;id:number}|null>(null);
  useEffect(() => { if (!onSection) startRef.current = null; }, [onSection]);
  useEffect(() => {
    directionRef.current = () => liveRef.current.camera?.getWorldDirection(new THREE.Vector3()).negate().toArray();
    return () => { directionRef.current = null; };
  }, [directionRef]);

  // Idle preparation is tied to actual geometry changes, not React renders.
  // In particular, changing the selected patch replaces the scan's index.
  useEffect(() => {
    const live = liveRef.current;
    const objects = new Set<THREE.Mesh>();
    if (live.meshObj) objects.add(live.meshObj);
    if (live.focusObj) objects.add(live.focusObj);
    if (live.crownObj) objects.add(live.crownObj);
    const cold = [...objects].filter(obj => obj.geometry.index && !cachedSurface(obj.geometry));
    live.preparing = cold.length;
    const cancel = cold.map(obj => prepareSurface(obj.geometry, () => {
      if (--live.preparing === 0) live.onPrepared?.();
    }));
    return () => {
      for (const stop of cancel) stop();
      live.preparing = 0;
    };
  }, [mesh, focus, selectedPart, patchFaces, crown, crownPivot]);

  useEffect(() => {
    const {content} = liveRef.current;
    if (!sinkLine || !content) return;
    const points = new Float32Array(sinkLine.points.length+3);
    points.set(sinkLine.points); points.set(sinkLine.points.subarray(0,3),sinkLine.points.length);
    const geometry = new THREE.BufferGeometry().setAttribute('position',new THREE.BufferAttribute(points,3));
    const material = sinkLine.applied
      ? new THREE.LineBasicMaterial({color:0x00ad74,depthTest:false})
      : new THREE.LineDashedMaterial({color:0x1464ef,dashSize:0.20,gapSize:0.12,depthTest:false});
    material.transparent = true;
    material.depthWrite = false;
    const line = new THREE.Line(geometry,material);
    line.computeLineDistances();
    line.renderOrder = 45;
    content.add(line);
    return () => {content.remove(line); geometry.dispose(); material.dispose()};
  }, [sinkLine]);

  // All changes to props have now been applied to the Three.js scene.
  useEffect(() => { liveRef.current.invalidate?.(); });

  const cancelSection = (event:React.PointerEvent<SVGSVGElement>) => {
    if (startRef.current?.id !== event.pointerId) return;
    startRef.current = null;
    strokeRef.current?.setAttribute('visibility','hidden');
  };
  const finishSection = (event:React.PointerEvent<SVGSVGElement>) => {
    const start = startRef.current;
    if (!start || start.id !== event.pointerId) return;
    cancelSection(event);
    const {camera,renderer,content} = liveRef.current;
    if (!camera || !renderer || !content || Math.hypot(start.x-event.clientX,start.y-event.clientY)<6) return;
    const rect=renderer.domElement.getBoundingClientRect();
    const unproject=(x:number,y:number) => new THREE.Vector3((x-rect.left)*2/rect.width-1,1-(y-rect.top)*2/rect.height,0)
      .unproject(camera);
    const a=unproject(start.x,start.y), b=unproject(event.clientX,event.clientY);
    const along=new THREE.Vector3().subVectors(b,a).normalize();
    // Anchor at the middle of the stroke, at the crown depth. Moving the
    // anchor along a parallel viewing ray preserves the exact drawn plane.
    const forward=camera.getWorldDirection(new THREE.Vector3());
    const n=forward.clone().cross(along).normalize();
    const midpoint=a.lerp(b,0.5);
    const crownObject=crownRef.current;
    const center=crownObject?.geometry.boundingSphere?.center;
    if (center && crownObject) {
      const target=crownObject.localToWorld(center.clone());
      midpoint.addScaledVector(forward,target.sub(midpoint).dot(forward));
    }
    onSection?.({normal:n.toArray(), origin:content.worldToLocal(midpoint).toArray(), along:along.toArray()});
  };

  // Preview a translation locally. Only releasing the handle queues an
  // intersection calculation, so orbiting and dragging need no worker calls.
  const beginGuideDrag = (event:React.PointerEvent<SVGCircleElement>) => {
    const {camera,content,controls} = liveRef.current;
    const host = hostRef.current;
    if (!host || !camera || !content || !sectionPlane || !onSectionMove ||
        guideDrag.current || event.button !== 0) return;
    controls?.stopNavigation();
    const projection = projectSection(sectionPlane,camera,content.position,host.clientWidth,host.clientHeight);
    if (!projection.visible) return;
    event.stopPropagation();
    event.currentTarget.setPointerCapture(event.pointerId);
    guideDrag.current = {id:event.pointerId,x:event.clientX,y:event.clientY,
      normal:projection.delta,start:sectionPlane,preview:sectionPlane};
  };
  const updateGuideDrag = (event:React.PointerEvent<SVGCircleElement>) => {
    const drag = guideDrag.current;
    if (!drag || drag.id !== event.pointerId) return;
    event.stopPropagation();
    drag.preview = moveSection(drag.start,drag.normal,event.clientX-drag.x,event.clientY-drag.y);
    liveRef.current.invalidate?.();
  };
  const cancelGuideDrag = (event:React.PointerEvent<SVGCircleElement>) => {
    if (guideDrag.current?.id !== event.pointerId) return;
    guideDrag.current = null;
    liveRef.current.invalidate?.();
  };
  const commitGuideDrag = (event:React.PointerEvent<SVGCircleElement>) => {
    const drag = guideDrag.current;
    if (!drag || drag.id !== event.pointerId) return;
    updateGuideDrag(event);
    cancelGuideDrag(event);
    if (drag.preview !== drag.start) onSectionMove?.(drag.preview);
  };

  return (
    <div className="viewport" ref={hostRef}>
      <output hidden ref={readingRef} className="probe-reading"/>
      {sectionPlane && !onSection && <svg ref={guideRef} visibility="hidden" data-testid="section-guide"
        aria-label="三维剖面及测量" style={{position:'absolute',inset:0,width:'100%',height:'100%',
          zIndex:2,pointerEvents:'none',overflow:'hidden'}}>
        <line data-guide-line="" stroke="#151619" strokeWidth="2.6"/>
        <g data-guide-handle="">
          <circle data-testid="section-move" r="12" fill="#2959e6" stroke="#113397" strokeWidth="1.5"
            style={onSectionMove ? {pointerEvents:'visiblePainted',cursor:'move',touchAction:'none'} : undefined}
            onPointerDown={beginGuideDrag} onPointerMove={updateGuideDrag} onPointerUp={commitGuideDrag}
            onPointerCancel={cancelGuideDrag} onLostPointerCapture={cancelGuideDrag}>
            <title>{onSectionMove ? '拖动平移剖面' : '剖面中心'}</title>
          </circle>
          <circle cx="-2" cy="-2" r="8" fill="#5a87ff" opacity="0.75"/>
          <circle cx="-4" cy="-5" r="3.2" fill="#cce3ff" opacity="0.85"/>
        </g>
        {sectionMarks.map((mark,i)=><g key={i} data-section-mark="">
          <line data-leader="" stroke="#282c37" strokeWidth="1.2"/>
          <line data-span="" stroke="#da3159" strokeWidth="3" strokeLinecap="round"/>
          <g data-label="">
            <rect x="-33" y="-12" width="66" height="24" rx="4" fill="#252934" fillOpacity="0.95"/>
            <text data-testid="section-label" fill="white" textAnchor="middle" y="4.5"
              fontSize="12" fontWeight="500">{mark.mm.toFixed(3)} mm</text>
          </g>
        </g>)}
      </svg>}
      {onSection && <svg className="draw-section" aria-label="拖动绘制剖面线"
        onPointerDown={e=>{
          if (e.button !== 0 || startRef.current) return;
          liveRef.current.controls?.stopNavigation();
          e.currentTarget.setPointerCapture(e.pointerId);
          startRef.current={x:e.clientX,y:e.clientY,id:e.pointerId};
          const line=strokeRef.current!;
          for(const suffix of ['1','2']){
            line.setAttribute('x'+suffix,String(e.nativeEvent.offsetX));
            line.setAttribute('y'+suffix,String(e.nativeEvent.offsetY));
          }
          line.setAttribute('visibility','visible');
        }}
        onPointerMove={e=>{
          if(e.pointerId !== startRef.current?.id) return;
          strokeRef.current?.setAttribute('x2',String(e.nativeEvent.offsetX));
          strokeRef.current?.setAttribute('y2',String(e.nativeEvent.offsetY));
        }}
        onPointerUp={finishSection}
        onPointerCancel={cancelSection} onLostPointerCapture={cancelSection}>
        <line ref={strokeRef} visibility="hidden" stroke="#151619" strokeWidth="2.6" pointerEvents="none" />
      </svg>}
      <div className="viewport-hint">
        {marginEditMode ? '悬停看剖面 · 拖动牙面翻转' : sculptMode || transformEnabled ? 'Alt + 左键自由翻转' : '左键自由翻转'}
        {'　·　滚轮缩放　·　右键平移'}
        {!onPickSeed && !sculptMode && !marginEditMode && !transformEnabled && !onChannelPick &&
          !reconBrushMode && !onSection && '　·　双击聚焦'}
      </div>
      {!mesh ? <div className="viewport-empty">上传 STL / PLY / OBJ 文件后在此显示三维模型</div> : null}
    </div>
  );
}
