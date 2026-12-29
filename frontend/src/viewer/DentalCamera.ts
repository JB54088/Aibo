import { MathUtils, OrthographicCamera, Vector3, type Box3, type PerspectiveCamera } from 'three';

/** A parallel CAD view. The reference angle only converts the existing framing
 * distances into a viewport height in mm. It never introduces perspective. */
export class DentalCamera extends OrthographicCamera {
  readonly fov: number;
  frameDistance = 1;
  private readonly sceneCenter = new Vector3();
  private sceneRadius = 1;

  constructor(referenceAngle = 38) {
    super(-1, 1, 1, -1, 0.01, 1000);
    this.fov = referenceAngle;
  }

  get aspect() { return this.right / this.top; }
  set aspect(ratio: number) {
    this.right = this.top * ratio;
    this.left = -this.right;
  }

  cover(box: Box3, target: Vector3) {
    if (box.isEmpty()) return;
    box.getCenter(this.sceneCenter);
    this.sceneRadius = box.getSize(new Vector3()).length() * 0.5;
    this.frame(target, this.frameDistance);
  }

  frame(target: Vector3, distance: number) {
    const aspect = this.aspect;
    this.frameDistance = Math.max(distance, 1e-4);
    this.top = this.frameDistance * Math.tan(MathUtils.degToRad(this.fov * 0.5));
    this.bottom = -this.top;
    this.aspect = aspect;
    // The entire bounding sphere stays between the clip planes through pan,
    // orbit and zoom. Raycaster origins also stay in front of the scan.
    const standOff = this.sceneRadius + this.sceneCenter.distanceTo(target) + 2;
    this.position.set(0,0,standOff).applyQuaternion(this.quaternion).add(target);
    this.far = 2 * standOff;
    this.updateProjectionMatrix();
    this.updateMatrixWorld();
  }
}

export type ViewCamera = DentalCamera | PerspectiveCamera;
