import { CylinderGeometry, Group, Mesh, MeshBasicMaterial, MeshStandardMaterial, Plane,
  SphereGeometry, Vector3, type PerspectiveCamera, type Raycaster } from 'three';
import type { ChannelPreview, Tilt } from '../lib/channel.ts';

const up = new Vector3(0, 1, 0);

// Geometry stays allocated while the operator tilts or resizes the preview.
export class ChannelHandle extends Group {
  private shaft = new Mesh(new CylinderGeometry(1, 1, 1, 48),
    new MeshStandardMaterial({ color: 0xffc520, roughness: 0.44 }));
  private tip = new Mesh(new SphereGeometry(1, 24, 16),
    new MeshBasicMaterial({ color: 0xff871a, transparent: true, depthTest: false, depthWrite: false }));
  private drag: { id: number; plane: Plane; start: Vector3; initial: ChannelPreview } | null = null;
  private preview: ChannelPreview | null = null;

  constructor() {
    super();
    this.tip.renderOrder = 32;
    this.add(this.shaft, this.tip);
    this.visible = false;
  }

  updatePreview(preview: ChannelPreview | null) {
    this.preview = preview;
    this.visible = !!preview;
    if (!preview) return;
    const { center, axis, height, radius } = preview;
    this.position.fromArray(center);
    this.quaternion.setFromUnitVectors(up, new Vector3(...axis));
    this.shaft.scale.set(radius, height, radius);
    this.tip.position.set(0, height / 2, 0);
    this.tip.scale.setScalar(Math.max(0.35, radius * 0.62));
    this.updateWorldMatrix(true, true);
  }

  begin(id: number, raycaster: Raycaster, camera: PerspectiveCamera) {
    if (!this.preview || this.drag || !raycaster.intersectObject(this, true).length) return false;
    const plane = new Plane().setFromNormalAndCoplanarPoint(
      camera.getWorldDirection(new Vector3()), this.tip.getWorldPosition(new Vector3()));
    const start = raycaster.ray.intersectPlane(plane, new Vector3());
    if (!start) return false;
    this.drag = { id, plane, start, initial: this.preview };
    this.shaft.material.color.setHex(0xf44430);
    this.tip.material.color.setHex(0xdc3424);
    return true;
  }

  get pointerId() { return this.drag?.id; }

  move(raycaster: Raycaster): Tilt | null {
    if (!this.drag) return null;
    const { start, initial, plane } = this.drag;
    const point = raycaster.ray.intersectPlane(plane, new Vector3());
    if (!point) return null;
    // Rotate around the crown centre. Keep the handle on the occlusal
    // side so an oblique camera cannot flip the cutting direction.
    const delta = point.sub(start).multiplyScalar(2 / initial.height);
    const [x, y, z] = initial.axis;
    const axial = Math.max(Math.abs(z) + Math.sign(z) * delta.z, 1e-4);
    return [(x + delta.x) / axial, (y + delta.y) / axial];
  }

  finish() {
    const initial = this.drag?.initial;
    this.drag = null;
    this.shaft.material.color.setHex(0xffc520);
    this.tip.material.color.setHex(0xff871a);
    return initial;
  }
}
