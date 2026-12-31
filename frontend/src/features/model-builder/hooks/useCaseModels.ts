import { useMemo } from 'react'
import type { PrintLayer } from '../../../viewer/PrintAssembly'
import type { Plan } from '../../../lib/prescription'
import type { AiCase } from '../../../lib/aiCase'
import { archTeeth } from '../teeth'
import { scanTexture } from '../../../lib/scanSelection'
import type { Arch } from '../types'
import type { PreparationDelta } from '../preparationSync'
import { fitSummary, fitWarnings, type Surface } from '../geometry/crownFit'
import { useCrownFit } from './useCrownFit'
import { dieKey, matchArches, names, printKey, printOptions } from '../casePlan'
import type { Job } from '../archJob'
import { useBuilder } from './useBuilder'

export function useCaseModels(files: File[], sources: { bounds: number[] }[], tooth: number,
  plan: Plan, sample: boolean, target: number[] | undefined, margin: Float32Array | null,
  prep: PreparationDelta | string | undefined, crown: Surface | null, inspectFit: boolean, axis: number[] | null,
  prebuilding = false, archOnly = false, images?: File[], segments?: AiCase['segments']) {
  const arch: Arch = tooth < 30 ? 'upper' : 'lower'
  const { range, base, die, model, wall, groove, width, gingival, top } = plan
  const [x,y,z] = target ?? []
  const [ax,ay,az] = axis ?? []
  const { inputs, jobs, issue } = useMemo(() => {
    const jobs: Partial<Record<Arch, Job>> = {}
    const bounds = sources.map(s => s.bounds)
    const inputs = matchArches(bounds, arch)
    if ((!target && !archOnly) || !files.length || files.length !== sources.length) return { inputs: [], jobs }
    if (!target && range !== '全颌') return { inputs:[], jobs, issue:'请先定位目标牙，或选择全颌。' }
    if (!inputs.length) return { inputs, jobs, issue: '无法区分上下颌，请使用一份同颌扫描或两份已配准的上下颌扫描。' }
    const source = inputs.find(a => a.arch === arch)!.index
    if (typeof prep === 'string' || (prep && prep.source !== source)) {
      return { inputs:[], jobs, issue:typeof prep === 'string' ? prep : '修整网格不属于预备颌，请复核目标牙位与上下颌配准。' }
    }
    const b = bounds[source]
    const mid = [0,1,2].map(i => (b[i]+b[3+i])/2)
    for (const { arch: side, index } of inputs) {
      const initial = printOptions({ range, base, die, model, wall, groove, width, gingival, top },
        side === arch, target ? [x,y,z] : undefined, mid, margin)
      if (initial.finish.extra && initial.finish.groove && initial.finish.target?.margin && az != null)
        initial.finish.removalAxis = [ax,ay,az]
      jobs[side] = { file: files[index], texture: scanTexture(files[index], images ?? []),
        teeth: sample ? undefined : archTeeth(side,tooth,segments),
        sample, tooth, preparation:side === arch ? prep : undefined, initial }
    }
    return { inputs, jobs }
  }, [files, images, segments, sources, arch, tooth, sample, range, base, die, model, wall, x, y, z,
    margin, groove, width, gingival, top, prep, archOnly, ax,ay,az])
  const upper = useBuilder('upper', files, jobs.upper)
  const lower = useBuilder('lower', files, jobs.lower)
  const byArch = { upper, lower }
  const fit = useCrownFit(crown,byArch[arch].valid,inspectFit,axis)
  // Never publish speculative geometry. A failed crown drops the jobs, and a
  // changed final margin goes through reconcileJob before any STL is exposed.
  const parts = prebuilding ? [] : inputs.map(i => ({ ...i, job: byArch[i.arch] }))
  const layers = useMemo(() => {
    const list: PrintLayer[] = []
    for (const { arch: side, job: { valid } } of parts) {
      if (!valid) continue
      const { geometry, die, report: { toScan } } = valid
      list.push({ key: printKey(side), geometry, toScan })
      if (die) list.push({ key: dieKey(side), geometry: die, toScan })
    }
    return list
  }, [inputs, upper.valid, lower.valid, prebuilding])
  const ticket = parts.map(({arch: side,job}) => ({
    牙颌: names[side], 状态: job.error || job.valid?.report.baseNotice || (job.valid?.report.dieError
      ? '仅生成一体牙模。' + job.valid.report.dieError : job.valid ? '牙模已生成' : '计算中'),
    几何核查: job.valid?.report, 构建参数: job.valid?.settings,
    原请求参数: job.valid?.report.dieError || job.valid?.report.baseNotice ? job.valid.requested : undefined,
    当前牙冠装配: side === arch ? fitSummary(fit) : undefined,
  }))
  const warnings = fitWarnings(fit)
  for (const {arch: side,job} of parts) {
    if (job.source?.info.teethWarning) warnings.push(names[side]+job.source.info.teethWarning)
    if (job.valid?.report.trimmedHighPoints)
      warnings.push(names[side]+'裁剪了 '+job.valid.report.trimmedHighPoints+' 个未标注高位点，请对照口扫复核远中轮廓')
    if (job.error) warnings.push(names[side] + '牙模未通过检查')
    else if (job.valid?.report.baseNotice) warnings.push(names[side] + '仅有备用实心牙模，请复核结构与范围')
    else if (job.valid?.report.dieError) warnings.push(names[side] + '仅生成一体牙模，' + plan.die + '未生成')
  }
  if (crown && !fit && parts.length) warnings.push('预备颌牙模尚未完成装配核查')
  return { parts, layers, ticket, issue:prebuilding ? undefined : issue, arch, plan, sample, fit, warnings, archOnly }
}
export type CaseModels = ReturnType<typeof useCaseModels>
