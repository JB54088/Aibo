import { Vector3, type BufferAttribute, type BufferGeometry } from 'three';
import { cachedSurface } from '../features/margin-editor/marginSection.ts';
import type { BrushFootprint } from './BrushFootprint.ts';

// Worker snapshots are immutable. Compare scalar values before replacing the
// array; Three merges all pending ranges before the next GPU render.
const LOCAL_LIMIT = 16384;

// Buffer attributes initially alias immutable React snapshots. Copy on the
// first write only, and never mutate the saved version used for undo/replay.
const streaming=new WeakSet<ArrayBufferLike>();
export function applyBrushPatches(geometry:BufferGeometry, patches:Uint32Array[], brush?:BrushFootprint) {
  if(!patches.length)return;
  const pos=geometry.getAttribute('position') as BufferAttribute;
  const normal=geometry.getAttribute('normal') as BufferAttribute;
  if(!(pos.array instanceof Float32Array)||!(normal.array instanceof Float32Array))return;
  for(const a of [pos,normal]) if(!streaming.has(a.array.buffer)){
    a.array=a.array.slice();
    streaming.add(a.array.buffer);
  }
  const surface=cachedSurface(geometry);
  const moved:number[]=[];
  let start=Infinity,end=-1;
  const flush=()=>{
    if(end<0)return;
    for(const a of [pos,normal])a.addUpdateRange(3*start,3*(end-start+1));
    start=Infinity;end=-1;
  };
  const sphere=geometry.boundingSphere;
  let r2=sphere?sphere.radius**2:0;
  const point=new Vector3();
  for(const words of patches){
    const f=new Float32Array(words.buffer,words.byteOffset,words.length);
    for(let j=0;j<words.length;j+=7){
      const i=words[j],k=3*i;
      if(i>=pos.count||j+6>=words.length)throw Error('笔画与牙冠网格不匹配');
      if(i>end+42&&pos.updateRanges.length<48)flush();
      start=Math.min(start,i); end=Math.max(end,i);
      if(pos.array[k]!==f[j+1]||pos.array[k+1]!==f[j+2]||pos.array[k+2]!==f[j+3]){
        moved.push(i);
        pos.setXYZ(i,f[j+1],f[j+2],f[j+3]);
        if(sphere)r2=Math.max(r2,point.fromArray(f,j+1).distanceToSquared(sphere.center));
      }
      normal.setXYZ(i,f[j+4],f[j+5],f[j+6]);
    }
  }
  flush();
  for(const a of [pos,normal]){
    if(a===pos&&!moved.length)continue;
    if(a.updateRanges.length>64){a.clearUpdateRanges();a.addUpdateRange(0,a.array.length)}
    a.needsUpdate=true;
  }
  geometry.boundingBox=null;
  if(sphere&&r2>sphere.radius**2)sphere.radius=Math.sqrt(r2)+1e-8;
  if(surface&&brush&&moved.length&&geometry.attributes.brushDistance===brush.attribute)
    surface.refitCrown(geometry,moved,brush,true);
}
export function updateAttribute(attr: BufferAttribute, next: Float32Array, moved?: number[]) {
  const prev = attr.array;
  if (prev === next) return false;
  if (prev.length !== next.length) throw Error('牙冠顶点数量改变，需要重新建立渲染网格');
  let start = -1, end = -1, vertex = -1;
  for (let i=0; i<next.length; i++) {
    if (prev[i] === next[i]) continue;
    if (start < 0) start = i;
    // Merge nearby writes. Bound GPU calls even for scrambled STL indexing.
    else if (i - end > 128 && attr.updateRanges.length < 48) {
      attr.addUpdateRange(start, end - start + 1);
      start = i;
    }
    end = i;
    if (moved && moved.length <= LOCAL_LIMIT && i >= 3*(vertex+1)) {
      vertex = Math.floor(i/3);
      moved.push(vertex);
    }
  }
  // Matching the release snapshot allows keeping the private working array
  // for the next stroke. Never transfer ownership of an immutable snapshot.
  if (start >= 0 || !streaming.has(prev.buffer)) attr.array = next;
  if (start < 0) return false;
  attr.addUpdateRange(start, end - start + 1);
  if (attr.updateRanges.length > 64) {
    attr.clearUpdateRanges();
    attr.addUpdateRange(0, next.length);
  }
  attr.needsUpdate = true;
  return true;
}

export function updateCrownBuffers(geometry: BufferGeometry, xyz: Float32Array,
    normals: Float32Array, inStroke: boolean, brush?: BrushFootprint) {
  const position = geometry.getAttribute('position') as BufferAttribute;
  const normal = geometry.getAttribute('normal') as BufferAttribute;
  const previous = cachedSurface(geometry);
  if (!inStroke) previous?.finishStroke();
  const moved: number[] = [];
  updateAttribute(normal, normals);
  if (!updateAttribute(position, xyz, moved)) return;
  geometry.boundingBox = null;
  const local = moved.length <= LOCAL_LIMIT;
  if (previous && local && brush && geometry.attributes.brushDistance === brush.attribute) {
    previous.refitCrown(geometry, moved, brush);
  }
  // During a pull retain a conservative culling sphere. The exact sphere is
  // recomputed once after the stroke queue drains.
  if (inStroke && local && geometry.boundingSphere) {
    const p = new Vector3(), sphere = geometry.boundingSphere;
    let squared = sphere.radius ** 2;
    for (const i of moved) squared = Math.max(squared, sphere.center.distanceToSquared(p.fromArray(xyz, i*3)));
    // Keep an outward rounding margin when a moved vertex lies on the sphere.
    if (squared > sphere.radius ** 2) sphere.radius = Math.sqrt(squared) + 1e-8;
  } else {
    geometry.computeBoundingSphere();
  }
}
