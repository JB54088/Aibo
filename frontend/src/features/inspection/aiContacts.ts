import type { CrownEditor, ImportedContactMap, ImportedMesh } from '../../../generated/wasm/aier_core.js'
import type { FlankEvidence } from './crownReview.ts'

type Side = 'mesial' | 'distal'
type Fragment = { side: Side; tooth: number; mesh?: ImportedMesh; error?: string }
type FileEntry = { tooth: number; file: File }
type OpenMesh = (bytes: Uint8Array, format: string) => ImportedMesh
type Channel = Fragment & { map?: ImportedContactMap }
type Coverage = { valid: number; total: number; limit: number; overRange: boolean }
type Result = {
  flanks: FlankEvidence[]
  samples: Array<Float32Array | undefined>
  opposing?: Coverage & { crossings: number }
}
type Snapshot = {
  revision: number; positions: Float32Array; indices: Uint32Array
  editor: CrownEditor; offset: number; result: Result
}

function matches(a: Float32Array | Uint32Array, b: Float32Array | Uint32Array) {
  if (a.length !== b.length) return false
  for (let i=0; i<a.length; i++) if (a[i]!==b[i]) return false
  return true
}

// FDI runs away from the midline in each quadrant. Missing neighbours are
// never replaced with a more distant tooth, or the opposing quadrant.
export function neighborFdi(tooth: number): [number, number | undefined] {
  if (!/^[1-4][1-8]$/.test(String(tooth))) throw Error('分牙检测需要有效恒牙牙位')
  const mesial = tooth % 10 === 1 ? tooth + (Math.floor(tooth / 10) % 2 ? 10 : -10) : tooth - 1
  return [mesial, tooth % 10 === 8 ? undefined : tooth + 1]
}

export async function loadAiContacts(tooth: number, segments: FileEntry[], openMesh: OpenMesh) {
  const fragments: Fragment[] = []
  const fdies = neighborFdi(tooth)
  for (const [i, side] of (['mesial', 'distal'] as const).entries()) {
    const fdi = fdies[i]
    if (!fdi) continue
    const fragment: Fragment = { side, tooth: fdi }
    fragments.push(fragment)
    const files = segments.filter(f => f.tooth === fdi)
    if (files.length !== 1) {
      fragment.error = files.length ? '同牙位有多份分牙，无法确定来源' : '缺少对应的分牙文件'
      continue
    }
    try {
      fragment.mesh = openMesh(new Uint8Array(await files[0].file.arrayBuffer()), 'ply')
    } catch {
      fragment.error = '分牙网格读取失败'
    }
  }
  return new AiContacts(tooth, fragments)
}

// Deterministically check correspondence to the *loaded* jaw. A plausible
// filename and overlapping bounding boxes cannot establish registration.
function registered(segment: ImportedMesh, jaw: ImportedMesh) {
  const p = segment.positions()
  const n = Math.min(256, p.length / 3)
  if (n < 12 || segment.triangle_count < 12) return false
  const test = new Float64Array(3*n)
  for (let i=0; i<n; i++) {
    const k = 3*Math.floor(i * (p.length/3-1)/(n-1))
    test.set(p.subarray(k,k+3),3*i)
  }
  const d = jaw.surface_distances(test)
  // Require 95% of the samples within 0.10 mm, and reject isolated remote
  // components. This is evidence of the scan frame, not a contact tolerance.
  return d.length === n && d.every(x=>x>=0 && x<=0.5) && d.filter(x=>x<=0.10).length >= 0.95*n
}

function direction(fragment: Fragment, jaw: ImportedMesh, center: number[]) {
  if (!fragment.mesh) return
  if (!registered(fragment.mesh, jaw)) {
    fragment.error = '分牙与本颌口扫配准证据不足'
    return
  }
  const bounds = fragment.mesh.bounds()
  const [x,y] = center.map((v,i)=>v-(bounds[i]+bounds[3+i])/2)
  const length = Math.hypot(x,y)
  if (!(length>1 && length<20)) {
    fragment.error = '分牙位置不符合相邻牙关系'
    return
  }
  return [x/length,y/length] as const
}

function field(map: ImportedContactMap, editor: CrownEditor, total: number) {
  const data = map.measure(editor)
  if (data.length !== 4 && data.length !== total+4) throw Error('分牙测距点数与外冠不一致')
  const [minimum,area,crossings,limit] = data
  let valid = 0
  for (let i=4; i<data.length; i++) if (Number.isFinite(data[i])) valid++
  // Convert the local header to the existing [minimum,...samples] format.
  // The returned map is independent from the immutable scan and the next edit.
  const samples = Number.isFinite(minimum) && data.length===total+4 ? data.subarray(3) : undefined
  if (samples) samples[0] = minimum
  return {area, crossings, samples, valid, total, limit, overRange:minimum<=-limit}
}

// Worker-local cache. Each channel owns an independent immutable BVH. Never
// reuse across patients, or recycle measured values after an edit/undo.
export class AiContacts {
  readonly tooth: number
  private channels: Channel[]
  private jaw?: ImportedMesh
  private opposing?: ImportedMesh
  private opposition?: ImportedContactMap
  private last?: Snapshot
  constructor(tooth: number, channels: Channel[]) {
    this.tooth = tooth
    this.channels = channels
  }

  free() {
    for (const c of this.channels) {
      c.map?.free()
      c.mesh?.free()
    }
    this.channels = []
    this.opposition?.free()
    this.opposition = undefined
    this.jaw = this.opposing = undefined
    this.last = undefined
  }

  private bind(jaw: ImportedMesh, opposite: ImportedMesh, positions: Float32Array) {
    const center = [0,1].map(k=>{
      let lo=Infinity, hi=-Infinity
      for (let i=k; i<positions.length; i+=3) {
        lo=Math.min(lo,positions[i])
        hi=Math.max(hi,positions[i])
      }
      return (lo+hi)/2
    })
    const dirs = this.channels.map(c=>direction(c,jaw,center))
    const [a,b] = dirs
    const ambiguous = a && b && a[0]*b[0]+a[1]*b[1] >= 0
    this.channels.forEach((c,i)=>{
      const dir = dirs[i]
      if (ambiguous) c.error = '两侧分牙位于同侧，请核对牙位和标签'
      else if (dir && c.mesh) c.map = c.mesh.imported_contact_map(dir[0],dir[1],0)
    })
    // Both jaws are already registered in the workspace's occlusal Z frame.
    // Keep the entire opposing scan for the collision audit, including tissue
    // missing from labels. Static and dynamic Z projections remain independent.
    this.opposition = opposite.imported_contact_map(0,0,this.tooth<30?1:-1)
    this.jaw = jaw
    this.opposing = opposite
  }

  measure(editor: CrownEditor, positions: Float32Array, indices: Uint32Array, revision: number,
    jaw: ImportedMesh, opposite: ImportedMesh): Result | undefined {
    if (!this.jaw) this.bind(jaw,opposite,positions)
    if (this.jaw !== jaw || this.opposing !== opposite) return
    // Changing the prescription only changes the comparison. Reuse raw
    // fields for this exact worker snapshot. The UI receives separate arrays
    // so postMessage transfers can never detach the cached fields.
    const last=this.last, offset=editor.outer_offset
    if (last && last.editor===editor && last.offset===offset && last.revision===revision &&
        matches(last.positions,positions) && matches(last.indices,indices)) return last.result
    const total = positions.length/3-offset
    const result: Result = {flanks:[], samples:[]}
    for (const c of this.channels) {
      const data = c.map && field(c.map,editor,total)
      const valid = data?.valid ?? 0
      const hasGap = !!data?.samples
      const reason = c.error ?? (!hasGap ? '缺少有效邻面或超出局部量程' :
        data.overRange ? '超出局部量程，负间隙仅为下界' :
        '开放分牙表面，仅按局部法向估计，需复核')
      result.flanks.push({
        source:'segment', side:c.side, tooth:c.tooth, valid, total, limit:data?.limit, overRange:data?.overRange,
        crossings:data?.crossings, selectedCrossings:data?.crossings,
        faces:c.mesh?.triangle_count??0, vertices:c.mesh?.vertex_count??0, area:data?.area??0,
        confidence:!c.map?'unavailable':hasGap && valid && !data.overRange?'supported':'limited',
        reason:c.tooth+' 号牙 · 有效 '+valid+'/'+total+' 点 · '+reason,
      })
      result.samples[c.side==='mesial'?0:1] = data?.samples
    }
    if (this.opposition) {
      const {samples, crossings, valid, total:count, limit, overRange} = field(this.opposition,editor,total)
      result.samples[2] = samples
      result.opposing = {crossings, valid, total:count, limit, overRange}
    }
    this.last={editor,revision,positions,indices,offset,result}
    return result
  }
}
