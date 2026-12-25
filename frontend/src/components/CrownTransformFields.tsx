import type { CrownTransform, TransformMode } from '../lib/transform'

const modes = [['translate', '移动'], ['rotate', '旋转'], ['scale', '缩放']] as const
const fields = [
  ['tx','平移 X (mm)',0.1,3], ['ty','平移 Y (mm)',0.1,3], ['tz','平移 Z (mm)',0.1,3],
  ['rx','旋转 X (°)',1,2], ['ry','旋转 Y (°)',1,2], ['rz','旋转 Z (°)',1,2],
  ['scale','等比缩放 (×)',0.01,3],
] as const

type Props = {
  mode: TransformMode
  onMode: (mode: TransformMode) => void
  value: CrownTransform
  onChange: (field: keyof CrownTransform, raw: string) => void
}

// Generated crowns and imported crowns share only the preview controls.
// Each editor keeps its own commit, undo and validation rules.
export default function CrownTransformFields({mode,onMode,value,onChange}: Props) {
  return <>
    <h3>牙冠位置（移动 / 旋转 / 缩放）</h3>
    <div className="mode-row" role="group" aria-label="变换模式">
      {modes.map(([key,label]) =>
        <button key={key} type="button" className={'btn mode' + (mode === key ? ' active' : '')}
          data-testid={'transform-mode-' + key} onClick={() => onMode(key)}>{label}</button>
      )}
    </div>
    {fields.map(([key,label,step,digits]) =>
      <label className="field" key={key}>
        <span>{label}</span>
        <input type="number" step={step} data-testid={'transform-' + key}
          min={key === 'scale' ? 0.5 : undefined} max={key === 'scale' ? 2 : undefined}
          value={Number(value[key].toFixed(digits))}
          onChange={event => onChange(key,event.target.value)} />
      </label>
    )}
  </>
}
