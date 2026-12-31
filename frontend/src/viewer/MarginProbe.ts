import * as THREE from 'three';
import { getSurface, sectionFrame, snapShoulder } from '../features/margin-editor/marginSection.ts';
import { MAX_MARGIN_JOIN_MM } from '../features/margin-editor/marginRedraw.ts';

export type MarginScene = {
  focusObj: THREE.Mesh | null;
  meshObj: THREE.Mesh | null;
  marginPoints: Float32Array | null;
  marginAxis: number[] | null;
  marginHandles: number[];
  marginEditMode: boolean;
  marginSnap: boolean;
  marginTool: 'point' | 'line';
  handles: THREE.Mesh[];
};

/** The local trace and its enlarged, axis-aligned 2D view share the same polyline. */
export class MarginProbe {
  private readonly raycaster = new THREE.Raycaster();
  private readonly trace = new THREE.Line(new THREE.BufferGeometry(),
    new THREE.LineBasicMaterial({ color: 0xef1015, transparent: true, depthTest: false, depthWrite: false }));
  private readonly lens = document.createElement('div');
  private readonly chart = document.createElement('canvas');
  private readonly ctx: CanvasRenderingContext2D;
  private readonly state: MarginScene;
  private readonly content: THREE.Group;
  private readonly camera: THREE.PerspectiveCamera | THREE.OrthographicCamera;
  private readonly canvas: HTMLCanvasElement;
  private active = -1;
  private profileSide = 1;

  constructor(state: MarginScene, content: THREE.Group, camera: THREE.PerspectiveCamera | THREE.OrthographicCamera,
              canvas: HTMLCanvasElement) {
    this.state = state;
    this.content = content;
    this.camera = camera;
    this.canvas = canvas;
    this.trace.visible = false;
    this.trace.frustumCulled = false;
    this.trace.renderOrder = 26;
    content.add(this.trace);
    this.chart.width = this.chart.height = 480;
    this.ctx = this.chart.getContext('2d')!;
    this.ctx.scale(2, 2);
    this.lens.className = 'margin-profile';
    this.lens.hidden = true;
    this.lens.setAttribute('aria-hidden', 'true');
    this.lens.appendChild(this.chart);
    canvas.parentElement!.appendChild(this.lens);
  }

  get enabled() {
    const st = this.state;
    return st.marginEditMode && !!st.marginPoints && !!st.focusObj?.visible && !!st.marginAxis;
  }

  get sectionVisible() {
    return this.trace.visible && !this.lens.hidden;
  }

  private surface(object: THREE.Mesh) {
    return getSurface(object.geometry);
  }

  private doubleSided(object:THREE.Mesh) {
    const mat = object.material;
    return (Array.isArray(mat) ? mat[0] : mat)?.side === THREE.DoubleSide;
  }

  private modelRay(cursor: THREE.Vector2) {
    this.raycaster.setFromCamera(cursor, this.camera);
    const ray = this.raycaster.ray;
    ray.origin.sub(this.content.position);
    return ray;
  }

  private blocked(ray: THREE.Ray, distance: number) {
    const scan = this.state.meshObj;
    if (!scan?.visible) return false;
    const materials = scan.material;
    return !!this.surface(scan).hit(ray, i => {
      const m = Array.isArray(materials) ? materials[i] : materials;
      return !!m?.visible && m.depthWrite;
    }, distance, this.doubleSided(scan));
  }

  /** Pick handles in point mode, or the closest position on each projected
   * edge in line mode. A magnified edge can span much more than the grab radius.
   * Test occlusion at that position, including on the last-to-first edge. */
  pick(cursor: THREE.Vector2, touch = false, releaseHit?: THREE.Vector3) {
    if (!this.enabled) return null;
    const st = this.state, points = st.marginPoints!;
    const line = st.marginTool === 'line';
    // A forgiving release should never make it harder to orbit or grab a
    // single control point. Only the pencil tip gets the larger search area.
    const radius = line && releaseHit ? (touch ? 32 : 26) : touch ? 19 : line ? 10 : 12;
    const candidates = [];
    const width = this.canvas.clientWidth, height = this.canvas.clientHeight;
    if (!width || !height) return null;
    const parallel = 'isOrthographicCamera' in this.camera;
    const scale = height * this.camera.projectionMatrix.elements[5] / 2;
    const count = line ? points.length / 3 : st.marginHandles.length;
    const projected = new THREE.Vector3();
    const project = (sample: number) => {
      projected.fromArray(points, sample * 3).add(this.content.position).applyMatrix4(this.camera.matrixWorldInverse);
      const depth = -projected.z;
      projected.applyMatrix4(this.camera.projectionMatrix);
      return { x:(projected.x-cursor.x)*width/2, y:(projected.y-cursor.y)*height/2,
        depth, valid:depth>this.camera.near && Math.abs(projected.z)<=1 };
    };
    const previous = new THREE.Vector3();
    let prior = line && count ? project(count-1) : undefined;
    for (let i = 0; i < count; i++) {
      const index = line ? i : st.marginHandles[i];
      const a = prior, b = project(index);
      if (line) prior = b;
      if (!b.valid) continue;
      let {x,y} = b, t = 1;
      if (a?.valid) {
        const dx = b.x-a.x, dy = b.y-a.y;
        const length2 = dx*dx+dy*dy;
        if (length2>0) {
          const fraction = THREE.MathUtils.clamp(-(a.x*dx+a.y*dy)/length2,0,1);
          x = a.x+fraction*dx;
          y = a.y+fraction*dy;
          // Screen-space interpolation is not affine for a perspective camera.
          t = parallel ? fraction : fraction*a.depth / ((1-fraction)*b.depth+fraction*a.depth);
        }
      }
      const distance = Math.hypot(x,y);
      const visibleRadius = line ? 0 : (st.handles[i]?.userData.radius ?? 0) * scale / (parallel ? 1 : b.depth);
      if (distance > Math.max(radius, visibleRadius + 3)) continue;
      const point = new THREE.Vector3().fromArray(points,index*3);
      const before = (i+count-1)%count;
      if (t<1) point.lerp(previous.fromArray(points,before*3),1-t);
      if (releaseHit && point.distanceTo(releaseHit)>MAX_MARGIN_JOIN_MM) continue;
      const sample = t<0.5 ? before : index;
      candidates.push({sample, point, distance, offset: new THREE.Vector2(2*x/width,2*y/height)});
    }
    candidates.sort((a,b) => a.distance - b.distance);
    for (const candidate of candidates) {
      const ray = this.modelRay(cursor.clone().add(candidate.offset));
      const front = ray.origin.distanceTo(candidate.point) - 0.075;
      if (this.surface(st.focusObj!).hit(ray, undefined, front, this.doubleSided(st.focusObj!)) || this.blocked(ray, front)) continue;
      if (releaseHit && !this.visibleJoin(cursor,releaseHit,candidate)) continue;
      return candidate;
    }
    return null;
  }

  // Two points close on screen may straddle a scan hole or a neighbouring
  // wall. Trace the short gap on the visible mesh before accepting a join.
  private visibleJoin(cursor:THREE.Vector2, tip:THREE.Vector3,
    anchor:{point:THREE.Vector3;offset:THREE.Vector2;distance:number}) {
    const steps=Math.ceil(anchor.distance/4);
    const surface=this.surface(this.state.focusObj!);
    let previous=tip, length=0;
    for (let i=1;i<steps;i++) {
      const ray=this.modelRay(cursor.clone().addScaledVector(anchor.offset,i/steps));
      const p=surface.hit(ray,undefined,Infinity,this.doubleSided(this.state.focusObj!));
      if (!p || this.blocked(ray,p.distanceTo(ray.origin)-0.02)) return false;
      length+=previous.distanceTo(p);
      if (length>MAX_MARGIN_JOIN_MM) return false;
      previous=p;
    }
    return length+previous.distanceTo(anchor.point)<=MAX_MARGIN_JOIN_MM;
  }

  private highlight(sample: number) {
    this.active = sample;
    this.syncHandles();
  }

  syncHandles() {
    const st = this.state;
    st.handles.forEach((sphere, i) => {
      const hot = st.marginHandles[i] === this.active;
      sphere.scale.setScalar(sphere.userData.radius * (hot ? 1.55 : 1));
      (sphere.material as THREE.MeshPhongMaterial).color.set(hot ? 0xff3037 : 0x4130ec);
      sphere.renderOrder = hot ? 29 : 28;
    });
  }

  inspect(cursor: THREE.Vector2, drag?: { sample: number; start: THREE.Vector3; loop?: Float32Array },
          touch = false, display = true) {
    if (!this.enabled) return this.hide();
    const st = this.state;
    const pick = drag ? null : this.pick(cursor, touch);
    const target = pick ? cursor.clone().add(pick.offset) : cursor;
    const ray = this.modelRay(target);
    const surface = this.surface(st.focusObj!);
    const hit = surface.hit(ray, undefined, Infinity, this.doubleSided(st.focusObj!));
    if (!hit || this.blocked(ray, hit.distanceTo(ray.origin) - 0.02) ||
        (drag && st.marginTool === 'point' && hit.distanceTo(drag.start) > 6)) return this.hide();
    if (!display && !st.marginSnap) return hit;
    const axis = new THREE.Vector3().fromArray(st.marginAxis!).normalize();
    // A point drag holds its start plane. For a redraw take the tangent
    // where the pencil is now, on the original loop, never on the preview.
    const sectionAt = drag && st.marginTool === 'point' ? drag.start : hit;
    const { outward, normal } = sectionFrame(drag?.loop ?? st.marginPoints!, sectionAt, axis);
    const depth = 'isOrthographicCamera' in this.camera ? 1 : -hit.clone().add(this.content.position)
      .applyMatrix4(this.camera.matrixWorldInverse).z;
    const worldHeight = 2 * depth / this.camera.projectionMatrix.elements[5];
    const mmPerPixel = worldHeight / this.canvas.clientHeight;
    const tolerance = Math.min(0.15, mmPerPixel * 7);
    const profile = surface.section(hit, normal, display ? 1.6 : tolerance + 0.11);
    const position = drag && st.marginSnap ? snapShoulder(profile, hit, tolerance) : hit;
    if (!display) return position;
    const active = drag?.sample ?? pick?.sample ?? -1;
    if (active !== this.active) this.highlight(active);
    this.canvas.style.cursor = st.marginTool === 'line' && (drag || pick)
      ? 'crosshair' : drag ? 'grabbing' : pick ? 'grab' : 'default';
    this.trace.visible = profile.length >= 2;
    this.lens.hidden = !this.trace.visible;
    if (!this.trace.visible) return position;
    // Show the entire short section over the visible hit. The margin itself
    // and its handles remain depth tested even when the profile is open.
    let attr = this.trace.geometry.getAttribute('position');
    if (!attr || attr.count < profile.length) {
      this.trace.geometry.dispose();
      this.trace.geometry = new THREE.BufferGeometry();
      attr = new THREE.Float32BufferAttribute(new Float32Array(Math.max(256, profile.length * 2) * 3), 3);
      this.trace.geometry.setAttribute('position', attr);
    }
    for (let i = 0; i < profile.length; i++) {
      const p = profile[i];
      attr.setXYZ(i, p.x, p.y, p.z);
    }
    attr.needsUpdate = true;
    this.trace.geometry.setDrawRange(0, profile.length);
    // In freehand mode the old margin stays put. The red marker shows
    // its section crossing while the yellow pointer follows the pencil.
    this.draw(profile, hit, axis, outward, normal, active >= 0 && st.marginTool === 'point' ? position : null);
    return position;
  }

  private draw(profile: THREE.Vector3[], origin: THREE.Vector3, axis: THREE.Vector3,
               outward: THREE.Vector3, normal: THREE.Vector3, edited: THREE.Vector3 | null) {
    const p = origin.clone().add(this.content.position).project(this.camera);
    const width = this.canvas.clientWidth, height = this.canvas.clientHeight;
    const x = (1 + p.x) * width / 2;
    // On wide desktops the layer and tool panels float above the canvas.
    // Keep the profile inside the area between them, including after a collapse.
    const studio = this.canvas.closest('.studio');
    const rect = this.canvas.getBoundingClientRect();
    const l = studio?.querySelector('.left-dock')?.getBoundingClientRect();
    const r = studio?.querySelector('.right-dock')?.getBoundingClientRect();
    const minX = Math.max(0, l?.width ? l.right - rect.left : 0);
    const maxX = Math.min(width, r?.width ? r.left - rect.left : width);
    if (maxX <= minX) {
      this.lens.hidden = true;
      return;
    }
    // Keep the profile at reading height while the pointer traverses the rim.
    // Prefer the right even if the offset must shrink. Leave a dead band on
    // narrow screens so a small adjustment cannot flip the lens repeatedly.
    const room = maxX - x;
    const base = Math.min(240, width * 0.4, height * 0.45, (maxX - minX) * 0.43);
    // At 1280 px the strip beside the rightmost handle is usually 180–225 px.
    // Scale down a little there rather than covering the opposite rim.
    if (room < base * 0.64 + 14) this.profileSide = -1;
    else if (room >= base * 0.74 + 14) this.profileSide = 1;
    const size = Math.max(1, Math.min(base, (this.profileSide === 1 ? room : x - minX) - 14));
    const offset = Math.min(250, base * 1.12);
    const left = THREE.MathUtils.clamp(x + this.profileSide * offset - size / 2, minX, maxX - size);
    const top = Math.max(0, height * 0.30 - size / 2);
    this.lens.style.cssText = `width:${size}px;height:${size}px;transform:translate(${left}px,${top}px)`;
    const ctx = this.ctx;
    const toChart = (q: THREE.Vector3) => {
      const v = q.clone().sub(origin);
      return [120 + v.dot(outward) * 63, 120 + v.dot(axis) * 63] as const;
    };
    ctx.clearRect(0,0,240,240);
    ctx.lineWidth = 1.55;
    ctx.lineJoin = 'round';
    ctx.strokeStyle = '#171d25';
    ctx.beginPath();
    for (const point of profile) ctx.lineTo(...toChart(point));
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(123,120);
    ctx.lineTo(142,111);
    ctx.lineTo(139,120);
    ctx.lineTo(142,129);
    ctx.closePath();
    ctx.lineWidth = 3;
    ctx.strokeStyle = '#875402';
    ctx.stroke();
    ctx.strokeStyle = '#ffdf19';
    ctx.lineWidth = 1.6;
    ctx.stroke();
    // The pointer follows the ray hit. Only the red dot moves to a snapped ledge.
    const marker = edited ?? this.crossing(origin, normal);
    if (marker) {
      ctx.beginPath();
      ctx.arc(...toChart(marker), 4.1, 0, 2 * Math.PI);
      ctx.fillStyle = '#ff262d';
      ctx.fill();
      ctx.strokeStyle = '#fff';
      ctx.stroke();
    }
  }

  private crossing(origin: THREE.Vector3, normal: THREE.Vector3) {
    const loop = this.state.marginPoints!;
    const a = new THREE.Vector3().fromArray(loop, loop.length - 3);
    const b = new THREE.Vector3();
    const offset = normal.dot(origin);
    let best = 1.6, marker = null;
    for (let i = 0; i < loop.length; i += 3) {
      b.fromArray(loop,i);
      const u = a.dot(normal) - offset, v = b.dot(normal) - offset;
      if ((u < 0) !== (v < 0)) {
        const q = a.clone().lerp(b, u / (u-v));
        if (q.distanceTo(origin) < best) { best = q.distanceTo(origin); marker = q; }
      }
      a.copy(b);
    }
    return marker;
  }

  hide() {
    this.profileSide = 1;
    if (this.active !== -1) this.highlight(-1);
    this.trace.visible = false;
    this.lens.hidden = true;
    this.canvas.style.cursor = '';
    return null;
  }

  dispose() {
    this.hide();
    this.lens.remove();
    this.content.remove(this.trace);
    this.trace.geometry.dispose();
    this.trace.material.dispose();
  }
}
