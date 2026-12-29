import { BufferAttribute, BufferGeometry, DynamicDrawUsage, MathUtils, Mesh, MeshBasicMaterial, Vector3 } from 'three';

const sides = 8;
const ring = Array.from({length:sides}, (_,i) => {
  const angle = 2*Math.PI*i/sides;
  return [Math.cos(angle),Math.sin(angle)];
});

// One ring per actual sample. The visible centreline follows the same edges
// used by picking and export, including where a coarse curve turns sharply.
export class MarginTube extends Mesh<BufferGeometry, MeshBasicMaterial> {
  readonly count: number;
  private readonly positions: BufferAttribute;

  constructor(count: number) {
    super(new BufferGeometry(), new MeshBasicMaterial({
      color:0x2114bb, transparent:true, depthTest:true, depthWrite:false,
    }));
    this.count = count;
    this.positions = new BufferAttribute(new Float32Array(3*count*sides),3).setUsage(DynamicDrawUsage);
    this.geometry.setAttribute('position',this.positions);
    const indices: number[] = [];
    for (let i=0; i<count; i++) {
      const start = i*sides, end = ((i+1)%count)*sides;
      for (let j=0; j<sides; j++) {
        const k = (j+1)%sides;
        indices.push(start+j,end+j,end+k, start+j,end+k,start+k);
      }
    }
    this.geometry.setIndex(indices);
  }

  update(points: Float32Array, axis: number[] | null) {
    const n = this.count;
    const p = new Vector3(), before = new Vector3(), after = new Vector3();
    let perimeter = 0;
    for (let i=0; i<n; i++) {
      perimeter += p.fromArray(points,i*3).distanceTo(after.fromArray(points,((i+1)%n)*3));
    }
    const handleRadius = MathUtils.clamp(perimeter*0.005,0.065,0.16);
    const radius = handleRadius*0.29;
    const reference = new Vector3().fromArray(axis ?? [0,0,1]).normalize();
    const side = new Vector3(), up = new Vector3();
    for (let i=0; i<n; i++) {
      p.fromArray(points,i*3);
      before.fromArray(points,((i+n-1)%n)*3).sub(p).normalize();
      after.fromArray(points,((i+1)%n)*3).sub(p).normalize();
      const tangent = after.sub(before).normalize();
      if (!tangent.lengthSq()) tangent.set(1,0,0);
      side.crossVectors(tangent,reference);
      if (side.lengthSq()<1e-10) {
        if (Math.abs(tangent.x)<0.9) side.set(1,0,0);
        else side.set(0,1,0);
        side.projectOnPlane(tangent);
      }
      side.normalize();
      up.crossVectors(side,tangent);
      for (let j=0; j<sides; j++) {
        const [u,v] = ring[j];
        this.positions.setXYZ(i*sides+j,
          p.x+radius*(u*side.x+v*up.x),
          p.y+radius*(u*side.y+v*up.y),
          p.z+radius*(u*side.z+v*up.z));
      }
    }
    this.positions.needsUpdate = true;
    this.geometry.computeBoundingSphere();
    return handleRadius;
  }
}
