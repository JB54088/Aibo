import * as THREE from 'three';
import { cachedSurface } from '../features/margin-editor/marginSection.ts';

/** Use the margin index when ready. Never rebuild a changing sculpt mesh in a pointer event. */
export class SurfacePicker {
  pick(obj: THREE.Mesh, raycaster: THREE.Raycaster): THREE.Intersection | null {
    return this.query(obj, raycaster);
  }

  blocked(obj: THREE.Mesh, raycaster: THREE.Raycaster, maxDistance: number): boolean {
    return maxDistance > 0 && this.query(obj, raycaster, maxDistance) !== null;
  }

  private query(obj: THREE.Mesh, raycaster: THREE.Raycaster, limit?: number): THREE.Intersection | null {
    if (!obj.visible || !obj.layers.test(raycaster.layers)) return null;
    // A transform preview can change between the last render and this pointer event.
    obj.updateWorldMatrix(true, false);
    const { geometry, material } = obj;
    const visible = (i: number) => Array.isArray(material) ? !!material[i]?.visible : material.visible;
    const surface = cachedSurface(geometry);
    // Three ignores geometry groups for a single material and requires groups for arrays.
    // Keep two-sided scans on the cached path. Mixed sides and custom raycasts
    // use the native implementation so each group's visibility stays correct.
    const side = Array.isArray(material) ? material[0]?.side : material.side;
    if (!surface || obj.raycast !== THREE.Mesh.prototype.raycast || obj.morphTargetInfluences?.length ||
        geometry.drawRange.start || geometry.drawRange.count < surface.indices.count ||
        side === THREE.BackSide ||
        (Array.isArray(material) ? !geometry.groups.length || material.some(m => m.side !== side)
          : geometry.groups.length)) {
      return raycaster.intersectObject(obj, false).find(hit =>
        (limit === undefined || hit.distance < limit) && visible(hit.face?.materialIndex ?? 0)) ?? null;
    }

    const localRay = raycaster.ray.clone().applyMatrix4(new THREE.Matrix4().copy(obj.matrixWorld).invert());
    const localPoint = new THREE.Vector3(), point = new THREE.Vector3();
    let offset = -1, materialIndex = 0, distance = limit ?? Infinity;
    surface.visitHits(localRay, (hit, i, group) => {
      // Compare in world units, including nonuniform scales and near/far clipping.
      const d = point.copy(hit).applyMatrix4(obj.matrixWorld).distanceTo(raycaster.ray.origin);
      if (d < raycaster.near || d > raycaster.far || d >= distance) return false;
      distance = d;
      offset = i;
      materialIndex = group;
      localPoint.copy(hit);
      return limit !== undefined;
    }, visible, side === THREE.DoubleSide);
    if (offset < 0) return null;
    const result: THREE.Intersection = { object: obj, point: point.copy(localPoint).applyMatrix4(obj.matrixWorld), distance };
    if (limit !== undefined) return result;

    // Only the closest face needs interpolation. Three reports face normals in mesh space.
    const { indices, positions } = surface;
    const a = indices.getX(offset), b = indices.getX(offset + 1), c = indices.getX(offset + 2);
    const triangle = new THREE.Triangle().setFromAttributeAndIndices(positions, a, b, c);
    result.faceIndex = offset / 3;
    result.face = { a, b, c, normal: triangle.getNormal(new THREE.Vector3()), materialIndex };
    const weights = new THREE.Vector3();
    triangle.getBarycoord(localPoint, weights);
    result.barycoord = weights;
    const { normal, uv, uv1 } = geometry.attributes;
    if (normal) {
      result.normal = THREE.Triangle.getInterpolatedAttribute(normal, a, b, c, weights, new THREE.Vector3());
      if (result.normal.dot(localRay.direction) > 0) result.normal.negate();
    }
    if (uv) result.uv = THREE.Triangle.getInterpolatedAttribute(uv, a, b, c, weights, new THREE.Vector2());
    if (uv1) result.uv1 = THREE.Triangle.getInterpolatedAttribute(uv1, a, b, c, weights, new THREE.Vector2());
    return result;
  }
}
