import type { useApproach } from '../hooks/useApproach'
import { pathText } from '../format'

export function SeatingInspection({approach, die}: {
  approach: ReturnType<typeof useApproach>; die: boolean
}) {
  const {path,distance,playing,seek,hide} = approach
  if (!path) return null
  const offset = path.marginDistance
  return <section className="mb-seating" data-testid="seating-detail">
    <h3>动态就位 · {die ? '代型' : '牙模'}</h3>
    <p>沿当前就位轴直线移动 {path.travel.toFixed(2)} mm</p>
    <b>{pathText(path)}</b>
    {path.scanPoint && <p>首触点 · 口扫 XYZ {path.scanPoint.map(x=>x.toFixed(3)).join(', ')} mm</p>}
    {path.crownPoint && <p>对应牙冠点 · 就位后 XYZ {path.crownPoint.map(x=>x.toFixed(3)).join(', ')} mm</p>}
    {offset != null && <p>沿就位轴投影，首触点在边缘线{offset === 0 ? '上' :
      (offset>0 ? '外侧 ' : '内侧 ') + (Math.abs(offset)<0.001 ? '不足 0.001' : Math.abs(offset).toFixed(3)) + ' mm'}。
      {offset>0 ? '请复核邻接区及边缘外侧的牙模结构。' : '请复核预备体和牙冠内表面。'}</p>}
    <div>
      <button type="button" className="mb-suggest" onClick={() => playing ? seek(distance!) : seek(path.travel,true)}>
        {playing ? '暂停' : '演示就位'}
      </button>
      {path.first != null && <button type="button" onClick={() => seek(path.first!)}>首次接触</button>}
      <button type="button" onClick={() => seek(0)}>终点</button>
    </div>
    <label className="mb-control">
      距终点
      <input type="range" min="0" max={path.travel} step="any" value={distance ?? 0}
        aria-label="牙冠距就位终点" onChange={event => seek(event.target.valueAsNumber)} />
      <output>{(distance ?? 0).toFixed(3)} mm</output>
    </label>
    {distance != null && <button type="button" onClick={hide}>隐藏演示牙冠</button>}
    <p>演示在首次接触处停止，滑块可继续查看。接触包含相切。红色体积仅在终点显示。</p>
  </section>
}
