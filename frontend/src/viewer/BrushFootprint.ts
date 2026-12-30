import { BufferAttribute, DynamicDrawUsage, Vector3, type BufferGeometry } from 'three';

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
  private minNeighbor: Uint32Array;
  private heap: number[] = [];
  private slot: Int32Array;
  readonly axis = new Vector3();
  readonly attribute: BufferAttribute;

  constructor(geometry: BufferGeometry) {
    const n = geometry.attributes.position.count;
    const index = geometry.index!;
    this.first = new Int32Array(n).fill(-1);
    this.next = new Int32Array(index.count);
    this.minNeighbor = new Uint32Array(n).fill(0xffffffff);
    // Each index is a corner of one incident face. Reuse connectivity until
    // the geometry is replaced, but always read edge lengths from current XYZ.
    for (let k=0; k<index.count; k++) {
      const i = index.getX(k);
      this.next[k] = this.first[i];
      this.first[i] = k;
      const f = k - k%3;
      this.minNeighbor[i] = Math.min(this.minNeighbor[i], index.getX(f+(k+1)%3), index.getX(f+(k+2)%3));
    }
    this.distance = new Float64Array(n).fill(Infinity);
    this.slot = new Int32Array(n).fill(-1);
    this.attribute = new BufferAttribute(new Float32Array(n).fill(2), 1).setUsage(DynamicDrawUsage);
    geometry.setAttribute('brushDistance', this.attribute);
  }

  incidentCorners(vertex: number, visit: (corner: number) => void) {
    for (let k=this.first[vertex]; k>=0; k=this.next[k]) visit(k);
  }

  update(geometry: BufferGeometry, point: Vector3, face: {a:number;b:number;c:number},
    radius: number, outerOffset: number, relief = false) {
    const {distance, attribute, active, first, next, minNeighbor, axis, heap, slot} = this;
    // Include both the old and new ink in the upload. Three merges ranges
    // when several pointer events are delivered before the next render.
    let start = distance.length, end = -1;
    for (const i of active) {
      distance[i] = Infinity;
      attribute.setX(i, 2);
      start = Math.min(start,i);
      end = Math.max(end,i);
    }
    active.length = 0;
    const finish = (visible:boolean) => {
      if (end >= start) {
        attribute.addUpdateRange(start, end - start + 1);
        attribute.needsUpdate = true;
      }
      return visible;
    };
    if (!(radius > 0) || !Number.isFinite(radius) ||
        Math.min(face.a,face.b,face.c) < outerOffset) return finish(false);
    const positions = geometry.attributes.position;
    const normals = geometry.attributes.normal;
    const index = geometry.index!;
    const origin = new Vector3().fromBufferAttribute(positions, face.a);
    const u = new Vector3().fromBufferAttribute(positions,face.b).sub(origin);
    const v = new Vector3().fromBufferAttribute(positions,face.c).sub(origin);
    axis.crossVectors(u,v).normalize();
    if (!axis.lengthSq()) return finish(false);
    if (relief && normals) {
      // Interpolate the hit normal before applying the back-face gate.
      const cross = new Vector3().crossVectors(u,v);
      const q = new Vector3().subVectors(point, origin);
      const b = q.clone().cross(v).dot(cross) / cross.lengthSq();
      const c = u.cross(q).dot(cross) / cross.lengthSq();
      const n = origin.fromBufferAttribute(normals,face.a).multiplyScalar(1-b-c)
        .addScaledVector(u.fromBufferAttribute(normals,face.b), b)
        .addScaledVector(v.fromBufferAttribute(normals,face.c), c).normalize();
      if (n.dot(axis) > .25) axis.copy(n);
    }
    const pathLimit = relief ? radius * Math.SQRT2 : radius;
    const chord = (i:number) => Math.hypot(positions.getX(i)-point.x,
      positions.getY(i)-point.y, positions.getZ(i)-point.z);
    function front(i:number) {
      if (normals) return axis.x*normals.getX(i) + axis.y*normals.getY(i) + axis.z*normals.getZ(i) > 0;
      // Some raw geometries only carry XYZ. Match area weighting without
      // changing the input normals or scanning unrelated faces.
      origin.fromBufferAttribute(positions,i);
      let dot = 0;
      for (let k=first[i]; k>=0; k=next[k]) {
        const f = k - k%3;
        u.fromBufferAttribute(positions,index.getX(f+(k+1)%3)).sub(origin);
        v.fromBufferAttribute(positions,index.getX(f+(k+2)%3)).sub(origin);
        dot += u.cross(v).dot(axis);
      }
      return dot > 0;
    }

    // Indexed minimum heap for the same truncated edge walk as the Rust
    // brush. An extra fringe ring interpolates the outline only.
    function relax(i: number, x: number, y: number, z: number, base: number) {
      if (i < outerOffset || minNeighbor[i] < outerOffset || distance[i] <= base) return;
      const dx=positions.getX(i)-x, dy=positions.getY(i)-y, dz=positions.getZ(i)-z;
      const d = base + Math.sqrt(dx*dx+dy*dy+dz*dz);
      if (!(d < distance[i])) return;
      if (distance[i] === Infinity) {
        if (!front(i)) return;
        active.push(i);
      }
      distance[i] = d;
      if (d >= pathLimit || (relief && chord(i) >= radius)) return;
      let at = slot[i] < 0 ? heap.length : slot[i];
      while (at > 0) {
        const parent = (at - 1) >> 1;
        if (distance[heap[parent]] <= d) break;
        slot[heap[parent]] = at;
        heap[at] = heap[parent];
        at = parent;
      }
      heap[at] = i;
      slot[i] = at;
    }
    for (const i of [face.a,face.b,face.c]) relax(i,point.x,point.y,point.z,0);
    const visible = heap.length > 0;
    while (heap.length) {
      const i = heap[0], last = heap.pop()!;
      slot[i] = -1;
      if (heap.length) {
        let at = 0;
        while (2*at+1 < heap.length) {
          let child = 2*at+1;
          if (child+1 < heap.length && distance[heap[child+1]] < distance[heap[child]]) child++;
          if (distance[last] <= distance[heap[child]]) break;
          slot[heap[child]] = at;
          heap[at] = heap[child];
          at = child;
        }
        heap[at] = last;
        slot[last] = at;
      }
      const x=positions.getX(i), y=positions.getY(i), z=positions.getZ(i);
      for (let k=first[i]; k>=0; k=next[k]) {
        const f = k - k%3;
        relax(index.getX(f+(k+1)%3), x,y,z,distance[i]);
        relax(index.getX(f+(k+2)%3), x,y,z,distance[i]);
      }
    }
    for (const i of active) {
      start = Math.min(start,i);
      end = Math.max(end,i);
      const d = relief ? Math.max(chord(i), distance[i] / Math.SQRT2) : distance[i];
      attribute.setX(i, Math.min(2,d/radius));
    }
    return finish(visible);
  }
}
