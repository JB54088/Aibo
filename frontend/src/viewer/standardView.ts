import { Box3, MathUtils, Vector3, type BufferAttribute, type Mesh } from 'three';
import type { ViewCamera } from './DentalCamera.ts';

// Scan groups share one position buffer. Recompute only when the scan or its
// masked index changes. The selected tooth is drawn separately as the focus.
const scanBoxes = new WeakMap<BufferAttribute, Box3[]>();

export function visibleBounds(objects: (Mesh | null)[]) {
  const box = new Box3();
  for (const obj of objects) {
    if (!obj?.visible) continue;
    const { material, geometry } = obj;
    obj.updateWorldMatrix(true, false);
    const index = geometry.index;
    if (Array.isArray(material) && index && geometry.groups.length) {
      let groups = scanBoxes.get(index);
      if (!groups) {
        const pos = geometry.getAttribute('position');
        const point = new Vector3();
        groups = geometry.groups.map(({ start, count }) => {
          const bounds = new Box3();
          for (let i = start; i < start + count; i += 3) {
            const a = index.getX(i), b = index.getX(i + 1), c = index.getX(i + 2);
            if (a === b || a === c || b === c) continue;
            bounds.expandByPoint(point.fromBufferAttribute(pos, a));
            bounds.expandByPoint(point.fromBufferAttribute(pos, b));
            bounds.expandByPoint(point.fromBufferAttribute(pos, c));
          }
          return bounds;
        });
        scanBoxes.set(index, groups);
      }
      geometry.groups.forEach(({ materialIndex }, i) => {
        if (material[materialIndex ?? 0]?.visible) box.union(groups[i].clone().applyMatrix4(obj.matrixWorld));
      });
    } else if (Array.isArray(material) ? material.some(m => m.visible) : material.visible) {
      if (!geometry.boundingBox) geometry.computeBoundingBox();
      box.union(geometry.boundingBox!.clone().applyMatrix4(obj.matrixWorld));
    }
  }
  return box;
}

export const standardDirections = [
  [0, -1, 0], [0, 1, 0], [0, 0, 1], [0, 0, -1], [-1, 0, 0], [1, 0, 0],
] as const;

export function standardDistance(box: Box3, camera: ViewCamera) {
  const size = box.getSize(new Vector3());
  // Keep the scale when comparing views. Fit the nearest face in each
  // orientation, including the horizontal constraint on narrow canvases.
  const scale = 0.62 / Math.tan(MathUtils.degToRad(camera.fov / 2));
  const fit = (width: number, height: number, depth: number) =>
    ('frameDistance' in camera ? 0 : depth / 2) + Math.max(width / camera.aspect, height, 1) * scale;
  return Math.max(fit(size.x, size.z, size.y), fit(size.x, size.y, size.z), fit(size.y, size.z, size.x));
}
