import type { CoreClient } from '../services/coreClient';
import type { AxisAnalyzeResult, MarginDetectResult, SourceInfo } from '../workers/worker';

type Source = Pick<SourceInfo, 'bounds'>;
type Direction = { upper: boolean; plateau: boolean; sources: Source[] };
type Point = [number, number, number];

const dot = (a: number[], b: number[]) => a[0]*b[0] + a[1]*b[1] + a[2]*b[2];
const reverse = (a: number[]) => a.map(x => -x);
const unit = (a: number[]) => {
  const length = Math.hypot(...a);
  if (a.length !== 3 || !Number.isFinite(length) || length < 1e-9) throw Error('就位方向无效');
  return a.map(x => x / length);
};

/** Orient the local estimate toward the antagonist, independent of file order.
 * The dentition classifier also tests the occlusal plateau in the FDI jaw's
 * signed Z direction. This evidence is absent for an isolated, unlabelled scan.
 */
export function preparationAxes(estimate: number[], { upper, plateau, sources }: Direction) {
  const local = unit(estimate);
  const sign = upper ? -1 : 1;
  const table = [0, 0, sign];
  let paired: number[] | undefined;
  if (sources.length === 2) {
    const [a, b] = sources.map(({bounds}) => [0, 1, 2].map(i => (bounds[i] + bounds[i+3]) / 2));
    const delta = b.map((v, i) => v - a[i]);
    // Same registered-jaw criterion as the contact and visibility tools.
    if (Math.abs(delta[2]) > 3) paired = unit(delta[2]*sign > 0 ? delta : reverse(delta));
  }
  const toward = paired ?? (plateau ? table : undefined);
  if (!toward) return [local, reverse(local)];
  const axis = dot(local, toward) < 0 ? reverse(local) : local;
  const fallback = plateau ? table : toward;
  // An estimate along a sidewall is not a valid alternative to a known plateau.
  if (dot(axis, toward) <= 0 || (plateau && dot(axis, table) <= 0)) return [fallback];
  return dot(axis, fallback) > 1 - 1e-9 ? [axis] : [axis, fallback];
}

/** A changed polarity requires a new occlusal seed. Rust's propose_margin may
 * reverse the axis at the original seed, which can still be on the root side.
 * Stop at the first coherent preparation, even when it has a real obstruction.
 */
export async function locatePreparation(
  client: Pick<CoreClient, 'call'>,
  direction: Direction,
  current: () => boolean,
  onSeed: (axis: number[], seed: Point) => void,
) {
  const axes = preparationAxes(await client.call<number[]>('estimate_axis'), direction);
  let failure: unknown;
  for (const axis of axes) {
    if (!current()) return;
    const seed = await client.call<Point>('extreme_vertex', {axis});
    if (!current()) return;
    onSeed(axis, seed);
    try {
      const margin = await client.call<MarginDetectResult>('detect_margin', {axis, seed});
      if (!current()) return;
      if (!(dot(margin.axis, axis) > 0)) throw Error('边缘方向与预备体表面不一致');
      const survey = await client.call<AxisAnalyzeResult>('analyze_axis', {
        axis: margin.axis, points: margin.points,
      });
      if (!current()) return;
      if (!survey.overhang || !survey.regionFaces) throw Error('未识别有效的预备体区域');
      return {margin, survey};
    } catch (error) {
      failure = error;
    }
  }
  throw failure;
}
