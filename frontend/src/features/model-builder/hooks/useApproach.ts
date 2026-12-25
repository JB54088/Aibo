import { useEffect, useState } from 'react'
import type { SeatingPath } from '../geometry/seatingPath'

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
