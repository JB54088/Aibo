import { useEffect, useState } from 'react'
import type { SeatingPath } from './seatingPath'

export function pathText(path: SeatingPath) {
  if (path.first == null) return '行程内未检出接触'
  if (path.first === 0) return '到达终点时首次接触'
  const distance = path.first < 0.001 ? '不足 0.001' : path.first.toFixed(3)
  return '距终点 ' + distance + ' mm 首次接触'
}

// A new result, switching arches, or switching between die and arch
// invalidates both the playback clock and a manually selected pose.
export function useApproach(path?: SeatingPath) {
  type Pose = { path: SeatingPath; distance: number; playing: boolean }
  const [pose,setPose] = useState<Pose>()
  const current = path && path === pose?.path ? pose : undefined
  const playing = !!current?.playing
  useEffect(() => { setPose(undefined) },[path])
  useEffect(() => {
    if (!playing || !path) return
    const start = performance.now()
    const stop = path.first ?? 0
    let frame = requestAnimationFrame(tick)
    function tick(now: number) {
      if (!path) return
      const t = Math.max(0, Math.min(1,(now-start)/2200))
      setPose({path,distance:stop+(path.travel-stop)*(1-t)**2,playing:t<1})
      if (t<1) frame = requestAnimationFrame(tick)
    }
    return () => cancelAnimationFrame(frame)
  },[playing,path])
  const seek = (distance: number, play = false) => {
    if (path) setPose({path,distance,playing:play})
  }
  return {path, distance:current?.distance, playing, seek, hide:() => setPose(undefined)}
}

export function SeatingInspection({approach, die}: {
  approach: ReturnType<typeof useApproach>; die: boolean
}) {
  const {path,distance,playing,seek,hide} = approach
  if (!path) return null
  return <section className="mb-seating" data-testid="seating-detail">
    <h3>动态就位 · {die ? '代型' : '牙模'}</h3>
    <p>沿当前就位轴直线移动 {path.travel.toFixed(2)} mm</p>
    <b>{pathText(path)}</b>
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
