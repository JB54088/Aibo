// No network, patient identifiers, scan paths or geometry in the test log.
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';
import assert from 'node:assert/strict';
import { call } from './worker-harness.mjs';
import { defaults as plan } from '../../frontend/src/features/cases/prescription.ts';
import { locatePreparation, preparationAxes } from '../../frontend/src/features/margin-editor/preparationAxis.ts';

async function verifyFileLocation(tooth) {
  const upper = tooth < 30;
  const files = tooth === 16
    ? ['upper', 'lower'].map(jaw => Uint8Array.from(readFileSync(
      new URL('../../fixtures/mouth-' + jaw + '.ply', import.meta.url))).buffer)
    : await call('demo_arch', { tooth });
  if (tooth === 26) files.reverse();
  await call('open_mesh', { bytes: files[0], format: 'ply' });
  const { sources } = await call('append_mesh', { bytes: files[1], format: 'ply' });
  const { teeth } = JSON.parse(await call('analyze_dentition', { tooth }));
  const target = teeth.find(t => t.fdi === tooth);
  assert(target?.isPrep);
  await call('extract_component', { component: target.component });
  const seeds = [];
  const { margin, survey } = await locatePreparation({ call },
    { upper, plateau: target.isPrep, sources }, () => true, (_, seed) => seeds.push(seed));
  assert(margin.pointCount > 100 && survey.regionFaces > 0);
  assert.equal(survey.obstructions.length, 0);
  assert.equal(survey.marginLimit, 0.05);
  assert(margin.axis[2] * (upper ? -1 : 1) > 0.99);
  assert(Math.abs(seeds.at(-1)[2] - target.bounds[upper ? 2 : 5]) < 0.001);
  console.log('PASS imported FDI', tooth, margin.pointCount, 'margin points');
  if (tooth !== 26) return;
  // Without arch evidence, a failed polarity must also move the seed.
  const isolated = [];
  const retry = await locatePreparation({ call }, { upper, plateau: false, sources: [] },
    () => true, (_, seed) => isolated.push(seed));
  assert.equal(isolated.length, 2);
  assert(isolated[0][2] > isolated[1][2]);
  assert.deepEqual(retry.margin.points, margin.points);
  // Preserve the tilt on a non-vertical estimate; never force world Z.
  const [tilted] = preparationAxes([0.3, 0, 1], { upper, plateau: true, sources });
  assert(tilted[0] < -0.28 && tilted[2] < -0.95);
}

const real = process.argv.includes('--scan');
if (!real) for (const code of [16, 26, 46]) await verifyFileLocation(code);
const tooth = 26;
const vertical = [0,0,-1];
let patch, seed;
if (real) {
  assert(process.env.AIBO_UPPER && process.env.AIBO_SEED, 'Set AIBO_UPPER and AIBO_SEED (x,y,z)');
  seed = process.env.AIBO_SEED.split(',').map(Number);
  assert(seed.length === 3 && seed.every(Number.isFinite));
  const bytes = Uint8Array.from(readFileSync(process.env.AIBO_UPPER)).buffer;
  await call('open_mesh', {bytes,format:'ply'});
  patch = await call('extract_component', {component:0, point:seed, radius:9});
} else {
  const [upper] = await call('demo_arch',{tooth});
  await call('open_mesh',{format:'ply',bytes:upper});
  const teeth = JSON.parse(await call('analyze_dentition',{tooth})).teeth;
  patch = await call('extract_component',{component:teeth.find(t=>t.fdi===tooth).component});
  seed = await call('extreme_vertex',{axis:vertical});
}
const margin = await call('detect_margin',{seed,axis:vertical});
const points = margin.points;
const axis = real ? vertical : [0.45,0,-1];
const check = dir => call('analyze_axis',{axis:Array.from(dir), points});
const design = () => call('design_crown',{
  tooth, marginPoints:Array.from(points), plan, gridStep:0.08,
});
function inspect(label, report) {
  const m=report.overhang;
  assert.equal(report.depths.length,patch.vertexCount);
  assert.equal(report.depths.filter(x=>x>=0).length,report.regionVertices);
  assert(report.regionFaces>0 && report.totalArea>0 && report.ratio>=0 && report.ratio<=1);
  assert.equal(report.marginLimit,0.05);
  assert.equal(report.mapLimit,0.03);
  assert(m && m.point.concat(m.marginPoint).every(Number.isFinite));
  const delta=m.point.map((x,i)=>x-m.marginPoint[i]);
  const height=delta.reduce((sum,x,i)=>sum+x*report.axis[i],0);
  assert(Math.abs(height-m.height)<1e-7);
  assert(Math.abs(Math.hypot(...delta.map((x,i)=>x-height*report.axis[i]))-m.depth)<1e-7);
  if (report.obstructions.length) {
    const xyz=report.obstructions;
    assert(xyz.some((_,i)=>i%3===0 && m.point.every((x,j)=>Math.abs(xyz[i+j]-x)<1e-5)));
  }
  console.log(label, {depth:m.depth,sector:m.sector,area:report.undercutArea,
    ratio:report.ratio,samples:report.obstructions.length/3,region:report.regionFaces,
    deviation:report.surfaceDeviation});
}
console.log('FDI 26',real?'local PLY':'synthetic',patch.triangleCount,margin.pointCount);
const before=await check(axis);
inspect('Initial',before);
assert(before.obstructions.length && before.overhang.depth > 0.05);
assert(before.depths.some(d=>d>before.mapLimit));
assert(before.depths.some(d=>d<0));
await call('set_axis',{axis});
await assert.rejects(design(),/就位检查未通过/);
await assert.rejects(call('analyze_axis',{axis,points:new Float32Array(9)}));
const shifted=points.map((v,i)=>v+(i%3===2 ? 20 : 0));
await assert.rejects(call('analyze_axis',{axis,points:shifted}));
await assert.rejects(check([0,0,0]));
await assert.rejects(call('optimize_axis',{axis,points,maxTiltDeg:91}));
const unconstrained=await call('optimize_axis',{axis,maxTiltDeg:15});
inspect('Mesh only, reassessed on preparation',await check(unconstrained.axis));

if (real && process.env.AIBO_BASELINE) {
  const base = process.env.AIBO_BASELINE;
  const old = await import(pathToFileURL(resolve(base,'aier_core.js')).href);
  await old.default({module_or_path:readFileSync(resolve(base,'aier_core_bg.wasm'))});
  const scan=old.open_mesh(readFileSync(process.env.AIBO_UPPER),'ply');
  const sub=scan.extract_patch(scan.patch_faces(...seed,9));
  assert.deepEqual(sub.positions(),patch.positions);
  const oldAxis=old.optimize_axis(sub,...axis,15);
  const oldTracer=old.make_margin_tracer(sub);
  const oldMargin=oldTracer.propose_margin(...seed,...vertical);
  assert.deepEqual(oldMargin.points(),points);
  console.log('Legacy full patch ratio',old.analyze_axis(sub,...axis).ratio,oldAxis[3]);
  inspect('Legacy axis, reassessed on preparation',await check(oldAxis.slice(0,3)));
  oldTracer.set_profile(0.02,0.2,0.2,60,-0.04,0.34);
  try {
    oldTracer.design_crown(Float64Array.from(points),tooth,.06,1,.5,.5,.08);
    console.log('Legacy design succeeded');
  } catch(e) {
    assert.match(String(e),/margin undercut/);
    console.log('Legacy final attempt',String(e).match(/margin undercut[^）]+/)[0]);
  }
}
console.time('Margin-aware search');
const optimized = await call('optimize_axis',{axis,points,maxTiltDeg:15});
console.timeEnd('Margin-aware search');
inspect('Margin-aware',optimized.after);
assert(optimized.tilt<=15.00001);
assert(optimized.after.overhang.depth<before.overhang.depth);
assert.equal(optimized.after.obstructions.length,0);
await assert.rejects(design(),/就位检查未通过/); // search alone must not change the working axis
const chosen = await call('set_axis',{axis:optimized.axis});
const after = await check(chosen);
assert(Math.abs(optimized.after.overhang.depth-after.overhang.depth)<1e-8);
assert.equal(after.regionFaces,before.regionFaces);
const result = await design();
assert(result.crownClosed);
assert(Math.hypot(...chosen.map((x,i)=>x-result.axis[i]))<1e-8);
const offset = Math.max(...result.marginPoints.map((x,i)=>Math.abs(x-points[i])));
console.log('Closed crown',result.crownTriangleCount,'max coordinate change (mm)',offset);
assert.equal(result.marginPoints.length,points.length);
assert.equal(offset,0);
if(real) {
  for(const radius of [8,10]) {
    const wider = await call('extract_component',{component:0,point:seed,radius});
    const same=await check(axis);
    console.log('Crop',radius,wider.triangleCount,same.regionFaces,same.overhang.depth);
    assert(Math.abs(same.overhang.depth-before.overhang.depth)<0.001);
  }
}
console.log('PASS preflight, marker coordinates, explicit direction, inner surface and crown');
