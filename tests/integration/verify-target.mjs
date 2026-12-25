import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import init, * as core from '../../frontend/generated/wasm/aier_core.js';
await init({
  module_or_path: readFileSync(new URL('../../frontend/generated/wasm/aier_core_bg.wasm', import.meta.url)),
});
const codes = process.argv.includes('--all')
  ? Array.from({ length: 32 }, (_, i) => 10 * (1 + Math.floor(i / 8)) + (i % 8) + 1)
  : process.argv.slice(2).filter(arg => arg !== '--check-contacts').map(Number);
for (const code of codes.length ? codes : [46, 26, 11, 38]) {
  const hi = code < 30;
  const upper = core.open_mesh(core.demo_jaw(code, true), 'ply');
  const lower = core.open_mesh(core.demo_jaw(code, false), 'ply');
  const mesh = core.merge_mesh(upper, lower);
  const teeth = JSON.parse(mesh.analyze_for_tooth(code)).teeth;
  const t = teeth.find((t) => t.fdi === code);
  console.log(
    code,
    teeth.length,
    t?.component,
    teeth.filter((t) => t.isPrep).map((t) => t.fdi),
  );
  assert.equal(teeth.length, 32);
  assert.equal(
    t.component,
    (hi ? 0 : 17) + ([2, 3].includes(Math.floor(code / 10)) ? 8 : 0) + (code % 10),
  );
  assert(t.isPrep);
  const onJaw = JSON.parse((hi ? upper : lower).analyze_for_tooth(code)).teeth.find(
    (t) => t.fdi === code,
  );
  assert(onJaw.isPrep && onJaw.component === t.component % 17);
  const prep = mesh.extract_component(t.component);
  const z = hi ? -1 : 1;
  const seed = prep.extreme_vertex(0, 0, z);
  const faces = mesh.patch_faces(...seed, 8);
  const patch = mesh.extract_patch(faces);
  assert(patch.triangle_count < mesh.triangle_count && patch.triangle_count === faces.length);
  assert.throws(() => mesh.patch_faces(...seed, 0));
  assert.throws(() => mesh.extract_patch(new Uint32Array()));
  const tracer = core.make_margin_tracer(prep);
  const margin = tracer.propose_margin(...seed, 0, 0, z);
  assert(margin.point_count > 4);
  tracer.set_profile(0.02, 0.2, 0.2, 60, -0.04, 0.34);
  const mesial = code % 10 === 1 ? { 11: 21, 21: 11, 31: 41, 41: 31 }[code] : code - 1;
  const adjacent = teeth.filter((a) => a.fdi === mesial || a.fdi === code + 1);
  for (const a of adjacent) {
    const near = mesh.extract_component(a.component);
    tracer.set_contact_scan(a.fdi === mesial ? 0 : 1, near);
    near.free();
  }
  tracer.set_contact_scan(2, hi ? lower : upper);
  const design = tracer.design_crown(new Float64Array(margin.points()), code, 0.06, 1, 0.5, 0.5, 0.08);
  const saved = core.open_mesh(tracer.export_crown('stl'), 'stl');
  assert(design.crown_closed);
  const pose = design.placement();
  const neighbor = teeth.find((a) => a.fdi === mesial);
  const tangentSign = [2, 4].includes(Math.floor(code / 10)) ? -1 : 1;
  const alignment =
    (neighbor.centroid[0] - t.centroid[0]) * pose[6] + (neighbor.centroid[1] - t.centroid[1]) * pose[7];
  assert(alignment * tangentSign > 0, 'local template direction for ' + code);
  const b = saved.bounds();
  assert(Math.hypot((b[0] + b[3]) / 2 - t.centroid[0], (b[1] + b[4]) / 2 - t.centroid[1]) < 2);
  if (code === 46) {
    const outer = design.crown_positions();
    const center = [(b[0] + b[3]) / 2, (b[1] + b[4]) / 2, b[5]];
    let at = 0,
      best = Infinity;
    for (let i = design.inner_positions().length; i < outer.length; i += 3) {
      const d = Math.hypot(...center.map((v, k) => v - outer[i + k]));
      if (d < best) {
        at = i;
        best = d;
      }
    }
    const hit = outer.slice(at, at + 3);
    const original = tracer.export_crown('stl');
    for (const mode of [1, 2, 3, 4]) {
      tracer.begin_sculpt_stroke();
      const edit = tracer.brush_crown(...hit, 0, 0, 0, 1.6, 0.55, mode);
      tracer.end_sculpt_stroke();
      assert(edit.crown_closed);
      assert(tracer.can_undo_sculpt(), 'brush did not move the surface, mode ' + mode);
      assert.notDeepEqual(original, tracer.export_crown('stl'));
      const undo = tracer.undo_sculpt();
      assert.deepEqual(original, tracer.export_crown('stl'));
      edit.free();
      undo.free();
    }
    console.log('brushes/undo PASS');
  }
  const report = tracer.contact_report();
  if (process.argv.includes('--check-contacts')) {
    const measured = /^近中 (-?[\d.]+) mm · 远中 (?:未提供|(-?[\d.]+) mm) · 对颌 (-?[\d.]+) mm$/.exec(report);
    assert(measured, code + ' ' + report);
    assert.equal(+measured[1], -0.040, 'mesial ' + code);
    if (code % 10 === 8) assert.equal(measured[2], undefined);
    else assert.equal(+measured[2], -0.040, 'distal ' + code);
    assert(+measured[3] >= 0.340, 'opposing ' + code);
  }
  console.log('PASS', code, design.crown_triangle_count, report);
  for (const obj of [saved, design, margin, tracer, patch, prep, mesh, lower, upper]) obj.free();
}
