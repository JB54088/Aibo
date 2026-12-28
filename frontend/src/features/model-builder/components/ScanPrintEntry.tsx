import { lazy, Suspense, useState } from 'react'
import type { Plan } from '../../../lib/prescription'
import { scanRole } from '../../../lib/scanSelection'
import { assignScan, suggestScans, type Assignment } from '../scanAssignment'
import type { ScanResult } from '../scanPreflight'
import { names } from '../casePlan'

const ScanPrint = lazy(() => import('./ModelBuilder').then(m => ({ default:m.ScanPrint })))

export default function ScanPrintEntry({ files, checks, tooth, plan, pending }: {
  files: File[]; checks?: ScanResult; tooth: number; plan: Plan; pending: boolean
}) {
  const [picked, setPicked] = useState<{files:File[]; map:Assignment}>()
  const [open, setOpen] = useState<{files:File[]; map:Assignment}>()
  const map = picked?.files === files ? picked.map : suggestScans(files,checks,tooth)
  const any = map.upper >= 0 || map.lower >= 0
  const validWall = plan.model === '实心' || (+plan.wall >= 1 && +plan.wall <= 4)
  const onlyBites = files.every(f => scanRole(f)?.role === 'bite')
  return <section className="scan-print" aria-label="口扫生成牙模">
    <div><strong>Dental Model Builder</strong>
      <small>按所选文件的完整范围生成一体牙模，无需选择牙号。裁切半颌、局部或分割代型请继续联合设计。</small>
    </div>
    {(['upper','lower'] as const).map(arch => <label key={arch}>{names[arch]}
      <select aria-label={names[arch]+'口扫文件'} value={map[arch]} title={files[map[arch]]?.name}
        onChange={e => setPicked({files,map:assignScan(map,arch,+e.target.value)})}>
        <option value={-1}>未指定</option>
        {files.map((file,i) => <option key={i} value={i} disabled={scanRole(file)?.role === 'bite'}>
          {file.webkitRelativePath || file.name}
        </option>)}
      </select>
    </label>)}
    <button type="button" className="primary-action" data-testid="scan-print"
      disabled={!any || !validWall || pending} onClick={() => setOpen({files,map})}>生成一体牙模</button>
    {(!any || !validWall) && <small role="status">{onlyBites ? '只有咬合记录，请重新选择上颌或下颌口扫。'
      : !any ? '请将口扫文件指定为上颌或下颌。' : '请将牙模壁厚设为 1–4 mm。'}</small>}
    {open?.files === files && <Suspense fallback={<small role="status">正在加载牙模工具…</small>}>
      <ScanPrint files={files} map={open.map} plan={plan} close={() => setOpen(undefined)} />
    </Suspense>}
  </section>
}
