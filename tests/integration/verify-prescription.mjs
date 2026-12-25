// Run from any working directory with Node 20+. Uses only bundled synthetic geometry.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import init, * as core from '../../frontend/generated/wasm/aier_core.js';
const bytes = path => readFileSync(new URL(path, import.meta.url));
await init({ module_or_path: bytes('../../frontend/generated/wasm/aier_core_bg.wasm') });
const upper = core.open_mesh(bytes('../../fixtures/mouth-upper.ply'), 'ply');
const lower = core.open_mesh(bytes('../../fixtures/mouth-lower.ply'), 'ply');
const arch = core.merge_mesh(upper, lower);
const { teeth } = JSON.parse(arch.analyze_dentition());
const labels = arch.component_labels();
assert.equal(labels.length, arch.vertex_count);
assert.equal(new Set(labels).size, arch.component_count);
const tooth = code => arch.extract_component(teeth.find(t => t.fdi === code).component);
const stump = tooth(16);
const tracer = core.make_margin_tracer(stump);
const seed = stump.extreme_vertex(0, 0, -1);
const margin = tracer.propose_margin(...seed, 0, 0, -1);
const run = (edge, extra, gap) => {
  tracer.set_profile(gap, 0.20, edge, 60, -0.04, 0.34);
  for (const [slot, mesh] of [tooth(15), tooth(17), lower].entries()) {
    tracer.set_contact_scan(slot, mesh);
  }
  const design = tracer.design_crown(
    new Float64Array(margin.points()), 16, gap + extra, 1, 0.5, 0.5, 0.08
  );
  assert(design.crown_closed);
  assert(Math.abs(design.min_thickness_mm - edge) < 0.001);
  assert.match(tracer.contact_report(), /近中 .*远中 .*对颌/);
  // The same scan may now satisfy both contacts after tooth-specific sizing.
  // Any visible residual must still produce a warning.
  const report = tracer.contact_report();
  const distances = report.match(/近中 (-?[0-9.]+) mm · 远中 (-?[0-9.]+) mm/);
  assert(distances);
  const offTarget = distances.slice(1).some(v => Number(v) !== -0.04);
  assert.equal(report.includes('邻间距偏离目标 -0.040 mm，请复核'), offTarget);
  const file = tracer.export_crown('stl');
  const imported = core.open_mesh(file, 'stl');
  assert.equal(imported.triangle_count, design.crown_triangle_count);
  assert(core.make_crown_editor(imported).result().closed);
  console.log(edge, design.crown_triangle_count, tracer.contact_report());
  return { inner: design.inner_positions(), file };
};
const first = run(0.2, 0.04, 0.02);
const second = run(0.16, 0.04, 0.02);
assert.deepEqual(first.inner, second.inner);
assert.notDeepEqual(first.file, second.file);
const third = run(0.16, 0.06, 0.02);
assert.notDeepEqual(second.inner, third.inner);
assert.throws(() => tracer.set_profile(0.02, 0.2, 0, 60, -0.04, 0.34));
console.log('PASS — crown edge, cement space, contacts and STL round trip');
