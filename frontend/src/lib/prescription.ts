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
  ticket?: boolean;
}
export const fields: Field[] = [
  {
    key: 'die',
    label: '代型类型',
    options: ['额外代型', '可拆卸代型', '一体代型'],
    help: '指定预备体与打印牙模的装配形式。',
    ticket: true,
  },
  {
    key: 'range',
    label: '打印范围',
    options: ['全颌', '半颌', '局部'],
    help: '选择牙弓中要打印的范围。',
    ticket: true,
  },
  {
    key: 'base',
    label: '底座',
    options: ['无底座模型', '带底座模型'],
    help: '牙模下方的支撑结构。',
    ticket: true,
  },
  {
    key: 'model',
    label: '模型类型',
    options: ['贯穿蜂窝', '空心', '实心'],
    help: '指定打印模型的内部结构。',
    ticket: true,
  },
  {
    key: 'wall',
    label: '壁厚',
    range: [0.1, 10],
    help: '打印模型的外壳厚度，和牙冠的最小厚度分开设置。',
    ticket: true,
  },
  { key: 'printer', label: '打印机类型', help: '填写计划使用的打印设备。', ticket: true },
  {
    key: 'block',
    label: '填补邻牙倒凹',
    options: ['是', '否'],
    help: '记录邻牙靠近预备体一侧的倒凹处理要求。',
    ticket: true,
  },
  {
    key: 'groove',
    label: '是否开沟',
    options: ['是', '否'],
    help: '在代型颈缘周围预留沟槽，以便辨认边缘线。',
    ticket: true,
  },
  {
    key: 'width',
    label: '开沟宽度',
    range: [0.01, 5],
    help: '代型边缘外侧沟槽的横向宽度。',
    ticket: true,
  },
  {
    key: 'gingival',
    label: '向龈端距离',
    range: [0, 5],
    help: '从边缘线向牙龈方向延伸的距离。',
    ticket: true,
  },
  {
    key: 'top',
    label: '向颌面距离',
    range: [0, 5],
    help: '从边缘线向咬合面方向延伸的距离。',
    ticket: true,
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
    help: '铣削刀具的半径，供后续加工核对。',
    ticket: true,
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
    help: '指定牙冠后续的制作工艺。',
    ticket: true,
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
  (k === 'wall' && p.model === '实心');
export function validate(p: Plan) {
  for (const f of fields) {
    if (inactive(p, f.key)) continue;
    const value = p[f.key].trim();
    if (!value) return '请填写' + f.label;
    if (f.range && (!Number.isFinite(+value) || +value < f.range[0] || +value > f.range[1]))
      return f.label + '应在 ' + f.range.join(' – ') + (f.key === 'angle' ? '°' : ' mm') + ' 之间';
  }
  if (+p.cement + +p.extra > 0.50000001) return '粘接剂间隙与额外间隙之和不能超过 0.50 mm';
  if (+p.edge > +p.minimum) return '边缘厚度不能超过最小厚度';
  return '';
}
export const calculationKey = (p: Plan) =>
  fields
    .filter((f) => !f.ticket)
    .map((f) => Number(p[f.key]))
    .join('|');
export function exportPlan(p: Plan, tooth: number, report?: string, review?:unknown) {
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
            加工单字段: fields.filter((f) => f.ticket).map((f) => f.label),
            接触复核: report,
            导出复核: review,
            备注: '边缘角度通过厚度过渡长度近似。加工单字段不改变冠网格。',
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
