import * as T from 'three';
import { DentalCameraControls } from './DentalCameraControls';
import { DentalCamera } from './DentalCamera';
import type { CrownPlacementData, MeshBuffers, OpenStlResult } from '../workers/worker';

export type JawCase = {
  scan:OpenStlResult; lowerIndex:number; split:number; upper:boolean; sample:boolean;
  tooth:number; placement?:CrownPlacementData; crown:MeshBuffers; focus:MeshBuffers|null;
  part?:number; patch?:Uint32Array; outerOffset:number; lowerBounds:number[];
};
export type ViewAngle = 'front'|'side'|'close';
export function jawIndices(data:JawCase, lower:boolean) {
  const {scan,split,lowerIndex}=data;
  return Number(lower)===lowerIndex ? scan.indices.subarray(split) : scan.indices.subarray(0,split);
}

function lightScene() {
  const scene=new T.Scene();
  scene.add(new T.HemisphereLight(0xfffcf6,0xe9efff,1.48));
  for (const [x,y,z,p] of [[-2,-4,4,1.4],[2,-3,-4,1.15],[2,4,2,0.65]]) {
    const light=new T.DirectionalLight(0xffffff,p);
    light.position.set(x,y,z);
    scene.add(light);
  }
  return scene;
}

function view(canvas:HTMLCanvasElement) {
  const renderer=new T.WebGLRenderer({canvas,antialias:true,alpha:true});
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1,1.6));
  const camera=new DentalCamera(33);
  camera.position.set(0,-100,0);
  const scene=lightScene();
  const resize=()=>{
    const w=Math.max(1,canvas.clientWidth),h=Math.max(1,canvas.clientHeight);
    renderer.setSize(w,h,false);
    camera.aspect=w/h;
    camera.updateProjectionMatrix();
  };
  resize();
  return {renderer,camera,scene,resize,draw:()=>renderer.render(scene,camera)};
}

function surface(buffers:MeshBuffers,indices:Uint32Array,color:number,colors?:Float32Array) {
  const geo=new T.BufferGeometry();
  geo.setAttribute('position',new T.BufferAttribute(buffers.positions,3));
  geo.setAttribute('normal',new T.BufferAttribute(buffers.normals,3));
  geo.setIndex(new T.BufferAttribute(indices,1));
  if(colors) geo.setAttribute('color',new T.BufferAttribute(colors,3));
  return new T.Mesh(geo,new T.MeshStandardMaterial({color,vertexColors:!!colors,roughness:0.54,side:T.DoubleSide}));
}

// The paired scene is disposable. Only the lower group's transform and a local
// vertex colour attribute change. All design positions and indices stay read-only.
export function jawScene(main:HTMLCanvasElement, detail:HTMLCanvasElement, marker:HTMLElement, data:JawCase) {
  const {scan,part,patch,focus,upper,crown,placement,tooth}=data;
  const full=view(main), inset=view(detail);
  const controls=new DentalCameraControls(full.camera,main);
  const zoom=new DentalCameraControls(inset.camera,detail);
  zoom.enabled=false;
  const mandible=new T.Group();
  mandible.matrixAutoUpdate=false;
  full.scene.add(mandible);
  const tissues=data.sample && scan.labels ? new Float32Array(scan.positions.length) : undefined;
  if(tissues && scan.labels) {
    const gum=new T.Color(0xe29282), enamel=new T.Color(0xf1dfc5);
    for(let i=0;i<scan.labels.length;i++) (scan.labels[i]%17===0?gum:enamel).toArray(tissues,i*3);
  }
  const draw=scan.indices.slice();
  if(focus && patch) {
    for(const f of patch) draw[3*f+1]=draw[3*f+2]=draw[3*f];
  } else if(focus && scan.labels && part!==undefined) {
    for(let i=0;i<draw.length;i+=3) if(scan.labels[draw[i]]===part) draw[i+1]=draw[i+2]=draw[i];
  }
  for(const lower of [false,true]) {
    const indices=Number(lower)===data.lowerIndex?draw.subarray(data.split):draw.subarray(0,data.split);
    const obj=surface(scan,indices,tissues?0xffffff:lower?0xb7c7da:0xe6ddce,tissues);
    (lower?mandible:full.scene).add(obj);
  }
  const arch=upper?full.scene:mandible;
  if(focus) arch.add(surface(focus,focus.indices,0xffdc9e));
  const colors=new Float32Array(crown.positions.length).fill(1);
  const cap=surface(crown,crown.indices,0xffffff,colors);
  arch.add(cap);
  const fixed=cap.clone();
  inset.scene.add(fixed);
  const target=new T.Box3().setFromArray(crown.positions).getCenter(new T.Vector3());
  const b=scan.bounds;
  const center=new T.Vector3((b[0]+b[3])/2,(b[1]+b[4])/2,(b[2]+b[5])/2);
  const bounds=new T.Box3(new T.Vector3().fromArray(b),new T.Vector3().fromArray(b,3))
    .expandByPoint(target).expandByScalar(30);
  full.camera.cover(bounds,controls.target);
  inset.camera.cover(bounds,zoom.target);
  let angle:ViewAngle='front', reversed=false;
  let raf=0;
  function paint() {
    cancelAnimationFrame(raf);
    raf=requestAnimationFrame(()=>full.draw());
  }
  function frame(next:ViewAngle, reverse:boolean) {
    angle=next;
    reversed=reverse;
    const {camera}=full;
    const sign=reverse?1:-1;
    const side=target.x>=center.x?1:-1;
    const direction=next==='front' ? new T.Vector3(0,sign,0.03) :
      next==='side'?new T.Vector3(side,0.08*sign,0.03):new T.Vector3(side*0.93,sign*0.45,upper?-0.12:0.12);
    controls.target.copy(next==='close'?target:center);
    controls.target.z-=next==='close'?2:3;
    const width=next==='front'?b[3]-b[0]:b[4]-b[1];
    const span=next==='close'?Math.max(28,37/camera.aspect):Math.max((width+9)/camera.aspect,b[5]-b[2]+22);
    const dist=span/(2*Math.tan(T.MathUtils.degToRad(camera.fov)/2));
    camera.position.copy(controls.target).addScaledVector(direction.normalize(),dist);
    controls.minDistance=5;
    controls.maxDistance=Math.max(450,dist*3);
    controls.aim();
    paint();
  }
  // A single overlapping vertex can be smaller than one pixel in the inset.
  let peak=-1;
  const placeMarker=()=>{
    marker.hidden=peak<0;
    if(peak<0) return;
    const p=new T.Vector3().fromBufferAttribute(cap.geometry.getAttribute('position'),peak).project(inset.camera);
    marker.style.left=(50+50*p.x)+'%';
    marker.style.top=(50-50*p.y)+'%';
  };
  const resize=new ResizeObserver(()=>{
    full.resize(); inset.resize();
    frame(angle,reversed);
    zoom.frameCrown(fixed,tooth,upper?-1:1,placement);
    zoom.place(zoom.distance*0.63);
    placeMarker();
    inset.draw();
  });
  resize.observe(main); resize.observe(detail);
  main.addEventListener('pointermove',paint);
  main.addEventListener('wheel',paint);
  const ray=new T.Raycaster(), point=new T.Vector2();
  const vertices=cap.geometry.getAttribute('position');
  const vertex=(i:number)=>new T.Vector3().fromBufferAttribute(vertices,i);
  return {
    frame,
    update(p:number[],map:Float32Array,closest:number) {
      peak=closest;
      placeMarker();
      mandible.matrix.set(p[0],p[1],p[2],p[3], p[4],p[5],p[6],p[7], p[8],p[9],p[10],p[11], 0,0,0,1);
      mandible.matrixWorldNeedsUpdate=true;
      colors.set(map);
      cap.geometry.getAttribute('color').needsUpdate=true;
      full.draw();
      inset.draw();
    },
    pick(x:number,y:number) {
      const r=detail.getBoundingClientRect();
      point.set(2*(x-r.left)/r.width-1,1-2*(y-r.top)/r.height);
      ray.setFromCamera(point,inset.camera);
      const hit=ray.intersectObject(fixed,false)[0];
      if(!hit?.face) return null;
      const {a,b,c}=hit.face;
      const w=T.Triangle.getBarycoord(hit.point,vertex(a),vertex(b),vertex(c),new T.Vector3());
      return w ? {a,b,c,w} : null;
    },
    dispose(){
      resize.disconnect(); cancelAnimationFrame(raf);
      main.removeEventListener('pointermove',paint);main.removeEventListener('wheel',paint);
      zoom.dispose(); controls.dispose();
      full.scene.traverse(obj=>{if(obj instanceof T.Mesh){obj.geometry.dispose();obj.material.dispose()}});
      full.renderer.dispose();
      inset.renderer.dispose();
    }
  };
}
