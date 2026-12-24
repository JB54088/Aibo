import { BufferAttribute, DynamicDrawUsage, type BufferGeometry, type Vector3 } from 'three';

/**
 * Interpolate the brush footprint on the picked surface, including across
 * cusps. Only the overlay lives here. The kernel applies the protection mask,
 * thickness and intersection constraints before moving any vertex.
 */
export class BrushFootprint {
  private first: Int32Array;
  private next: Int32Array;
  private distance: Float64Array;
  private active: number[] = [];
  private queued: Uint8Array;
  readonly attribute: BufferAttribute;

  constructor(geometry: BufferGeometry) {
    const n = geometry.attributes.position.count;
    const index = geometry.index!;
    this.first = new Int32Array(n).fill(-1);
    this.next = new Int32Array(index.count);
    // Each index is a corner of one incident face. Reuse connectivity until
    // the geometry is replaced, but always read edge lengths from current XYZ.
    for (let k=0; k<index.count; k++) {
      const i = index.getX(k);
      this.next[k] = this.first[i];
      this.first[i] = k;
    }
    this.distance = new Float64Array(n).fill(Infinity);
    this.queued = new Uint8Array(n);
    this.attribute = new BufferAttribute(new Float32Array(n).fill(2), 1).setUsage(DynamicDrawUsage);
    geometry.setAttribute('brushDistance', this.attribute);
  }

  update(geometry: BufferGeometry, point: Vector3, face: {a:number;b:number;c:number},
    radius: number, outerOffset: number) {
    const {distance, attribute, active, first, next, queued} = this;
    for (const i of active) {
      distance[i] = Infinity;
      attribute.setX(i, 2);
    }
    active.length = 0;
    const positions = geometry.attributes.position;
    const index = geometry.index!;
    const queue: number[] = [];
    // Queue relaxation bounded by the brush radius. Include one fringe ring
    // beyond the stroke, so its contour crosses triangle interiors smoothly.
    function relax(i: number, x: number, y: number, z: number, base: number) {
      if (i < outerOffset || distance[i] <= base) return;
      const dx=positions.getX(i)-x, dy=positions.getY(i)-y, dz=positions.getZ(i)-z;
      const d = base + Math.sqrt(dx*dx+dy*dy+dz*dz);
      if (d >= distance[i]) return;
      if (distance[i] === Infinity) active.push(i);
      distance[i] = d;
      if (d < radius && !queued[i]) {
        queue.push(i);
        queued[i] = 1;
      }
    }
    for (const i of [face.a,face.b,face.c]) relax(i,point.x,point.y,point.z,0);
    for (let cursor=0; cursor<queue.length; cursor++) {
      const i = queue[cursor];
      queued[i] = 0;
      const x=positions.getX(i), y=positions.getY(i), z=positions.getZ(i);
      for (let k=first[i]; k>=0; k=next[k]) {
        const f = k - k%3;
        relax(index.getX(f+(k+1)%3), x,y,z,distance[i]);
        relax(index.getX(f+(k+2)%3), x,y,z,distance[i]);
      }
    }
    for (const i of active) attribute.setX(i, Math.min(2,distance[i]/radius));
    attribute.needsUpdate = true;
    return queue.length > 0;
  }
}
