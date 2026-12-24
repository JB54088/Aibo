// 牙冠变换参数（前端预览与算法重算共用同一组参数）。

import * as THREE from 'three';

/** 相对当前算法就位（placement）的增量变换：世界坐标平移(mm)、欧拉角(度, XYZ)、等比缩放。 */
export interface CrownTransform {
  tx: number;
  ty: number;
  tz: number;
  rx: number;
  ry: number;
  rz: number;
  scale: number;
}

export type TransformMode = 'translate' | 'rotate' | 'scale';

export const IDENTITY_TRANSFORM: CrownTransform = {
  tx: 0,
  ty: 0,
  tz: 0,
  rx: 0,
  ry: 0,
  rz: 0,
  scale: 1,
};

export function isIdentityTransform(t: CrownTransform): boolean {
  return (
    Math.abs(t.tx) < 1e-6 &&
    Math.abs(t.ty) < 1e-6 &&
    Math.abs(t.tz) < 1e-6 &&
    Math.abs(t.rx) < 1e-6 &&
    Math.abs(t.ry) < 1e-6 &&
    Math.abs(t.rz) < 1e-6 &&
    Math.abs(t.scale - 1) < 1e-6
  );
}

/** 与 Three.js 视口预览一致的旋转四元数（Euler 'XYZ'）→ [x, y, z, w]，交给 WASM 算法使用。 */
export function transformQuaternion(t: CrownTransform): [number, number, number, number] {
  const euler = new THREE.Euler(
    THREE.MathUtils.degToRad(t.rx),
    THREE.MathUtils.degToRad(t.ry),
    THREE.MathUtils.degToRad(t.rz),
    'XYZ'
  );
  const q = new THREE.Quaternion().setFromEuler(euler);
  return [q.x, q.y, q.z, q.w];
}
