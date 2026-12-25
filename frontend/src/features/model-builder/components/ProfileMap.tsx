import { memo } from 'react'
import type { Report, XY } from '../types'

// Top-down comparison in print XY. These are the computed die and tool
// outlines, not a reconstruction from the width statistics.
export default memo(function ProfileMap({report, boundary}: {report:Report; boundary:Float32Array}) {
  const margin: XY[] = []
  for (let k=0;k<boundary.length;k+=3) margin.push([boundary[k],boundary[k+1]])
  const rings = [
    {label:'边缘线',color:'#355cff',path:margin},
    {label:'沟槽外沿',color:'#aa4c13',path:report.grooveWidths?.path},
    {label:'分割线',color:'#078374',path:report.contour?.path},
  ].filter(r => r.path?.length)
  if (rings.length<2) return null
  let x0=Infinity, x1=-Infinity, y0=Infinity, y1=-Infinity
  for (const {path} of rings) for (const [x,y] of path!) {
    x0=Math.min(x,x0);x1=Math.max(x,x1)
    y0=Math.min(y,y0);y1=Math.max(y,y1)
  }
  return <figure className="mb-profile" data-testid="adaptive-plan">
    <svg role="img" aria-label="打印方向的代型轮廓投影"
      viewBox={[x0-0.3,-y1-0.3,x1-x0+0.6,y1-y0+0.6].join(' ')}>
      {rings.map(({label,color,path}) => <polygon key={label} stroke={color} fill="none"
        vectorEffect="non-scaling-stroke" strokeWidth="1.5" points={path!.map(([x,y])=>x+','+(-y)).join(' ')} />)}
    </svg>
    <figcaption>{rings.map(r => <span key={r.label} style={{color:r.color}}>{r.label}</span>)}</figcaption>
  </figure>
})
