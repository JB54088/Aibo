// Same 26, preparation, axis and margin throughout. Optional --paired also runs
// the slower signed contact solve on both complete synthetic arches.
import assert from 'node:assert/strict';
import { call } from './worker-harness.mjs';
import { defaults } from '../../frontend/src/features/cases/prescription.ts';

const tooth = 26;
const axis = [0, 0, -1];
const paired = process.argv.includes('--paired');
const [upper, lower] = await call('demo_arch', { tooth });
await call('open_mesh', { bytes: upper, format: 'ply' });
if (paired) await call('append_mesh', { bytes: lower, format: 'ply' });
const { teeth } = JSON.parse(await call('analyze_dentition', { tooth }));
await call('extract_component', { component: teeth.find(t => t.fdi === tooth).component });
const seed = await call('extreme_vertex', { axis });
const { points } = await call('detect_margin', { seed, axis });
const args = { tooth, marginPoints: Array.from(points), gridStep: .08 };
const run = async changes => {
  const plan = { ...defaults, block: paired ? '是' : '否', ...changes };
  const d = await call('design_crown', { ...args, plan });
  assert(d.crownClosed && d.minThicknessMm >= +plan.edge - .001);
  assert(d.inner.positions.every(Number.isFinite));
  assert.deepEqual(d.inner.positions, d.crown.positions.slice(0, d.inner.positions.length));
  console.log(d.manufacturingReport, d.contactReport);
  return d;
};
const printed = await run({});
assert.match(printed.manufacturingReport, /打印.*未施加车针补偿/);
if (paired) {
  assert.match(printed.manufacturingReport, /分片扫描 2 侧/);
  assert.match(printed.contactReport, /近中 -0.040 mm · 远中 -0.040 mm/);
}
const small = await run({process:'切削', bur:'0.30', groove:'否'});
const large = await run({process:'切削', bur:'0.55'});
assert.match(small.manufacturingReport, /代型不开沟/);
assert.match(large.manufacturingReport, /半径 0.55 mm/);
assert.deepEqual(printed.marginPoints, small.marginPoints);
assert.deepEqual(printed.marginPoints, large.marginPoints);
assert.notDeepEqual(printed.inner.positions, small.inner.positions);
assert.notDeepEqual(small.inner.positions, large.inner.positions);
for (let i=0; i<printed.inner.positions.length; ++i) {
  if (i%3 === 2) assert(large.inner.positions[i] <= printed.inner.positions[i]);
  else assert.equal(large.inner.positions[i], printed.inner.positions[i]);
}
// Force failure after configuring the next profile. The previous shell and
// milling settings must survive, even when it is reconstructed from cache.
await assert.rejects(call('design_crown', {...args, plan: defaults, gridStep: 1}), /网格步长/);
const rebuilt = await call('shape_crown', {
  mesiodistal:1, buccolingual:1, height:1, wear:0, cuspHeight:1, minOcclusal:.5, minWall:.5,
});
assert.match(rebuilt.manufacturingReport, /半径 0.55 mm/);
assert.deepEqual(rebuilt.inner.positions, large.inner.positions);
console.log('PASS 26 printing, milling radii, fixed margin, axial relief and failed re-generation');
