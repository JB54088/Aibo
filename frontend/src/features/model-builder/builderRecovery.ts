import type { Arch, Options, Reply } from './types'

// Keep the prescription as the cache key even when only an intact arch can
// be delivered. The STL name, preview and ticket describe the actual part.
export type BuildAttempt = { requested: Options; recovery?: { settings: Options; reason: string; alternative?: string } }
type Build = Extract<Reply, { action: 'build' }>
export type BuiltArch = Pick<Build, 'geometry' | 'report' | 'die'> & { requested: Options; settings: Options }
type Outcome = { retry: BuildAttempt } | { error: string } | { output: BuiltArch }

function intactArch(request: Options): Options {
  const f = request.finish
  // Preserve the registered crop, bed and wall/drain settings. Disable both
  // die operations, including the socket. The margin stays on the request.
  return { ...request, finish: {
    ...f, mode: f.mode === 'die' ? 'solid' : f.mode, extra: false,
    target: f.target && { ...f.target, margin: undefined },
    margin: undefined, removalAxis: undefined, groove: undefined,
  } }
}

export function resolveBuild(attempt: BuildAttempt, reply: Build | Extract<Reply, { action: 'error' }>): Outcome {
  const { requested, recovery } = attempt
  const { mode, extra } = requested.finish
  const wantsDie = !!extra || mode === 'die'
  if (reply.action === 'error') {
    const reason = reply.error || '牙模几何检查未通过'
    if (reply.baseReady === false || /RuntimeError|WebAssembly\.Exception/.test(reason)) return { error:reason }
    // Honest alternatives to an impossible print structure. Try a solid at
    // the same crop first, then the original full arch if the cut itself
    // disconnects it. Never alter bed/trim or publish old socket geometry.
    const active = recovery?.settings ?? requested
    const cropped = active.finish.target && active.finish.target.range !== '全颌'
    const shell = active.finish.mode === 'hollow' || active.finish.mode === 'honeycomb'
    if (reply.baseReady && (shell || cropped) && !(active.finish.mode === 'die' && !recovery)) {
      const settings = intactArch(active)
      settings.finish.mode = 'solid'
      const alternative = shell
        ? '仅生成原范围实心牙模，未制作空腔或蜂窝。'
        : '所选裁剪范围未通过，仅生成完整口扫范围的实心牙模。'
      if (!shell) {
        settings.finish.target = undefined
        settings.finish.planes = undefined
      }
      const first = recovery && recovery.reason !== reason ? recovery.reason + '。' : ''
      return { retry: { requested, recovery: { settings, reason:first+reason, alternative } } }
    }
    if (recovery) return { error: recovery.reason === reason
      ? reason : '原方案未通过。' + recovery.reason + '。一体牙模也未通过检查。' + reason }
    // A removable insert and its socket are a pair. Never hand out a socket
    // after either failed. Ask the same worker to revalidate the uncut arch
    // once. A failed runtime must be restarted, not reused.
    if (!wantsDie) return { error: reason }
    return { retry: { requested, recovery: { settings: intactArch(requested), reason } } }
  }
  const { geometry, die, report } = reply
  if (recovery && (die || report.dieError || report.dieFaces || report.dieTravel != null))
    return { error: '一体牙模包含意外的代型数据，请重新计算。' }
  if (!recovery && wantsDie && !die && (mode === 'die' || !report.dieError))
    return { retry: { requested, recovery: { settings: intactArch(requested), reason: report.dieError || '未取得完整代型' } } }
  // For an optional copy, finish() has already checked the requested arch
  // before attempting the copy. Reuse those exact bytes without a second run.
  const reason = recovery?.reason ?? report.dieError
  if ((!wantsDie && (die || report.dieError)) || (die && reason))
    return { error: '代型结果与当前请求不符，请重新计算。' }
  if (!reason) return { output: { geometry, die, report, requested, settings: requested } }
  const label = mode === 'die' ? '可拆卸代型未生成，牙模未开定位孔。' : '额外代型未生成。'
  if (recovery?.alternative) {
    const baseNotice = recovery.alternative + (wantsDie ? label : '') + reason.replace(/^Error:\s*/, '')
    return { output: { geometry, requested, settings: recovery.settings, report: { ...report, baseNotice } } }
  }
  return { output: { geometry, requested, settings: recovery?.settings ?? intactArch(requested),
    report: { ...report, dieError: label + reason.replace(/^Error:\s*/, '') } } }
}

export function partFilename(arch: Arch, output: BuiltArch, die: boolean) {
  if (die && (!output.die || output.report.dieError || output.report.baseNotice)) return
  const mode = output.settings.finish.mode
  const part = die ? 'insert' : mode === 'die' ? 'socket' : mode
  const suffix = output.report.baseNotice ? (output.settings.finish.target ? '-alternative' : '-full-alternative')
    : output.report.dieError ? '-arch-only' : ''
  return 'Aibo-' + arch + '-' + part + suffix + '.stl'
}
