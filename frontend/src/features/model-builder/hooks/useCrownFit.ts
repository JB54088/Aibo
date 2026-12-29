import { useEffect, useMemo, useRef, useState } from 'react'
import type { FitState, FitTarget, Surface } from '../geometry/crownFit'
import type { FitReply, FitRequest } from '../workers/fitWorker'
import type { Builder } from './useBuilder'

function surface({positions, indices, floorSources}: Surface): Surface {
  return {positions, indices, floorSources}
}

type Session = { worker: Worker; target?: FitTarget; revision: number }

// Only one job may be in flight. Cancel obsolete CPU work immediately,
// and release even a healthy worker after a minute without any checks.
export function useCrownFit(crown: Surface | null, output: Builder['valid'], enabled: boolean, axis: number[] | null) {
  const target = useMemo<FitTarget | undefined>(() => output && ({
    jaw:surface(output.geometry), die:output.die && surface(output.die), toScan:output.report.toScan,
    margin:output.requested.finish.target?.margin,
  }),[output])
  const input = useMemo(() => crown && target ? { crown:surface(crown), axis, target } : undefined,
    [crown?.positions,crown?.indices,crown?.floorSources,target,axis])
  const [last, setLast] = useState<{ input: typeof input; result: FitState }>()
  const session = useRef<Session | undefined>(undefined)
  const sequence = useRef(0)
  const result = last && last.input === input ? last.result : undefined

  useEffect(() => () => {
    session.current?.worker.terminate()
    session.current = undefined
  },[])
  useEffect(() => {
    const release = () => {
      session.current?.worker.terminate()
      session.current = undefined
    }
    if (!input) setLast(undefined)
    if (!input || !enabled || result) {
      if (!session.current) return
      const idle = window.setTimeout(release,60000)
      return () => clearTimeout(idle)
    }

    const id = ++sequence.current
    let busy = false
    const timer = window.setTimeout(() => {
      busy = true
      const complete = (result: FitState) => {
        if (!busy) return
        busy = false
        if (result.error) release()
        setLast({ input,result })
      }
      try {
        const slot = session.current ??= {
          worker:new Worker(new URL('../workers/fitWorker.ts', import.meta.url), { type:'module' }),
          revision:0,
        } as Session
        const sendTarget = slot.target !== input.target
        if (sendTarget) slot.revision = id
        slot.worker.onmessage = ({ data }: MessageEvent<FitReply>) => {
          if (data.id !== id || !busy) return
          if (!data.error) slot.target = input.target
          complete(data)
        }
        slot.worker.onerror = slot.worker.onmessageerror = () => complete({ error:'装配计算中断，无法判断重叠' })
        slot.worker.postMessage({
          id, revision:slot.revision, target:sendTarget ? input.target : undefined,
          crown:input.crown, axis:input.axis,
        } satisfies FitRequest)
      } catch {
        complete({ error:'无法启动装配几何核查' })
      }
    },200)
    return () => {
      clearTimeout(timer)
      if (busy) { busy = false; release() }
    }
  },[input,enabled,result])
  return input ? result ?? {} as FitState : undefined
}
