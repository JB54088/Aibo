// Exercise the production worker with local files and a synthetic lower first molar.
// Run after npm run build in frontend. Requires Node 22.18 or later.
import assert from 'node:assert/strict';
import { call } from './worker-harness.mjs';
import { makeChannel } from '../../frontend/src/features/crown-editor/channel.ts';
import { marginHandles, moveMargin } from '../../frontend/src/features/margin-editor/margin.ts';
import { defaults, fields, validate, calculationKey, inactive } from '../../frontend/src/features/cases/prescription.ts';
import { occlusionMap } from '../../frontend/src/features/inspection/occlusion.ts';
import { indexOpposition, excursions, initialGuidance, jawPose, steps } from '../../frontend/src/features/inspection/jawMotion.ts';

const measured = fields.filter(f => !f.modelOnly);
assert.equal(fields.length, 22);
assert.equal(measured.length, 16);
assert.equal(fields.filter(f => f.point).length, 8);
assert.equal(validate(defaults), '');
assert(validate({ ...defaults, edge: '0.6' }));
assert(validate({ ...defaults, cement: '0.49' }));
for (const field of fields) {
  const changed = {...defaults, [field.key]: field.range ? field.range[1].toString() : field.options?.[1] ?? 'test'};
  assert.equal(calculationKey(changed) === calculationKey(defaults), !!field.modelOnly || inactive(defaults, field.key), field.key);
}
console.log('PASS fields, recalculation and validation', measured.map(f => f.label).join(' '));

const tooth = process.argv.includes('--upper') ? 16 : 46;
const sign = tooth === 16 ? -1 : 1;
const axis = [0,0,sign];
const [upper, lower] = await call('demo_arch', {tooth});
await call('open_mesh', {bytes: upper, format: 'ply'});
const arch = await call('append_mesh', {bytes: lower, format: 'ply'});
assert.equal(arch.sources.length, 2);
const teeth = JSON.parse(await call('analyze_dentition', {tooth})).teeth;
const target = teeth.find(t => t.fdi === tooth);
assert(target.isPrep && (sign<0 || target.component === 23));
const prep = await call('extract_component', {component: target.component});
const seed = await call('extreme_vertex', {axis});
for (const kind of ['add','remove','smooth','flatten']) {
  const edited = await call('recon_edit', {kind, hit: seed, radius: 1.2, strength: 0.6});
  assert(edited.canUndo && edited.positions.some((x,i) => x !== prep.positions[i]), kind);
  assert.deepEqual((await call('recon_undo')).positions, prep.positions);
  console.log('PASS model brush/undo', kind);
}
const analysis = await call('analyze_axis', {axis});
assert(Number.isFinite(analysis.ratio));
const tilt = await call('set_axis', {axis:[0.1,0,sign]});
assert(tilt[0] > 0);
await call('set_axis', {axis});
const original = await call('detect_margin', {seed,axis});
const prepMap = await call('crown_occlusion_map',{tooth,threshold:0.34,prep:true});
assert.equal(prepMap.values.length*3,prep.positions.length);
assert(prepMap.count>0);
const previewSink = (center,expansion=0.1) => call('preview_sink',{depth:0.3,center,expansion,points:original.points});
const globalPreview = await previewSink(-1,0);
const local = await previewSink(0);
assert.notDeepEqual(local.points,original.points);
assert.deepEqual(local.points,(await previewSink(1)).points);
assert.notDeepEqual(local.points,(await previewSink(0.5)).points);
assert.notDeepEqual(globalPreview.points,(await previewSink(-1)).points);
console.log('PASS preparation heatmap, local sink seam, expansion and center');
const sunk = await call('sink_margin', {depth:0.3, points:original.points});
assert.deepEqual(sunk.points,globalPreview.points);
assert.notDeepEqual(sunk.points, original.points);
console.log('PASS axis, margin and sink', original.pointCount, sunk.pointCount);
const manual = original.points.slice();
for (let k = -2; k <= 2; k++) manual[3*(10+k)+2] += sign*0.45*(1-Math.abs(k)/3);
const projected = await call('project_margin_edit', {before:original.points, after:manual});
assert.deepEqual(projected.slice(0,24), original.points.slice(0,24));
for (let k = 8; k <= 12; k++) {
  const point = projected.slice(3*k, 3*k+3);
  assert((await call('surface_distance', {point})) < 0.00001);
}
// A pure Z offset from the horizontal shoulder projects back to the shoulder.
// Also drag an actual handle in the occlusal view towards the inside of the rim.
const handles = marginHandles(original.pointCount);
const start = 3 * handles[2];
const hit = Array.from(original.points.slice(start,start+3));
const centerXY = [0,1].map(k => original.points.reduce((sum,x,i) =>
  i%3 === k ? sum + x / original.pointCount : sum, 0));
for (const k of [0,1]) hit[k] += (centerXY[k] - hit[k]) * 0.06;
const preview = moveMargin(original.points, handles, 2, hit, 'line');
const snapped = await call('project_margin_edit', {before:original.points, after:preview});
assert(Math.hypot(...hit.slice(0,2).map((_,k) => snapped[start+k] - original.points[start+k])) > 0.1);
const liveSink = await call('sink_margin', {depth:0.3, points:snapped});
assert(liveSink.points.some((v,i) => Math.abs(v-sunk.points[i]) > 0.01),
  'the visible on-surface drag must affect the sunk curve');
await call('detect_margin', {seed,axis});
const moved = await call('sink_margin', {points:manual,depth:0.3});
assert.notDeepEqual(moved.points,sunk.points, 'sink must use the visible curve');
await call('detect_margin', {seed,axis});
await call('recon_edit', {kind:'add',hit:seed,radius:1.2,strength:0.6});
const rebound = await call('sink_margin', {points:manual,depth:0.3});
assert.deepEqual(rebound.points, moved.points, 'a distant brush must not reset margin edits');
await call('recon_undo');
console.log('PASS manual margin and model brush before sink');
const {points} = process.argv.includes('--from-preview')
  ? await call('preview_sink',{depth:0.1,expansion:0.1,center:-1,points:snapped})
  : process.argv.includes('--from-sunk')
  ? await call('sink_margin', {depth:0.3, points:snapped})
  : await call('detect_margin', {seed,axis});
const p = defaults;
const design = await call('design_crown', {
  tooth, marginPoints: Array.from(points), plan: p, gridStep: 0.08,
});
assert(design.crownClosed);
assert.match(design.manufacturingReport, /打印.*未施加车针补偿/);
assert.match(design.manufacturingReport, /虚拟代型开沟/);
if (process.argv.includes('--from-sunk')) {
  const displacement = Math.max(...design.marginPoints.map((v, i) => Math.abs(v - liveSink.points[i])));
  assert(displacement < 0.1, 'design drifted ' + displacement + ' mm from the edited, sunk curve');
  console.log('PASS generate from edited and sunk margin, max coordinate change', displacement);
}
console.log('PASS',tooth,design.crownTriangleCount, design.contactReport);
for (const [method,threshold] of [['crown_thickness_map',0.5],['crown_occlusion_map',0.34]]) {
  const map = await call(method, {tooth, threshold});
  assert.equal(map.colors.length, design.crown.positions.length);
  assert(Number.isFinite(map.minValue) && map.count > 0);
  if (method === 'crown_occlusion_map') {
    const full = occlusionMap(map.values, map.threshold, false);
    const close = occlusionMap(map.values, map.threshold, true);
    assert.equal(full.valid, map.count);
    assert.equal(close.near, full.near);
    assert(Math.abs(full.min-map.minValue) < 0.00001);
    const colored = (m) => map.values.reduce((n, v) =>
      n + Number(Number.isFinite(v) && v < 99 && v <= Math.fround(m.limit)), 0);
    assert(colored(full) > 0);
    assert.equal(colored(close), close.near);
    assert.notDeepEqual(full.colors,close.colors);
    console.log('PASS occlusion map', {min:full.min, valid:full.valid, threshold:map.threshold,
      near:full.near, displayLimit:full.limit, colored:colored(full)});
    if (process.argv.includes('--motion')) {
      const upperCrown=sign<0;
      const split=arch.sources[0].triangleCount*3;
      const fixture=design.crown.positions.slice();
      const index=indexOpposition({xyz:arch.positions, upper:upperCrown,
        triangles:upperCrown ? arch.indices.subarray(split) : arch.indices.subarray(0,split),
        points:design.crown.positions.subarray(design.innerVertexCount*3)});
      const result={};
      for (const motion of Object.keys(excursions)) {
        const query={motion,guidance:initialGuidance,lowerBounds:arch.sources[1].bounds};
        const at=i=>index(jawPose(query,i),i);
        const start=performance.now();
        const path=Array.from({length:steps+1},(_,i)=>at(i).minimum);
        console.log('motion',motion,Math.round(performance.now()-start)+'ms',path[0],path[30],path[60]);
        assert(path.every(Number.isFinite));
        assert(Math.abs(path[0]-full.min)<0.001, 'rest pose matches the static gap');
        assert(new Set(path).size>10);
        if(motion==='open') assert(path[60]>path[0]+2);
        result[motion]=path;
        const lifted=index(jawPose({...query,guidance:{...initialGuidance,lift:1}},0),0);
        assert(Math.abs(lifted.minimum-(path[0]-1))<0.0001);
      }
      assert.notDeepEqual(result.left,result.right);
      assert.deepEqual(design.crown.positions,fixture);
    }
  }
  console.log('PASS', method, map.count, map.minValue, map.belowRatio);
}
const xyz = design.crown.positions;
const lo = [Infinity,Infinity,Infinity], hi = [-Infinity,-Infinity,-Infinity];
let peak = 0;
for (let i = 0; i < xyz.length; i++) {
  lo[i%3] = Math.min(lo[i%3], xyz[i]);
  hi[i%3] = Math.max(hi[i%3], xyz[i]);
  if (i%3 === 2 && sign*xyz[i] > sign*xyz[peak+2]) peak = i-2;
}
const origin = lo.map((v,i) => (v + hi[i])/2);
const slice = await call('crown_slice', {origin, normal:[1,0,0]});
assert(slice.length > 0 && slice.length%6 === 0);
console.log('PASS section segments', slice.length/6);
const exportStl = () => call('export_crown', {format:'stl'});
const initial = await exportStl();
const reviewGroove = (changes = {}) => call('update_groove', { tooth, plan: {...p, ...changes} });
await assert.rejects(call('update_groove', {tooth: tooth+1, plan:p}), /牙位/);
await assert.rejects(reviewGroove({width:'0'}), /开沟/);
await assert.rejects(reviewGroove({groove:'否', minimum:'0.60'}), /重新生成/);
assert.match(await reviewGroove({groove:'否'}), /代型不开沟/);
assert.match(await reviewGroove({width:'0.32'}), /宽 0\.32/);
assert.equal(await reviewGroove(),design.manufacturingReport);
assert.deepEqual(await exportStl(),initial,'a groove change should not replace the crown');
console.log('PASS groove-only clearance, unchanged STL, invalid and geometry-changing requests rejected');
if(process.argv.includes('--review')) {
  const {checkGeneratedBrush}=await import('./check-generated-brush.mjs');
  await checkGeneratedBrush(call,design,tooth,initial);
  const {checkCrownReview}=await import('./check-crown-review.mjs');
  await checkCrownReview(call,design,tooth,initial);
}
const prepSlice = await call('prep_slice',{origin,normal:[1,0,0]});
assert(prepSlice.length > 0 && prepSlice.length%6 === 0);
await previewSink(0.25);
assert.deepEqual(await exportStl(),initial,'preview must preserve the existing crown');
console.log('PASS two section profiles, preview leaves exported crown unchanged');
await assert.rejects(call('sink_margin', {depth:0,points}), /下沉量/);
await assert.rejects(call('sink_margin', {depth:0.3,points:[0,0,0]}), /边缘线/);
assert.deepEqual(await exportStl(), initial, 'a failed sink must preserve the crown');
console.log('PASS failed sink preserves existing crown');
for (const kind of ['bulge','stretch','taper']) {
  let edited;
  for (const amount of [0.2,0.1,0.05,0.025,0.0125]) {
    try {
      edited = await call('crown_deform', {kind, center:xyz.slice(peak,peak+3), axis:[0,0,-sign], radius:4, amount});
      console.log('Applied',kind,amount);
      break;
    } catch (error) {
      if (!/网格折叠/.test(error.message)) throw error;
      assert.deepEqual(await exportStl(), initial, 'a rejected deformation changed the mesh');
      console.log('PASS rejected fold, preserved original',kind,amount);
    }
  }
  assert(edited,'no safe step found for '+kind);
  assert(edited.canUndo && edited.closed);
  assert.notDeepEqual(await exportStl(), initial);
  await call('crown_undo');
  assert.deepEqual(await exportStl(), initial);
  console.log('PASS deformation/export/undo', kind);
}
const inclined = makeChannel([...lo,...hi], sign, null, [0.14,-0.09], 0.75, 10);
const angled = await call('crown_screw_channel', inclined.cut);
assert(angled.closed && angled.canUndo && angled.triangleCount !== design.crownTriangleCount);
const tiltedExport = await exportStl();
assert.match(await reviewGroove({width:'0.42'}), /宽 0\.42/);
assert.deepEqual(await exportStl(),tiltedExport,'groove update must retain the screw channel');
await call('crown_undo');
assert.deepEqual(await exportStl(), initial);
assert.equal(await reviewGroove(),design.manufacturingReport);
const straight = makeChannel([...lo,...hi], sign, null, [0,0], 0.75, 10);
await call('crown_screw_channel', straight.cut);
assert.notDeepEqual(await exportStl(), tiltedExport, 'the channel direction must affect the cut');
await call('crown_undo');
assert.deepEqual(await exportStl(), initial);
console.log('PASS tilted channel, straight comparison and exact undo');
const drilled = await call('crown_screw_channel', {
  origin:[origin[0],origin[1],sign>0 ? hi[2]+1 : lo[2]-1], dir:[0,0,-sign], radius:1,
});
assert(drilled.canUndo && drilled.closed && drilled.triangleCount !== design.crownTriangleCount);
const exports = [];
for (const format of ['stl','obj','ply']) {
  const bytes = await call('export_crown',{format});
  exports.push({format,bytes});
}
await call('crown_undo');
assert.deepEqual(await exportStl(), initial);
for (const {format,bytes} of exports) {
  const parsed = await call('open_mesh',{format,bytes});
  assert.equal(parsed.triangleCount,drilled.triangleCount);
  console.log('PASS screw channel, undo and reimport',format,parsed.triangleCount);
}
if (process.argv.includes('--review')) {
  const {checkWallImport}=await import('./check-crown-review.mjs');
  await checkWallImport(call,initial,tooth);
}
