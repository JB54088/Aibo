// FDI 牙位图（上/下颌 16 + 16 颗恒牙），先选牙位再生成牙冠。
// 布局与牙科 CAD 的牙位选择一致：上颌 ∩ 形、下颌 ∪ 形，左列为患者右侧（1x/4x 象限）。

interface ToothChartProps {
  value: number;
  onChange: (code: number) => void;
  disabled?: boolean;
}

export const TOOTH_NAMES: [number, string][] = (() => {
  const quadrants: [number, string][] = [
    [1, '右上'],
    [2, '左上'],
    [3, '左下'],
    [4, '右下'],
  ];
  const positions = [
    '中切牙',
    '侧切牙',
    '尖牙',
    '第一前磨牙',
    '第二前磨牙',
    '第一磨牙',
    '第二磨牙',
    '第三磨牙',
  ];
  const out: [number, string][] = [];
  for (const [q, name] of quadrants) {
    for (let i = 1; i <= 8; i++) out.push([q * 10 + i, `${name} ${positions[i - 1]}`]);
  }
  return out;
})();

export function toothName(code: number): string {
  return TOOTH_NAMES.find(([c]) => c === code)?.[1] ?? '';
}

export const UPPER_ORDER = [18, 17, 16, 15, 14, 13, 12, 11, 21, 22, 23, 24, 25, 26, 27, 28];
export const LOWER_ORDER = [48, 47, 46, 45, 44, 43, 42, 41, 31, 32, 33, 34, 35, 36, 37, 38];

const VIEW_W = 222;
const VIEW_H = 488;
const CX = VIEW_W / 2;
const RX = 89;
const RY = 196;
const UPPER_CY = 222;
const LOWER_CY = 266;
const HALF_SPAN = Math.PI * 0.49;
const TOOTH_W = 27;
const TOOTH_H = 27;

/** 沿椭圆弧按弧长均匀取 16 个牙位中心（弧度角）。 */
function archAngles(): number[] {
  const samples = 480;
  const angles: number[] = [];
  const cum: number[] = [0];
  let prev = [0, 0] as [number, number];
  for (let i = 0; i <= samples; i++) {
    const a = -HALF_SPAN + (2 * HALF_SPAN * i) / samples;
    angles.push(a);
    const p: [number, number] = [RX * Math.sin(a), RY * Math.cos(a)];
    if (i > 0) cum.push(cum[i - 1] + Math.hypot(p[0] - prev[0], p[1] - prev[1]));
    prev = p;
  }
  const total = cum[samples];
  const out: number[] = [];
  for (let k = 0; k < 16; k++) {
    const target = ((k + 0.5) / 16) * total;
    let lo = 0;
    let hi = samples;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (cum[mid] < target) lo = mid;
      else hi = mid;
    }
    const span = Math.max(cum[hi] - cum[lo], 1e-9);
    out.push(angles[lo] + ((angles[hi] - angles[lo]) * (target - cum[lo])) / span);
  }
  return out;
}

const ARCH_ANGLES = archAngles();

function archPositions(cy: number, lower: boolean): [number, number][] {
  return ARCH_ANGLES.map((a) => [CX + RX * Math.sin(a), cy + (lower ? 1 : -1) * RY * Math.cos(a)]);
}

const UPPER_POS = archPositions(UPPER_CY, false);
const LOWER_POS = archPositions(LOWER_CY, true);

export default function ToothChart({ value, onChange, disabled }: ToothChartProps) {
  const renderArch = (order: number[], positions: [number, number][]) =>
    order.map((code, i) => {
      const [x, y] = positions[i];
      const selected = code === value;
      return (
        <g
          key={code}
          className={`tooth-cell${selected ? ' selected' : ''}`}
          data-testid={`tooth-${code}`}
          data-selected={selected ? 'true' : 'false'}
          role="button"
          tabIndex={disabled ? -1 : 0}
          aria-label={`${code} 号牙 ${toothName(code)}`}
          aria-pressed={selected}
          onClick={() => {
            if (!disabled) onChange(code);
          }}
          onKeyDown={(e) => {
            if (!disabled && (e.key === 'Enter' || e.key === ' ')) {
              e.preventDefault();
              onChange(code);
            }
          }}
        >
          <rect
            x={x - TOOTH_W / 2}
            y={y - TOOTH_H / 2}
            width={TOOTH_W}
            height={TOOTH_H}
            rx={code % 10 > 5 ? 9 : 13}
          />
          <text x={x} y={y + 0.5} textAnchor="middle" dominantBaseline="central">
            {code}
          </text>
        </g>
      );
    });

  return (
    <div className="tooth-chart" data-testid="tooth-chart">
      <svg viewBox={`0 0 ${VIEW_W} ${VIEW_H}`} role="group" aria-label="FDI 牙位图">
        <text className="arch-label" x={CX} y={140} textAnchor="middle">
          上颌
        </text>
        {[UPPER_POS, LOWER_POS].map((points, i) => (
          <polyline
            key={i}
            points={points.map((p) => p.join(',')).join(' ')}
            fill="none"
            stroke="#e8edf5"
            strokeWidth="38"
            strokeLinejoin="round"
            strokeLinecap="round"
          />
        ))}
        {renderArch(UPPER_ORDER, UPPER_POS)}
        {renderArch(LOWER_ORDER, LOWER_POS)}
        <text className="arch-label" x={CX} y={VIEW_H - 140} textAnchor="middle">
          下颌
        </text>
      </svg>
      <div className="tooth-selected" data-testid="tooth-selected">
        <strong data-testid="tooth-selected-code">{value ? value + ' 号牙' : '请选择牙号'}</strong>
        <span>{toothName(value)}</span>
      </div>
    </div>
  );
}
