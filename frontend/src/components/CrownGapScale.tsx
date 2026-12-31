import type { GapScale } from '../lib/occlusion';

export function CrownGapScale({scale, change, available, estimated, updating}: {
  scale: GapScale; change: (next: GapScale) => void;
  available: boolean; estimated: boolean; updating: boolean;
}) {
  const zero = 100 * -scale.low / (scale.high - scale.low) + '%';
  const endpoint = (key: 'low' | 'high', label: string, min: number, max: number) => {
    const step = (delta: number) => change({...scale, [key]: Math.round(scale[key]*100 + delta)/100});
    return <div className="gap-end">
      <button type="button" aria-label={'增加色标'+label} disabled={scale[key] >= max} onClick={()=>step(1)}/>
      <button type="button" aria-label={'减少色标'+label} disabled={scale[key] <= min} onClick={()=>step(-1)}/>
      <output aria-label={'色标'+label}>{scale[key].toFixed(2)}</output>
    </div>;
  };
  return <div className="crown-scale" role="group" aria-label="咬合距离色标" aria-busy={updating}>
    <div className="scale-controls">
      <span style={{left:'clamp(0px, calc('+zero+' - 37px), calc(100% - 184px))'}}
        title="蓝色为负间隙，零点右侧为正间隙">0.00 毫米</span>
      <label title={!available ? '暂无邻牙测距' : estimated ? '邻牙为局部分割估计，需复核' : '同时显示近中、远中与对颌的最小间距'}>
        <input type="checkbox" disabled={!available} checked={available && scale.proximal}
          onChange={e=>change({...scale,proximal:e.target.checked})}/>
        邻间距{estimated && available && scale.proximal && ' ≈'}
      </label>
    </div>
    <div className="scale-ramp" aria-hidden="true">
      <b style={{left:zero}}/>
      <i style={{width:zero}}/><i/>
    </div>
    <div className="scale-ends">
      {endpoint('low','下限',-2,-0.01)}
      {endpoint('high','上限',0.01,2)}
    </div>
  </div>;
}
