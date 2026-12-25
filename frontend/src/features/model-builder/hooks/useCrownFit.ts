import { useEffect, useMemo, useState } from 'react'
import type { FitInput, FitState, Surface } from '../geometry/crownFit'
import type { Builder } from './useBuilder'

function surface({positions, indices, floorSources}: Surface): Surface {
  return {positions, indices, floorSources}
}

// Keep heavy CSG outside both editors and outside the print export queue.
// A new geometry immediately invalidates the old readout. An interrupted
// check is discarded, including a late message from the previous case.
export function useCrownFit(crown: Surface | null, output: Builder['valid'], enabled: boolean, axis: number[] | null) {
  const input = useMemo<FitInput | undefined>(() => {
    if (!crown || !output) return
    return { crown:surface(crown), axis, jaw:surface(output.geometry),
      die:output.die && surface(output.die), toScan:output.report.toScan }
  },[crown?.positions,crown?.indices,output,axis])
  const [last, setLast] = useState<{ input: FitInput; result: FitState }>()
  const result = last?.input === input ? last?.result : undefined
  useEffect(() => {
    if (!input) { setLast(undefined); return }
    if (!enabled || result) return
    let worker: Worker | undefined, live = true
    const complete = (result: FitState) => {
      if (live) setLast({input,result})
      worker?.terminate()
    }
    const timer = window.setTimeout(() => {
      try {
        worker = new Worker(new URL('../workers/fitWorker.ts', import.meta.url), { type:'module' })
        worker.onmessage = ({ data }: MessageEvent<FitState>) => complete(data)
        worker.onerror = () => complete({ error:'装配计算中断，无法判断重叠' })
        worker.postMessage(input)
      } catch {
        complete({ error:'无法启动装配几何核查' })
      }
    },200)
    return () => { live=false; clearTimeout(timer); worker?.terminate() }
  },[input,enabled,result])
  return input ? result ?? {} as FitState : undefined
}
