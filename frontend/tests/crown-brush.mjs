import test from 'node:test';
import assert from 'node:assert/strict';
import { BufferGeometry, Float32BufferAttribute, MeshStandardMaterial, Ray, ShaderLib, Vector3 } from 'three';
import { brushMode, initialBrushSettings, profileKey, maskOperation, protectedVertices } from '../src/features/crown-editor/crownBrush.ts';
import { BrushPreview } from '../src/viewer/BrushPreview.ts';
import { updateAttribute } from '../src/viewer/CrownBuffers.ts';
import { cachedSurface, getSurface } from '../src/features/margin-editor/marginSection.ts';

test('crown brush operations keep WASM geometry mode IDs and independent brush settings', () => {
  assert.deepEqual(brushMode,{drag:0,add:1,remove:2,smooth:3,flatten:4,refine:7,paint:8,erase:9});
  assert.equal(maskOperation(7), undefined);
  assert.equal(maskOperation(8), 'paint');
  assert.equal(maskOperation(9), 'erase');
  const brushes = initialBrushSettings();
  assert.deepEqual(Object.keys(brushes).sort(),[...new Set(Object.keys(brushMode).map(profileKey))].sort());
  brushes[profileKey('paint')].strength = .45;
  assert.equal(brushes[profileKey('erase')].strength, .45);
  brushes.smooth.radius=3.2;
  assert.equal(brushes.flatten.radius,1.6);
  assert.equal(brushes.add.strength,.6);
  assert.equal(brushes.drag.radius,1.6);
  brushes.drag.radius=2.4;
  assert.equal(brushes.add.radius,1.6);
});

test('soft mask colors persist across position updates and hide without touching the measurement map or geometry', () => {
  const brush = new BrushPreview(), material = new MeshStandardMaterial();
  brush.bind(material);
  const shader = {...ShaderLib.standard, uniforms:{}};
  material.onBeforeCompile(shader);
  const geometry = new BufferGeometry();
  const xyz = new Float32BufferAttribute([0,0,0,1,0,0,0,1,0],3);
  const heat = new Float32BufferAttribute([1,0,0,0,1,0,0,0,1],3);
  geometry.setAttribute('position', xyz);
  geometry.setAttribute('color', heat);
  const weights = new Float32Array([0,.5,1]);
  assert.equal(protectedVertices(weights),2);
  assert.equal(protectedVertices(null),0);
  assert.equal(brush.maskVisible,false);
  brush.setMask(geometry, weights);
  assert.equal(shader.uniforms.showProtection.value,true);
  const attribute = geometry.attributes.crownProtection;
  assert.equal(attribute.array,weights);
  brush.settings(false,1,.8,'gaussian',0,'paint');
  assert.equal(shader.uniforms.maskTool.value,1);
  brush.settings(false,1,.8,'gaussian',0,'erase');
  assert.equal(shader.uniforms.maskTool.value,-1);
  brush.settings(true,.6);
  assert.equal(shader.uniforms.maskTool.value,0);
  assert.equal(brush.maskVisible,true);
  brush.setMask(geometry,weights);
  assert.equal(attribute.version,0,'unchanged weights must not trigger GPU uploads');
  brush.setMask(geometry,new Float32Array([1,.5,0]));
  assert.equal(geometry.attributes.crownProtection,attribute);
  assert.equal(attribute.version,1);
  brush.setMask(geometry,null);
  assert.equal(brush.maskVisible,false);
  brush.setMask(geometry,new Float32Array([1]));
  assert.equal(brush.maskVisible,false,'refuse an overlay for a different vertex count');
  assert.equal(geometry.attributes.position,xyz);
  assert.equal(geometry.attributes.color,heat);
  assert.equal(xyz.version,0);
  assert.equal(heat.version,0);
});

test('a sparse crown update reuses the pick index and refits all incident blocks before the next ray', () => {
  const g = new BufferGeometry();
  const xyz = [], faces = [];
  for (let i=0; i<200; i++) {
    const x = 4*i;
    xyz.push(x,0,0,x+1,0,0,x,1,0);
    faces.push(3*i,3*i+1,3*i+2);
  }
  g.setAttribute('position',new Float32BufferAttribute(xyz,3));
  g.setIndex(faces);
  g.computeVertexNormals();
  g.computeBoundingSphere();
  const brush = new BrushPreview(), surface = getSurface(g);
  brush.project(g,new Vector3(.1,.1,0),{a:0,b:1,c:2},0);
  const ray = new Ray(new Vector3(-2,.1,2),new Vector3(0,0,-1));
  assert.equal(surface.hit(ray),null);
  const next = new Float32Array(xyz);
  next[0] = -4;
  next[9*120] += .2;
  const normals = g.attributes.normal.array.slice();
  brush.updateCrown(g,next,normals,true);
  assert.equal(cachedSurface(g),surface);
  assert.equal(surface.hit(ray).x,-2);
  assert(g.boundingSphere.containsPoint(new Vector3(-4,0,0)));
  assert.deepEqual(g.attributes.position.updateRanges,[{start:0,count:1},{start:9*120,count:1}]);
  assert.equal(g.attributes.normal.updateRanges.length,0);
  g.setIndex([...faces]);
  brush.updateCrown(g,new Float32Array(xyz),normals,false);
  assert.equal(cachedSurface(g),undefined,'must rebuild after an index change');
  assert.equal(getSurface(g).hit(ray),null);
});

test('pending uploads include all edits before a render, even across many scattered dabs', () => {
  const attr = new Float32BufferAttribute(new Float32Array(40000),1);
  for (let i=0; i<100; i++) {
    const next = attr.array.slice();
    next[i*300] = 1;
    assert(updateAttribute(attr,next));
  }
  assert(attr.updateRanges.length <= 64);
  for (let i=0; i<100; i++) {
    assert(attr.updateRanges.some(({start,count}) => start <= 300*i && 300*i < start + count));
  }
  assert(!updateAttribute(attr,attr.array.slice()));
})
