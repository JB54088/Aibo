import type { ModelBuilder, open_mesh } from '../../../generated/wasm/aier_core.js'
import type { AiCase } from '../../lib/aiCase'
import type { Arch } from './types'

// undefined = an ordinary scan. An AI case with missing or ambiguous labels
// keeps its normal workflow and carries a visible warning instead of a mask.
export type ArchTeeth = AiCase['segments'] | string

function unprotected(reason: string) {
  return reason + '，本颌采用常规裁剪，未启用分牙保护。请对照口扫复核牙列和牙龈。'
}

export function archTeeth(arch: Arch, target: number, segments?: AiCase['segments']): ArchTeeth | undefined {
  if (!segments) return
  const start = arch === 'upper' ? 1 : 3
  const labels = new Map<number,File>()
  for (const {tooth,file} of segments) {
    if (!Number.isInteger(tooth) || tooth < 10 || tooth >= 50) return unprotected('分牙牙位无效')
    const quadrant = Math.floor(tooth / 10)
    if (quadrant !== start && quadrant !== start+1) continue
    if (tooth%10 < 1 || tooth%10 > 8 || !file?.size || !/\.ply$/i.test(file.name))
      return unprotected(tooth + ' 号牙分牙无效')
    if (labels.has(tooth)) return unprotected(tooth + ' 号牙分牙重复')
    labels.set(tooth,file)
  }
  if (!/^[1-4][1-8]$/.test(String(target))) return unprotected('目标牙位无效')
  if (!labels.size) return unprotected('缺少本颌分牙')
  if ((target < 30 ? 'upper' : 'lower') === arch && !labels.has(target))
    return unprotected('缺少目标牙 ' + target + ' 的分牙')
  for (const q of [start,start+1]) {
    const last = labels.has(q*10+8) ? 8 : 6
    for (let i=1; i<=last; i++) {
      if (!labels.has(q*10+i)) return unprotected('分牙不连续，缺少 ' + (q*10+i) + ' 号牙')
    }
  }
  return [...labels].sort(([a],[b])=>a-b).map(([tooth,file])=>({tooth,file}))
}

export function sameTeeth(a?: ArchTeeth, b?: ArchTeeth) {
  return a===b || (Array.isArray(a) && Array.isArray(b) && a.length===b.length &&
    a.every(({tooth,file},i)=>tooth===b[i].tooth && file===b[i].file))
}

// Worker only. Keep original scanner coordinates. Bind once, after *every*
// tooth has been read. The Rust registration check clears rejected bindings.
export async function bindTeeth(builder: Pick<ModelBuilder,'bind_teeth'>,
  teeth: ArchTeeth | undefined, open: typeof open_mesh): Promise<string | undefined> {
  if (!Array.isArray(teeth)) return teeth
  const chunks: Float32Array[] = [], ends = new Uint32Array(teeth.length)
  let count = 0
  for (const [i,{tooth,file}] of teeth.entries()) {
    try {
      const mesh = open(new Uint8Array(await file.arrayBuffer()),'ply')
      try {
        const points = mesh.positions()
        if (mesh.component_count !== 1) return unprotected(tooth+' 号牙分牙包含多个独立区域')
        if (!mesh.triangle_count || points.length !== 3*mesh.vertex_count || points.length < 9 ||
            !points.every(Number.isFinite)) return unprotected(tooth+' 号牙分牙无有效牙面')
        chunks.push(points)
        count += mesh.vertex_count
        ends[i] = count
      } finally { mesh.free() }
    } catch {
      return unprotected(tooth+' 号牙分牙读取失败')
    }
  }
  try {
    const points = new Float32Array(count*3)
    for (const [i,chunk] of chunks.entries()) points.set(chunk, i ? 3*ends[i-1] : 0)
    builder.bind_teeth(points,ends)
  } catch (error) {
    return unprotected('分牙配准失败。'+String(error).replace(/^Error:\s*/, ''))
  }
}
