import { lazy, Suspense, useState } from 'react'
import type { Plan } from '../../../lib/prescription'
import { scanRole } from '../../../lib/scanSelection'
import { assignScan, suggestScans, type Assignment } from '../scanAssignment'
import type { ScanResult } from '../scanPreflight'
import { names } from '../casePlan'
import { loadModelBuilder } from './loadModelBuilder'

const ScanPrint = lazy(() => loadModelBuilder().then(m => ({ default:m.ScanPrint })))

// Keep the identifying suffix visible even for long scanner project names.
function optionLabel(file: File, paired: boolean) {
  const path = file.webkitRelativePath || file.name
  return paired && path.length>22 && scanRole(file) ? '…'+file.name.slice(-18) : path
}

export default function ScanPrintEntry({ files, images, checks, tooth, plan, pending }: {
  files: File[]; images?: File[]; checks?: ScanResult; tooth: number; plan: Plan; pending: boolean
}) {
  const [picked, setPicked] = useState<{files:File[]; map:Assignment}>()
  const [open, setOpen] = useState<{files:File[]; map:Assignment}>()
  const map = picked?.files === files ? picked.map : suggestScans(files,checks,tooth)
  const any = map.upper >= 0 || map.lower >= 0
  const validWall = plan.model === '实心' || (+plan.wall >= 1 && +plan.wall <= 4)
  const onlyBites = files.every(f => scanRole(f)?.role === 'bite')
  return <section className="scan-print" aria-label="口扫生成牙模">
    <div><strong>Dental Model Builder</strong>
      {map.upper >= 0 && map.lower >= 0 && picked?.files !== files &&
        <small>已自动匹配上下颌，请核对文件。</small>}
      <small>按所选文件的完整范围生成一体牙模，无需选择牙号。裁切半颌、局部或分割代型请继续联合设计。</small>
    </div>
    {(['upper','lower'] as const).map(arch => <label key={arch}>{names[arch]}
      <select aria-label={names[arch]+'口扫文件'} value={map[arch]}
        title={files[map[arch]]?.webkitRelativePath || files[map[arch]]?.name}
        onChange={e => setPicked({files,map:assignScan(map,arch,+e.target.value)})}>
        <option value={-1}>未指定</option>
        {files.map((file,i) => <option key={i} value={i} disabled={scanRole(file)?.role === 'bite'}
          title={file.webkitRelativePath || file.name}>
          {optionLabel(file,files.length===2 && map.upper>=0 && map.lower>=0)}
        </option>)}
      </select>
    </label>)}
    <button type="button" className="primary-action" data-testid="scan-print"
      disabled={!any || !validWall || pending} onClick={() => setOpen({files,map})}>生成一体牙模</button>
    {(!any || !validWall) && <small role="status">{onlyBites ? '只有咬合记录，请重新选择上颌或下颌口扫。'
      : !any ? '请将口扫文件指定为上颌或下颌。' : '请将牙模壁厚设为 1–4 mm。'}</small>}
    {open?.files === files && <Suspense fallback={<small role="status">正在加载牙模工具…</small>}>
      <ScanPrint files={files} images={images} map={open.map} plan={plan} close={() => setOpen(undefined)} />
    </Suspense>}
  </section>
}
