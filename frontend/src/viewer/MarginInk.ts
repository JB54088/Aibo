import { DynamicDrawUsage, type InterleavedBufferAttribute, type Vector3 } from 'three';
import { LineSegments2 } from 'three/examples/jsm/lines/LineSegments2.js';
import { LineSegmentsGeometry } from 'three/examples/jsm/lines/LineSegmentsGeometry.js';
import { LineMaterial } from 'three/examples/jsm/lines/LineMaterial.js';

// Open pencil stroke, independent of the closed MarginTube. All input points
// have already passed the front-surface ray and continuity tests. Use screen
// units so zooming in doesn't hide the pencil under a thick tube.
export class MarginInk extends LineSegments2 {
  private capacity = 0;

  constructor() {
    super(new LineSegmentsGeometry(),new LineMaterial({
      color:0x201299, linewidth:1.8, transparent:true, depthTest:false, depthWrite:false,
    }));
    this.name = 'margin-ink';
    this.frustumCulled = false;
    this.renderOrder = 25.5;
    this.reset();
  }

  reset() {
    this.geometry.instanceCount = 0;
    this.visible = false;
  }

  append(previous: Vector3, points: readonly [number,number,number][]) {
    if (!points.length) return;
    const from = this.geometry.instanceCount;
    const count = from + points.length;
    if (count > this.capacity) {
      this.capacity = Math.max(512,this.capacity*2,count);
      const storage = new Float32Array(6*this.capacity);
      if (from) storage.set((this.geometry.getAttribute('instanceStart') as InterleavedBufferAttribute).data.array);
      this.geometry.dispose();
      this.geometry = new LineSegmentsGeometry().setPositions(storage);
      (this.geometry.getAttribute('instanceStart') as InterleavedBufferAttribute).data.setUsage(DynamicDrawUsage);
    }
    const start = this.geometry.getAttribute('instanceStart') as InterleavedBufferAttribute;
    const end = this.geometry.getAttribute('instanceEnd') as InterleavedBufferAttribute;
    for (let i=0; i<points.length; ++i) {
      if (i===0) start.setXYZ(from,previous.x,previous.y,previous.z);
      else start.setXYZ(from+i,...points[i-1]);
      end.setXYZ(from+i,...points[i]);
    }
    start.data.addUpdateRange(from*6,points.length*6);
    start.data.needsUpdate = true;
    this.geometry.instanceCount = count;
    this.visible = true;
  }
}
