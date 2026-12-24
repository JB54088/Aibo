import assert from 'node:assert/strict';
import { BufferGeometry, Float32BufferAttribute, Vector3 } from 'three';
import { BrushFootprint } from '../src/viewer/BrushFootprint.ts';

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
console.log('PASS surface brush preview, connected sheet, edit refresh and inner partition');
