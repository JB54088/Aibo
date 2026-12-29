/*! @license
 * Orbit, pan and cursor zoom adapted from DentCraft's dentcraft-render/src/camera.rs.
 * MIT License
 * Copyright (c) 2026 Dr. Mahmoud ElNajar and DentCraft contributors
 *
 * Permission is hereby granted, free of charge, to any person obtaining a copy
 * of this software and associated documentation files (the "Software"), to deal
 * in the Software without restriction, including without limitation the rights
 * to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
 * copies of the Software, and to permit persons to whom the Software is
 * furnished to do so, subject to the following conditions:
 *
 * The above copyright notice and this permission notice shall be included in all
 * copies or substantial portions of the Software.
 *
 * THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
 * IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
 * FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
 * AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
 * LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
 * OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
 * SOFTWARE.
 */
import { Box3, MathUtils, Matrix4, Quaternion, Vector2, Vector3 } from 'three';
import type { ViewCamera } from './DentalCamera.ts';
import type { Mesh } from 'three';
import type { CrownPlacementData } from '../workers/worker';

const jawAxis = new Vector3(0, 0, 1);
const localRight = new Vector3(1, 0, 0);
const localUp = new Vector3(0, 1, 0);
const radiansPerPixel = 0.008;

/** 网格在世界坐标中保持不动。相机的局部 +Z 指向观察者，+Y 始终朝屏幕上方。 */
export class DentalCameraControls {
  marginOrbit = false;
  smoothZoom = false;
  rotationSpeed = 1;
  zoomSpeed = 1;
  onChange?: () => void;
  onNavigationChange?: (active: boolean) => void;
  readonly target = new Vector3();
  minDistance = 0.01;
  maxDistance = Infinity;
  private readonly camera: ViewCamera;
  private readonly canvas: HTMLCanvasElement;
  private readonly pointers = new Map<number, Vector2>();
  private readonly listeners = new AbortController();
  private active = true;
  private panning = false;
  private navigating = false;
  private motionFrame: number | null = null;
  private wheelStop: ReturnType<typeof setTimeout> | null = null;
  private zoomGoal?: number;
  private lastFrameTime = 0;

  constructor(camera: ViewCamera, canvas: HTMLCanvasElement) {
    this.camera = camera;
    this.canvas = canvas;
    this.aim();
    const { signal } = this.listeners;
    canvas.style.touchAction = 'none';
    canvas.addEventListener('pointerdown', this.down, { signal });
    canvas.addEventListener('pointermove', this.move, { signal });
    for (const type of ['pointerup', 'pointercancel', 'lostpointercapture'] as const) {
      canvas.addEventListener(type, this.end, { signal });
    }
    canvas.addEventListener('wheel', this.wheel, { passive: false, signal });
    canvas.addEventListener('contextmenu', (e) => e.preventDefault(), { signal });
  }

  set enabled(value: boolean) {
    this.active = value;
    if (!value) this.stopNavigation();
  }

  get enabled() {
    return this.active;
  }

  /** Framing scale and camera standoff are independent in parallel projection. */
  get distance() {
    return 'frameDistance' in this.camera ? this.camera.frameDistance : this.camera.position.distanceTo(this.target);
  }

  get isNavigating() {
    return this.navigating;
  }

  private notifyNavigation() {
    const moving = !!this.pointers.size || this.motionFrame !== null || this.wheelStop !== null;
    if (moving === this.navigating) return;
    this.navigating = moving;
    this.onNavigationChange?.(moving);
  }

  private cancelMotion(keepWheel = false) {
    if (this.motionFrame !== null) cancelAnimationFrame(this.motionFrame);
    this.motionFrame = null;
    this.zoomGoal = undefined;
    if (!keepWheel && this.wheelStop !== null) {
      clearTimeout(this.wheelStop);
      this.wheelStop = null;
    }
  }

  stopNavigation() {
    this.pointers.clear();
    this.cancelMotion();
    this.notifyNavigation();
  }

  dispose() {
    this.listeners.abort();
    this.onNavigationChange = this.onChange = undefined;
    this.stopNavigation();
    this.canvas.style.touchAction = '';
  }

  private canAnimate() {
    return typeof requestAnimationFrame === 'function' &&
      !(typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches);
  }

  private animate(start: number, duration: number, apply: (fraction: number) => void) {
    const step = () => {
      this.lastFrameTime = performance.now();
      const progress = MathUtils.clamp((this.lastFrameTime - start) / duration, 0, 1);
      this.motionFrame = progress < 1 ? requestAnimationFrame(step) : null;
      if (progress === 1) this.zoomGoal = undefined;
      apply(progress);
      this.notifyNavigation();
    };
    this.lastFrameTime = start;
    this.motionFrame = requestAnimationFrame(step);
    this.notifyNavigation();
  }

  /** 直接操作始终从屏幕上的当前姿态接管。 */
  transitionTo(direction: Vector3, distance: number, target = this.target, poleUp = localUp) {
    if (!direction.lengthSq()) return;
    const up = direction.x === 0 && direction.y === 0 ? poleUp : jawAxis;
    const to = new Quaternion().setFromRotationMatrix(new Matrix4().lookAt(direction, new Vector3(), up));
    this.transitionPose(target, distance, to);
  }

  /** 双击时保留命中点的视深和朝向。聚焦按钮可指定完整取景距离。 */
  focusAt(point: Vector3, distance?: number) {
    const forward = this.camera.getWorldDirection(new Vector3());
    const depth = distance ?? ('frameDistance' in this.camera ? this.distance :
      point.clone().sub(this.camera.position).dot(forward));
    if (depth > 0) this.transitionPose(point, depth);
  }

  private transitionPose(target: Vector3, distance: number, orientation?: Quaternion) {
    this.cancelMotion();
    this.pointers.clear();
    const cam = this.camera;
    const origin = this.target.clone(), end = target.clone();
    const startDistance = this.distance;
    const endDistance = MathUtils.clamp(distance, this.minDistance, this.maxDistance);
    const from = cam.quaternion.clone();
    const apply = (progress: number) => {
      const t = MathUtils.smoothstep(progress, 0, 1);
      if (orientation) cam.quaternion.slerpQuaternions(from, orientation, t);
      this.target.lerpVectors(origin, end, t);
      this.applyDistance(MathUtils.lerp(startDistance, endDistance, t));
    };
    if (this.active && this.canAnimate()) this.animate(performance.now(), 150, apply);
    else {
      apply(1);
      this.notifyNavigation();
    }
  }

  /** 仅在明确切换标准视图时定向，极点显式指定上方向。 */
  aim(poleUp = localUp) {
    const cam = this.camera;
    const back = cam.position.clone().sub(this.target);
    if (back.x === 0 && back.y === 0) cam.up.copy(poleUp);
    else cam.up.copy(jawAxis);
    cam.lookAt(this.target);
    this.place(back.length());
  }

  /** 沿当前就位轴观察边缘线，在屏幕四周为控制点和方向指示留出空间。 */
  frameMargin(points: Float32Array, offset: Vector3, axis: number[]) {
    const cam = this.camera;
    const back = new Vector3().fromArray(axis).normalize();
    if (points.length < 9 || !back.lengthSq()) return;
    const up = Math.abs(back.y) < 0.95 ? new Vector3(0, 1, 0) : new Vector3(1, 0, 0);
    const right = up.cross(back).normalize();
    const basis = new Matrix4().makeBasis(right, new Vector3().crossVectors(back, right), back);
    cam.quaternion.setFromRotationMatrix(basis).normalize();
    const toView = basis.clone().transpose();
    const bounds = new Box3(), point = new Vector3();
    for (let i = 0; i < points.length; i += 3) {
      bounds.expandByPoint(point.fromArray(points, i).applyMatrix4(toView));
    }
    bounds.getCenter(this.target).applyMatrix4(basis).add(offset);
    const size = bounds.getSize(point);
    // Leave room for adjacent teeth and the moving section on the right.
    const span = Math.max(size.y / 0.51, size.x / (0.7 * cam.aspect));
    const distance = span / (2 * Math.tan(MathUtils.degToRad(cam.fov / 2))) + ('frameDistance' in cam ? 0 : size.z / 2);
    this.place(MathUtils.clamp(distance, this.minDistance, this.maxDistance));
  }

  /** 以咬合面为正面，近中邻牙在左上方，远中邻牙在右下方。 */
  frameCrown(crown: Mesh, tooth: number, side: number, placement?: CrownPlacementData) {
    const cam = this.camera;
    const back = placement
      ? new Vector3().fromArray(placement.occlusal).normalize()
      : new Vector3(0, 0, side);
    if (!back.lengthSq()) back.set(0, 0, side);
    // DentCraft 的 placement.mesial 存的是模板 +X，第二、四象限使用镜像模板。
    const up = placement ? new Vector3().fromArray(placement.mesial) : new Vector3(0, 1, 0);
    if (placement && [2, 4].includes(Math.floor(tooth / 10))) up.negate();
    up.projectOnPlane(back);
    if (up.lengthSq() < 1e-8) {
      if (Math.abs(back.y) < 0.9) up.set(0, 1, 0);
      else up.set(1, 0, 0);
      up.projectOnPlane(back);
    }
    up.normalize().applyAxisAngle(back, MathUtils.degToRad(-18));
    const right = new Vector3().crossVectors(up, back).normalize();
    const basis = new Matrix4().makeBasis(right, up, back);
    cam.quaternion.setFromRotationMatrix(basis).normalize();

    // 只测量牙冠本身，避免把变换手柄、笔刷或整副牙弓算进取景范围。
    crown.updateWorldMatrix(true, false);
    const toView = basis.clone().transpose().multiply(crown.matrixWorld);
    const positions = crown.geometry.getAttribute('position');
    const bounds = new Box3();
    const point = new Vector3();
    for (let i = 0; i < positions.count; i++) {
      bounds.expandByPoint(point.fromBufferAttribute(positions, i).applyMatrix4(toView));
    }
    if (bounds.isEmpty()) return;
    bounds.getCenter(this.target).applyMatrix4(basis);
    const size = bounds.getSize(point);
    const tangent = Math.tan(MathUtils.degToRad(cam.fov / 2));
    // 高度约占视口的 45%，窄屏同时限制宽度，保留两侧邻牙作为参照。
    const distance = Math.max(size.y / 0.45, size.x / (0.68 * cam.aspect)) / (2 * tangent);
    this.place(MathUtils.clamp(distance + ('frameDistance' in cam ? 0 : size.z / 2), this.minDistance, this.maxDistance));
  }

  /** 聚焦、平移和缩放只改变距离或中心，保留翻转后的朝向。 */
  place(distance: number) {
    this.stopNavigation();
    this.applyDistance(distance);
  }

  private applyDistance(distance: number) {
    const cam = this.camera;
    cam.up.set(0, 1, 0).applyQuaternion(cam.quaternion);
    if ('frameDistance' in cam) cam.frame(this.target, distance);
    else {
      cam.position.set(0, 0, distance).applyQuaternion(cam.quaternion).add(this.target);
      cam.updateMatrixWorld();
    }
    this.onChange?.();
  }

  private orbit(dx: number, dy: number) {
    const cam = this.camera;
    const distance = this.distance;
    // At the occlusal pole a jaw-axis spin can't reveal either wall of the
    // preparation. In local editing tilt around both screen axes instead.
    const sensitivity = radiansPerPixel * this.rotationSpeed;
    const yaw = new Quaternion().setFromAxisAngle(this.marginOrbit ? localUp : jawAxis, -dx * sensitivity);
    const pitch = new Quaternion().setFromAxisAngle(localRight, -dy * sensitivity);
    if (this.marginOrbit) cam.quaternion.multiply(yaw);
    else cam.quaternion.premultiply(yaw);
    cam.quaternion.multiply(pitch).normalize();
    this.applyDistance(distance);
  }

  private screenOffset(x: number, y: number, distance: number) {
    const scale = (2 * distance * Math.tan(MathUtils.degToRad(this.camera.fov / 2))) /
      Math.max(1, this.canvas.clientHeight);
    return new Vector3(x, -y, 0).multiplyScalar(scale).applyQuaternion(this.camera.quaternion);
  }

  private pan(dx: number, dy: number) {
    const distance = this.distance;
    this.target.sub(this.screenOffset(dx, dy, distance));
    this.applyDistance(distance);
  }

  private zoomAt(x: number, y: number, factor: number, smooth = false) {
    const rect = this.canvas.getBoundingClientRect();
    const distance = this.distance;
    const next = MathUtils.clamp((this.zoomGoal ?? distance) * factor, this.minDistance, this.maxDistance);
    // 高频滚轮在相邻帧之间累加目标距离，避免反复重置起点使动画停住。
    const start = this.zoomGoal === undefined ? performance.now() : this.lastFrameTime;
    this.cancelMotion(true);
    if (distance === next) return;
    const offset = this.screenOffset(x - rect.left - rect.width / 2,
      y - rect.top - rect.height / 2, distance - next);
    if (smooth && this.canAnimate()) {
      const origin = this.target.clone();
      this.zoomGoal = next;
      this.animate(start, 65, progress => {
        const t = 1 - (1 - progress) ** 3;
        this.target.copy(origin).addScaledVector(offset, t);
        this.applyDistance(MathUtils.lerp(distance, next, t));
      });
    } else {
      this.target.add(offset);
      this.applyDistance(next);
    }
  }

  private wheel = (e: WheelEvent) => {
    if (!this.active) return;
    e.preventDefault();
    if (!e.deltaY) return;
    const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? this.canvas.clientHeight : 1;
    const delta = e.deltaY * unit;
    // 触控板小步输入与按住鼠标时的缩放立即生效。
    const smooth = this.smoothZoom && !this.pointers.size && (e.deltaMode !== 0 || Math.abs(delta) >= 40);
    if (this.wheelStop !== null) clearTimeout(this.wheelStop);
    this.wheelStop = setTimeout(() => {
      this.wheelStop = null;
      this.notifyNavigation();
    }, 80);
    this.notifyNavigation();
    this.zoomAt(e.clientX, e.clientY, Math.exp(delta * this.zoomSpeed * (this.smoothZoom ? 0.0011 : 0.0015)), smooth);
  };

  private down = (e: PointerEvent) => {
    if (!this.active || e.button > 2 || this.pointers.size >= 2) return;
    this.cancelMotion();
    if (!this.pointers.size) this.panning = e.button !== 0 || e.ctrlKey || e.metaKey || e.shiftKey;
    this.pointers.set(e.pointerId, new Vector2(e.clientX, e.clientY));
    this.canvas.setPointerCapture(e.pointerId);
    this.notifyNavigation();
    if (e.altKey || this.panning) {
      e.preventDefault();
      e.stopImmediatePropagation(); // 不让变换手柄同时接管相机手势
    }
  };

  private move = (e: PointerEvent) => {
    const last = this.pointers.get(e.pointerId);
    if (!last) return;
    const dx = e.clientX - last.x;
    const dy = e.clientY - last.y;
    if (!dx && !dy) return;
    if (this.pointers.size === 2) {
      const other = [...this.pointers.values()].find((p) => p !== last)!;
      const before = last.distanceTo(other);
      const after = Math.hypot(e.clientX - other.x, e.clientY - other.y);
      this.pan(dx / 2, dy / 2);
      if (before && after) this.zoomAt((e.clientX + other.x) / 2, (e.clientY + other.y) / 2, before / after);
    } else if (this.panning) this.pan(dx, dy);
    else this.orbit(dx, dy);
    last.set(e.clientX, e.clientY);
  };

  private end = (e: PointerEvent) => {
    this.pointers.delete(e.pointerId);
    this.notifyNavigation();
  };
}
