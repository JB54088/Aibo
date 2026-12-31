export const defaults = {
  die: '额外代型',
  range: '全颌',
  base: '无底座模型',
  model: '贯穿蜂窝',
  wall: '2.50',
  printer: '先临三维打印机',
  block: '是',
  groove: '是',
  width: '0.50',
  gingival: '0.50',
  top: '0.50',
  angle: '60',
  height: '1.00',
  proximal: '-0.04',
  bur: '0.55',
  extra: '0.04',
  smooth: '0.20',
  occlusal: '0.34',
  edge: '0.20',
  cement: '0.02',
  process: '打印',
  minimum: '0.50',
};
export type Plan = typeof defaults;
export type Key = keyof Plan;
export interface Field {
  key: Key;
  label: string;
  help: string;
  options?: string[];
  range?: [number, number];
  point?: [number, number];
  modelOnly?: boolean;
}
export const fields: Field[] = [
  {
    key: 'die',
    label: '代型类型',
    options: ['额外代型', '可拆卸代型', '一体代型'],
    help: '额外代型单独导出副本，原弓保留。一体代型不分件。可拆卸代型带定位柱，仅支持实心。',
    modelOnly: true,
  },
  {
    key: 'range',
    label: '打印范围',
    options: ['全颌', '半颌', '局部'],
    help: '双颌共用同一裁剪范围。半颌按扫描左右中线分侧，局部取目标牙中心周围 30 × 30 mm。请复核切口。',
    modelOnly: true,
  },
  {
    key: 'base',
    label: '底座',
    options: ['无底座模型', '带底座模型'],
    help: '无底座模型沿牙弓构建平底直壁，不加外扩台阶。带底座模型增加马蹄形或平板形台阶。可按颌调整高度。',
    modelOnly: true,
  },
  {
    key: 'model',
    label: '模型类型',
    options: ['贯穿蜂窝', '空心', '实心'],
    help: '实心保留完整平底。贯穿蜂窝沿牙弓从底面开孔，在壁厚和高度允许的位置增加横向通道。空心使用带排液孔的内腔。',
    modelOnly: true,
  },
  {
    key: 'wall',
    label: '壁厚',
    range: [1, 4],
    help: '打印模型的外壳厚度，和牙冠的最小厚度分开设置。',
    modelOnly: true,
  },
  { key: 'printer', label: '打印机类型', help: '指定牙模输出设备。未提供设备标定时不做尺寸补偿。', modelOnly: true },
  {
    key: 'block',
    label: '填补邻牙倒凹',
    options: ['是', '否'],
    help: '沿就位方向计算邻牙遮挡，限制牙冠进入邻牙倒凹。缺少邻面数据时会提示复核。',
  },
  {
    key: 'groove',
    label: '是否开沟',
    options: ['是', '否'],
    help: '检查冠颈部干涉。有边缘线时，在额外或可拆卸代型的边缘外侧切出沟槽。原始扫描和一体牙弓保持不变。',
  },
  {
    key: 'width',
    label: '开沟宽度',
    range: [0.01, 5],
    help: '代型边缘外侧沟槽的横向宽度。',
  },
  {
    key: 'gingival',
    label: '向龈端距离',
    range: [0, 5],
    help: '从边缘线向牙龈方向延伸的距离。',
  },
  {
    key: 'top',
    label: '向颌面距离',
    range: [0, 5],
    help: '从边缘线向咬合面方向延伸的距离。',
  },
  {
    key: 'angle',
    label: '边缘角度',
    range: [10, 85],
    point: [767, 306],
    help: '通过颈缘到轴壁的厚度过渡长度近似控制斜度，不保证恒定切削角。',
  },
  {
    key: 'height',
    label: '间隙最小高度',
    range: [0, 3],
    point: [437, 434],
    help: '从边缘线起，保持基础粘接剂间隙的封闭带宽度。',
  },
  {
    key: 'proximal',
    label: '邻间距',
    range: [-0.5, 1],
    help: '牙冠与邻牙的目标间距，负值表示接触压入。需要能识别的邻牙。',
  },
  {
    key: 'bur',
    label: '车针半径',
    range: [0.01, 5],
    point: [222, 578],
    help: '仅切削时按球头车针半径估算内表面补偿，保护边缘线和封闭带。打印不使用刀具补偿。',
  },
  {
    key: 'extra',
    label: '额外间隙',
    range: [0, 0.5],
    point: [529, 254],
    help: '封闭带以外，在粘接剂间隙基础上增加的空间。',
  },
  {
    key: 'smooth',
    label: '平滑距离',
    range: [0, 3],
    point: [552, 362],
    help: '从基础间隙逐渐过渡到总间隙的距离。',
  },
  {
    key: 'occlusal',
    label: '咬合间隙',
    range: [-0.5, 2],
    help: '牙冠咬合面与对颌之间的目标间隙，需要已对齐的对颌数据。',
  },
  {
    key: 'edge',
    label: '边缘厚度',
    range: [0.03, 1],
    point: [725, 326],
    help: '牙冠在边缘线位置的厚度，应小于或等于最小厚度。',
  },
  {
    key: 'cement',
    label: '粘接剂间隙',
    range: [0, 0.5],
    point: [661, 295],
    help: '冠内表面与预备体之间预留的基础空间，边缘线本身保持贴合。',
  },
  {
    key: 'process',
    label: '加工方式',
    options: ['打印', '切削'],
    help: '打印保留设计间隙。切削增加内表面球头车针补偿，并重新检查间隙和厚度。',
  },
  {
    key: 'minimum',
    label: '最小厚度',
    range: [0.3, 3],
    point: [429, 230],
    help: '颈缘过渡区以外，咬合面和轴壁的最小设计厚度。',
  },
];
export const inactive = (p: Plan, k: Key) =>
  (p.groove === '否' && ['width', 'gingival', 'top'].includes(k)) ||
  (k === 'bur' && p.process !== '切削') ||
  (k === 'wall' && p.model === '实心');
export function validate(p: Plan, includeRecords = false) {
  for (const f of fields) {
    if (inactive(p, f.key) && !(includeRecords && (f.key==='wall'||f.key==='bur'))) continue;
    const value = p[f.key].trim();
    if (!value) return '请填写' + f.label;
    if (f.options && !f.options.includes(p[f.key])) return '请选择有效的' + f.label;
    if (f.range && (!Number.isFinite(+value) || +value < f.range[0] || +value > f.range[1]))
      return f.label + '应在 ' + f.range.join(' – ') + (f.key === 'angle' ? '°' : ' mm') + ' 之间';
  }
  if (p.die === '可拆卸代型' && p.model !== '实心') return '模型类型请选择实心，以便生成可拆卸代型和定位孔';
  if (+p.cement + +p.extra > 0.50000001) return '粘接剂间隙与额外间隙之和不能超过 0.50 mm';
  if (+p.edge > +p.minimum) return '边缘厚度不能超过最小厚度';
  if (p.groove === '是' && +p.gingival + +p.top === 0) return '开沟时向龈端和向颌面距离不能同时为零';
  return '';
}
export type GroovePlan = Pick<Plan, 'groove' | 'width' | 'gingival' | 'top'>;
export const grooveInputs = (p: GroovePlan) =>
  p.groove === '是' ? { width: +p.width, gingival: +p.gingival, top: +p.top } : null;

// One conversion for initial generation, contact overrides and worker replay.
// Inactive controls may still contain unfinished text from a previous selection.
export function crownInputs(p: Plan) {
  return {
    profile: [+p.cement, +p.smooth, +p.edge, +p.angle, +p.proximal, +p.occlusal] as const,
    cementGap: Math.min(0.5, +p.cement + +p.extra),
    sealWidth: +p.height,
    minOcclusal: +p.minimum,
    minWall: +p.minimum,
    block: p.block === '是',
    groove: grooveInputs(p),
    burRadius: p.process === '切削' ? +p.bur : null,
  };
}
export const calculationKey = (p: Plan) => JSON.stringify(crownInputs(p));
// Ditch dimensions affect the die cut and collar check, not the crown mesh.
// Keep every other effective input in the geometry key, including future fields.
export const crownGeometryKey = (p: Plan) => JSON.stringify({...crownInputs(p), groove: undefined});

type Fragment = { fdi: number; component: number; bounds: number[] };

// Scan coverage is an estimate. Physical print results are reported per arch.
// Never infer a device's resolution or a shrink factor from a free-text name.
export function modelReview(p: Plan, tooth: number, selected: Fragment, teeth: Fragment[]) {
  const arch = tooth < 30 ? [1, 2] : [4, 3];
  const order = Array.from({length: 16}, (_, i) =>
    i < 8 ? arch[0] * 10 + 8 - i : arch[1] * 10 + i - 7);
  const matched = teeth.some(t => t.component === selected.component && t.fdi === tooth);
  const region = matched ? teeth.filter(t => {
    if (!order.includes(t.fdi)) return false;
    if (p.range === '半颌') return Math.floor(t.fdi/10) === Math.floor(tooth/10);
    if (p.range === '局部') return Math.abs(order.indexOf(t.fdi) - order.indexOf(tooth)) <= 1;
    return true;
  }) : [selected];
  const coverage = matched ? '识别到 ' + region.length + ' 个牙位分片' : '仅能测量所选网格，范围待复核';
  const span = (part: Fragment[]) => [0,1,2].map(i =>
    Math.max(...part.map(t => t.bounds[i + 3])) - Math.min(...part.map(t => t.bounds[i])));
  const size = span(region);
  const shell = p.model === '实心' ? '实心' : p.model + '，壁厚 ' + p.wall + ' mm' +
    (2 * +p.wall >= Math.min(size[0], size[1]) ? '，双侧壁厚已占满横向范围，请复核' : '');
  const die = p.die === '一体代型' ? p.die : p.die + '外接尺寸 ' +
    span([selected]).map(v => v.toFixed(2)).join(' × ') + ' mm';
  const base = p.base === '带底座模型' ? '带底座，底座高度另计' : p.base;
  return [p.range + ' · ' + coverage, '扫描范围 ' + size.map(v => v.toFixed(2)).join(' × ') + ' mm',
    die, shell, base, p.printer.trim() + '，未进行设备标定。实际牙模以各颌生成结果为准'].join('。');
}

export function exportPlan(p: Plan, tooth: number, report?: string, review?:unknown, generation?: unknown) {
  const ticket = Object.fromEntries(
    fields.map((f) => [
      f.label,
      inactive(p, f.key) ? '不适用' : p[f.key] + (f.range ? (f.key === 'angle' ? '°' : ' mm') : ''),
    ]),
  );
  const link = document.createElement('a');
  link.href = URL.createObjectURL(
    new Blob(
      [
        JSON.stringify(
          {
            牙位: tooth,
            设计需求: ticket,
            配套模型字段: fields.filter((f) => f.modelOnly).map((f) => f.label),
            生成时核查: generation,
            接触复核: report,
            导出复核: review,
            备注: '边缘角度按厚度过渡近似。冠颈部干涉在生成或调整开沟参数时核查。独立代型的实际开沟以配套牙模几何核查为准。牙模壳厚与单冠最小厚度分别计算。采样读数不代表后续编辑结果。',
          },
          null,
          2,
        ),
      ],
      { type: 'application/json' },
    ),
  );
  link.download = 'aier-design-' + tooth + '.json';
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 2000);
}
