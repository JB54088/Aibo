import { useMemo } from 'react';
import { Vector3 } from 'three';
import type { HeatmapPack } from '../workers/worker';

export interface SectionPlane { origin:number[]; normal:number[]; along?:number[] }

// Keep invalid samples out of both interpolation and display. The native solver
// uses NaN for unmeasured occlusion vertices and 99 for rays missing the other jaw.
export function displayMap(map:HeatmapPack) {
  const values = map.values;
  const colors = map.colors;
  if (map.mode === 'occlusion') {
    // Occlusion colours are derived separately so changing the display
    // mode does not dispatch another measurement to the worker.
    for (let i=0; i<values.length; i++) if (values[i]>=99) values[i]=NaN;
    return {values,colors,limit:map.threshold};
  }
  const limit = Math.max(1,map.threshold*2);
  for (let i=0; i<values.length; i++) {
    const v = values[i];
    let r = 1, g = 0.95, b = 0.8;
    if (!Number.isFinite(v) || v <= 0) {
      values[i] = NaN;
    } else if (v <= limit) {
      r = Math.min(1, (1-v/limit)*2); g = Math.min(1, v/limit*2); b = 0.015;
    }
    colors[3*i] = r; colors[3*i+1] = g; colors[3*i+2] = b;
  }
  return {values, colors, limit};
}

export function Profile({plane, prep, crown}: {plane:SectionPlane; prep: Float32Array|null; crown:Float32Array}) {
  const drawing = useMemo(() => {
    const n = new Vector3().fromArray(plane.normal).normalize();
    const x = plane.along ? new Vector3().fromArray(plane.along).normalize()
      : new Vector3(0,0,1).cross(n).normalize();
    if (x.lengthSq() < 0.01) x.set(1,0,0);
    const y = new Vector3().crossVectors(n,x).normalize();
    let left=Infinity,top=Infinity,right=-Infinity,bottom=-Infinity;
    const v=new Vector3();
    const path=(segments:Float32Array|null) => {
      if (!segments) return '';
      let result='';
      for(let i=0;i<segments.length;i+=3){
        v.fromArray(segments,i);
        const a=v.dot(x), b=-v.dot(y);
        left=Math.min(left,a); top=Math.min(top,b); right=Math.max(right,a); bottom=Math.max(bottom,b);
        result+=(i%6 ? 'L' : 'M')+a.toFixed(4)+' '+b.toFixed(4);
      }
      return result;
    };
    const source=path(prep), design=path(crown);
    return {source,design,box:[left-0.5,top-0.5,right-left+1,bottom-top+1].join(' ')};
  }, [plane,prep,crown]);
  return <div className="profile">
    {drawing.source || drawing.design ? <svg viewBox={drawing.box} role="img" aria-label="剖面交线">
      <path d={drawing.source} stroke="#315ed8" strokeWidth="1.5" vectorEffect="non-scaling-stroke" fill="none" />
      <path d={drawing.design} stroke="#13a176" strokeWidth="1.6" vectorEffect="non-scaling-stroke" fill="none" />
    </svg> : <p className="hint">剖面未穿过目标模型，请重新画线</p>}
    <div>{prep && <span>原始模型</span>}<span>牙冠设计</span></div>
  </div>;
}
