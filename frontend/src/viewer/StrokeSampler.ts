import { Vector2, type Vector3, type OrthographicCamera, type PerspectiveCamera, type Intersection } from 'three';

export type BrushPick = [face: number, a: number, b: number, c: number];

export function brushPick(hit: Intersection): BrushPick | undefined {
  const {faceIndex, barycoord: w} = hit;
  if (faceIndex == null || !w || !Number.isFinite(w.x + w.y + w.z)) return;
  return [faceIndex, w.x, w.y, w.z];
}

export function strokeSpacing(radius: number) {
  return Math.max(0.08, radius * 0.13);
}

// A perspective view projects a plane parallel to the screen affinely.
// Freeze that metric at press time so changes in relief never add dabs.
export function strokeMetric(camera: PerspectiveCamera | OrthographicCamera, hit: Vector3): Vector2 {
  const depth = 'isOrthographicCamera' in camera ? 1 : -hit.clone().applyMatrix4(camera.matrixWorldInverse).z;
  const m = camera.projectionMatrix.elements;
  return new Vector2(depth / m[0], depth / m[5]);
}

// The caller stamps the first point once. The rest of the samples depend
// only on length along the pointer polyline (including coalesced corners).
// Sample in view coordinates and raycast each point on the visible surface.
export class StrokeSampler {
  private readonly last: Vector2;
  private readonly scale: Vector2;
  private readonly spacing: number;
  private remaining: number;

  constructor(start: Vector2, mmPerUnit: Vector2, spacing: number) {
    if (!(spacing > 0) || !Number.isFinite(spacing)) throw Error('笔刷采样间距无效');
    this.last = start.clone();
    this.scale = mmPerUnit.clone();
    this.spacing = this.remaining = spacing;
  }

  append(next: Vector2, emit: (cursor: Vector2) => void) {
    const dx = (next.x - this.last.x) * this.scale.x;
    const dy = (next.y - this.last.y) * this.scale.y;
    const length = Math.hypot(dx, dy);
    if (!Number.isFinite(length) || !length) return;
    const epsilon = 1e-9 * this.spacing;
    let d = this.remaining;
    while (d <= length + epsilon) {
      emit(this.last.clone().lerp(next, Math.min(1, d / length)));
      d += this.spacing;
    }
    this.remaining = d - length;
    this.last.copy(next);
  }
}
