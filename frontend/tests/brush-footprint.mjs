import assert from 'node:assert/strict';
import test from 'node:test';
import { BufferGeometry, Float32BufferAttribute, MeshStandardMaterial, ShaderLib, Vector3 } from 'three';
import { BrushFootprint } from '../src/viewer/BrushFootprint.ts';
import { BrushPreview } from '../src/viewer/BrushPreview.ts';
import { applyBrushPatches, updateCrownBuffers } from '../src/viewer/CrownBuffers.ts';
import { Ray } from 'three';
import { cachedSurface, getSurface } from '../src/features/margin-editor/marginSection.ts';

test('multiple streamed patches update local normals and never mutate a saved crown',()=>{
  const g=mesh([0,0,0, 1,0,0, 0,1,0],[0,1,2]);
  g.computeBoundingSphere();
  const xyz=g.attributes.position.array, normals=g.attributes.normal.array;
  const stamp=new Uint32Array(7);
  stamp[0]=1;
  const values=new Float32Array(stamp.buffer);
  values.set([1,0,2,0,1,0],1);
  applyBrushPatches(g,[stamp]);
  const working=g.attributes.position.array;
  assert.notEqual(working,xyz);
  assert.equal(working[5],2);
  assert.equal(xyz[5],0);
  assert.equal(normals[4],0);
  assert.equal(g.attributes.normal.getY(1),1);
  assert(g.boundingSphere.containsPoint(new Vector3(1,0,2)));
  values[3]=3;
  applyBrushPatches(g,[stamp,stamp]);
  assert.equal(g.attributes.position.array,working);
  assert.equal(working[5],3);
  const committed=working.slice();
  updateCrownBuffers(g,committed,g.attributes.normal.array.slice(),false);
  values[3]=4;
  applyBrushPatches(g,[stamp]);
  assert.equal(g.attributes.position.array,working,'reuse the private buffer across consecutive strokes');
  assert.equal(committed[5],3);
  assert.equal(g.attributes.position.getZ(1),4);
});

test('an extended pick block tests the live triangle, including inward motion and release',()=>{
  const g=mesh([0,0,0, 1,0,0, 0,1,0],[0,1,2]);
  const footprint=new BrushFootprint(g),surface=getSurface(g);
  const ray=new Ray(new Vector3(1.5,.1,1),new Vector3(0,0,-1));
  const stamp=new Uint32Array(7);
  stamp[0]=1;
  const coords=new Float32Array(stamp.buffer);
  coords[6]=1;
  for(const x of [3,1,2,1]){
    coords[1]=x;
    applyBrushPatches(g,[stamp],footprint);
    assert.equal(cachedSurface(g),surface);
    assert.equal(!!surface.hit(ray),x>1);
  }
  surface.finishStroke();
  assert.equal(surface.hit(ray),null);
  assert.equal(cachedSurface(g),surface);
});

test('a stationary hover shares the press footprint until the geometry or radius changes',()=>{
  const g=mesh([0,0,0, 1,0,0, 0,1,0],[0,1,2]), b=new BrushPreview();
  const project=()=>b.project(g,new Vector3(.1,.1,0),{a:0,b:1,c:2},0);
  project();
  const ink=g.attributes.brushDistance;
  const version=ink.version;
  project();
  assert.equal(ink.version,version);
  g.attributes.normal.needsUpdate=true;
  project();
  assert.equal(ink.version,version+1);
  b.scale.setScalar(2);
  project();
  assert.equal(ink.version,version+2);
});

test('surface brush preview, connected sheet, edit refresh and inner partition', () => {
  const geometry = new BufferGeometry();
  geometry.setAttribute('position',new Float32BufferAttribute([
    0,0,0, .3,0,0, 0,.3,0, .3,.3,0,
    0,0,.01, .3,0,.01, 0,.3,.01,
  ],3));
  geometry.setIndex([0,1,2, 1,3,2, 4,5,6]);
  const patch = new BrushFootprint(geometry);
  const d = patch.attribute.array;
  const top = {a:0,b:1,c:2}, bottom = {a:4,b:5,c:6};
  const p = new Vector3();
  assert(patch.update(geometry,p,top,1,0));
  assert.deepEqual(patch.attribute.updateRanges,[{start:0,count:4}]);
  assert.equal(d[0],0);
  assert(Math.abs(d[3]-.6)<1e-6,'use path length along edges');
  assert(d[4]>1,'nearby disconnected sheet must not be tinted');
  assert(patch.update(geometry,p.setZ(geometry.attributes.position.getZ(4)),bottom,1,0));
  assert(d[0]>1 && d[4]===0,'clear old footprint on switching sheets');
  geometry.attributes.position.setX(1,.7);
  assert(patch.update(geometry,p.setZ(0),top,1,0));
  assert(Math.abs(d[1]-.7)<1e-6,'read updated positions on same topology');
  assert.equal(patch.update(geometry,p,top,1,4),false);
  assert(d.every(x=>x>1),'inner vertices cannot enter the overlay');
});

function mesh(xyz, indices) {
  const g = new BufferGeometry();
  g.setAttribute('position',new Float32BufferAttribute(xyz,3));
  g.setIndex(indices);
  g.computeVertexNormals();
  return g;
}

test('add and remove outline stays round across grid diagonals without jumping to the next sheet', () => {
  const g = mesh([
    0,0,0, .3,0,0, 0,.3,0, .3,.3,0,
    0,0,.01, .3,0,.01, 0,.3,.01,
  ], [0,1,2, 1,3,2, 4,5,6]);
  const patch = new BrushFootprint(g);
  const p = new Vector3(), face = {a:0,b:1,c:2};
  assert(patch.update(g,p,face,.5,0,true));
  const d = patch.attribute.array;
  assert(Math.abs(d[3] - Math.hypot(.3,.3)/.5) < 1e-6);
  assert(d.slice(4).every(x=>x===2));
  assert(patch.update(g,p,face,.5,0,false));
  assert(d[3]>1,'other tools retain their own edge metric');
  assert(!patch.update(g,p,face,.5,1,true));
  assert(d.every(x=>x===2));
});

test('a folded connected sheet cannot use backward normals as a bridge', () => {
  const g = mesh([
    0,0,0, .3,0,0, 0,.3,0, .3,.3,0,
    0,0,.01, .3,0,.01, 0,.3,.01, .3,.3,.01,
  ], [0,2,1, 2,3,1, 1,3,5, 5,3,7, 4,5,6, 6,5,7]);
  const patch = new BrushFootprint(g);
  const p = new Vector3(0,0,.01);
  const face = {a:4,b:5,c:6};
  assert(patch.update(g,p,face,2,0));
  assert(patch.attribute.array.slice(0,4).every(d=>d===2));
  assert(patch.attribute.array.slice(4).every(d=>d<1));
  // Only fresh normals should be used, even without replacing the index.
  for (const i of [4,5,6]) g.attributes.normal.setXYZ(i,1,0,0);
  assert(!patch.update(g,p,face,2,0));
  assert(patch.attribute.array.every(d=>d===2));
});

test('a picked lining face and its outer seam are protected', () => {
  const g = mesh([0,-1,0, 0,0,0, 1,0,0, 0,1,0], [1,2,3, 0,2,1]);
  const patch = new BrushFootprint(g);
  const p = new Vector3(0,1,0);
  assert(patch.update(g,p,{a:1,b:2,c:3},2,1));
  assert.deepEqual(Array.from(patch.attribute.array),[2,2,2,0]);
  assert(!patch.update(g,p,{a:0,b:2,c:1},2,1));
  assert(patch.attribute.array.every(d=>d===2));
});

test('indexed heap agrees with edge relaxation on a warped grid after repeated strokes', () => {
  const xyz=[], indices=[], n=11;
  for(let y=0;y<n;y++) for(let x=0;x<n;x++) {
    const b = y*n+x;
    xyz.push(.1*x,.1*y,.02*Math.cos(x+y));
    if(x && y) indices.push(b-n-1,b-n,b,b-n-1,b,b-1);
  }
  const g=mesh(xyz,indices);
  const patch = new BrushFootprint(g);
  const points=Array.from({length:n*n},(_,i)=>new Vector3().fromBufferAttribute(g.attributes.position,i));
  const radius=.56;
  for(const k of [3,216,471,12,513]) {
    const [a,b,c]=indices.slice(k,k+3);
    const hit=points[a].clone().add(points[b]).add(points[c]).divideScalar(3);
    const expected=points.map((p,i)=>[a,b,c].includes(i)?p.distanceTo(hit):Infinity);
    for(let pass=0;pass<2*n;pass++) {
      for(let j=0;j<indices.length;j++) {
        const x=indices[j],y=indices[j-j%3+(j+1)%3];
        const edge=points[x].distanceTo(points[y]);
        expected[x]=Math.min(expected[x],expected[y]+edge);
        expected[y]=Math.min(expected[y],expected[x]+edge);
      }
    }
    assert(patch.update(g,hit,{a,b,c},radius,0));
    for(const [i,d] of expected.entries()) {
      if(d<radius) assert(Math.abs(d/radius-patch.attribute.getX(i))<1e-6);
      else assert(patch.attribute.getX(i)>=1);
    }
  }
});

test('preview forwards hardness and curve and never paints a sphere on a missed or locked hit', () => {
  const g=mesh([0,0,0,1,0,0,0,1,0],[0,1,2]);
  const material=new MeshStandardMaterial(), brush=new BrushPreview();
  brush.bind(material);
  const shader={...ShaderLib.standard,uniforms:{}};
  material.onBeforeCompile(shader);
  const {uniforms}=shader;
  const visible=() => {material.onBeforeRender();return uniforms.showBrush.value;};
  const face={a:0,b:1,c:2};
  const p=new Vector3(.3,.3,0);
  assert(!visible());
  brush.settings(false,.6,.8,'smoothstep');
  brush.project(g,p,face,0);
  assert(visible());
  assert.equal(uniforms.brushHardness.value,.8);
  assert.equal(uniforms.brushSmoothstep.value,true);
  assert.deepEqual(uniforms.brushAxis.value.toArray(),[0,0,1]);
  assert(shader.vertexShader.includes('dot(normal, brushAxis)'));
  assert(shader.fragmentShader.includes('gl_FrontFacing'));
  assert(!shader.fragmentShader.includes('length(brushPoint)'));
  brush.settings(true,.3);
  assert.equal(uniforms.brushHardness.value,.5);
  assert.equal(uniforms.brushSmoothstep.value,false);
  brush.scale.setScalar(.3);
  brush.settings(false,.6);
  assert(!visible(),'radius changes must not require another pointer move');
  brush.scale.setScalar(1);
  brush.settings(false,.6);
  assert(visible());
  brush.project(g,p,face,1);
  assert(!visible());
  const old=g.attributes.brushDistance;
  g.setIndex([0,2,1]);
  brush.project(g,p,{a:0,b:2,c:1},0);
  assert.notEqual(g.attributes.brushDistance,old,'changed topology invalidates cached adjacency');
  assert(!visible());
});
