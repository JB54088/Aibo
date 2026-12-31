import {
  BufferAttribute, BufferGeometry, Group, LineBasicMaterial, LineSegments, Vector2, Vector3,
  type OrthographicCamera,
} from 'three';
import type { SectionMark, SectionPlane } from '../features/inspection/sectionMeasure';

const colors = { crown:0x13a176, inner:0x13a176, prep:0x315ed8, minimum:0x4b5159, uncertain:0xed7c18, opposing:0x758599 };
type Layer = keyof typeof colors;

/** Keep each true plane/mesh intersection in scan coordinates. The section
 * window displays the entire trace. In 3D let nearer surfaces occlude it. */
export class SectionContours extends Group {
  private readonly traces = new Map<Layer, LineSegments<BufferGeometry, LineBasicMaterial>>();

  count(key:Layer) {
    return (this.traces.get(key)?.geometry.getAttribute('position').count ?? 0) / 2;
  }

  setLayer(key:Layer, points:Float32Array|null, visible:boolean) {
    const previous = this.traces.get(key);
    if (previous) {
      if (previous.geometry.getAttribute('position').array === points) {
        previous.visible = visible;
        return;
      }
      this.remove(previous);
      previous.geometry.dispose();
      previous.material.dispose();
      this.traces.delete(key);
    }
    if (!points?.length || points.length%6) return;
    const geo = new BufferGeometry().setAttribute('position',new BufferAttribute(points,3));
    const material = new LineBasicMaterial({
      color:colors[key], depthTest:true, depthWrite:false, transparent:true, opacity:0.82,
    });
    const trace = new LineSegments(geo, material);
    trace.name = 'section-'+key;
    trace.renderOrder = 40;
    trace.visible = visible;
    trace.raycast = () => {};
    this.add(trace);
    this.traces.set(key, trace);
  }
}

/** In a parallel view the trace through the handle is perpendicular to the
 * projected plane normal, even after orbiting away from the drawing view.
 * Its length in pixels per mm also converts dragging back to model space. */
export function projectSection(plane:SectionPlane, camera:OrthographicCamera, offset:Vector3,
  width:number, height:number) {
  const project = (p:number[]) => {
    const v = new Vector3().fromArray(p).add(offset).project(camera);
    return new Vector2((v.x+1)*width/2, (1-v.y)*height/2);
  };
  const center = project(plane.origin);
  const normal = new Vector3().fromArray(plane.normal).normalize();
  const tip = normal.add(new Vector3().fromArray(plane.origin));
  const delta = project(tip.toArray()).sub(center);
  // When looking directly at the plane no unique screen line exists. Avoid
  // amplifying a tiny movement into a jump through the entire model.
  const pixelsPerMm = height*camera.zoom/(camera.top-camera.bottom);
  const visible = width>0 && height>0 && delta.length() > 0.05*pixelsPerMm;
  const along = new Vector2(-delta.y,delta.x).normalize();
  const extent = Math.hypot(width,height) + center.length();
  return { project, width, height, center, delta, visible,
    a:center.clone().addScaledVector(along,-extent), b:center.clone().addScaledVector(along,extent) };
}

export function moveSection(plane:SectionPlane, delta:Vector2, dx:number, dy:number):SectionPlane {
  const mm = (dx*delta.x + dy*delta.y) / delta.lengthSq();
  if (!Number.isFinite(mm) || Math.abs(mm)<1e-6) return plane;
  const axis = new Vector3().fromArray(plane.normal).normalize();
  const origin = new Vector3().fromArray(plane.origin).addScaledVector(axis,mm).toArray();
  return {...plane, origin};
}

function line(element:Element, a:Vector2, b:Vector2) {
  element.setAttribute('x1',String(a.x));
  element.setAttribute('y1',String(a.y));
  element.setAttribute('x2',String(b.x));
  element.setAttribute('y2',String(b.y));
}

/** Project the measured 3D points, never recompute the distance in pixels.
 * Called only by the viewport's existing invalidated frame. */
export function paintSection(svg:SVGSVGElement, view:ReturnType<typeof projectSection>, marks:SectionMark[]) {
  const {center,width,height,project} = view;
  const guide = svg.querySelector('[data-guide-line]')!;
  const handle = svg.querySelector('[data-guide-handle]')!;
  svg.setAttribute('visibility',view.visible || marks.length ? 'visible' : 'hidden');
  for (const node of [guide,handle]) node.setAttribute('visibility',view.visible?'visible':'hidden');
  if (view.visible) {
    line(guide,view.a,view.b);
    handle.setAttribute('transform',`translate(${center.x} ${center.y})`);
  }
  const labels: Vector2[] = [];
  svg.querySelectorAll('[data-section-mark]').forEach((group,i) => {
    const mark = marks[i];
    group.setAttribute('visibility','hidden');
    if (!mark || !Number.isFinite(mark.mm)) return;
    const a = project(mark.a), b = project(mark.b);
    const mid = a.clone().lerp(b,0.5);
    if (!(mid.x>=0 && mid.x<=width && mid.y>=0 && mid.y<=height)) return;
    const label = new Vector2(Math.max(34,Math.min(width-34,mid.x)),mid.y-22);
    // Prefer nearby free slots. Leader lines keep close measurements legible.
    for (let j=0;j<=2*labels.length+1;j++) {
      const y = mid.y + (j%2?1:-1)*(22+26*Math.floor(j/2));
      if (y<13 || y>height-13) continue;
      if (!labels.some(p=>Math.abs(label.x-p.x)<68 && Math.abs(y-p.y)<26)) {
        label.y = y;
        break;
      }
    }
    labels.push(label);
    line(group.querySelector('[data-span]')!,a,b);
    line(group.querySelector('[data-leader]')!,mid,label);
    group.querySelector('[data-label]')!.setAttribute('transform',`translate(${label.x} ${label.y})`);
    group.setAttribute('visibility','visible');
  });
}
