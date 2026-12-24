// 视频同款流程实测：照「先临三维」视频（fe9cb30c…mp4）的操作顺序，
// 用真实鼠标/文件上传走一遍「上传全牙列（PLY）→ 点选 16 号预备体 → 边缘线编辑 → 重新生成 →
// 形态调整 → 局部雕刻 → 导出 → 直接编辑已有牙冠（OBJ 变换/笔刷/平滑/撤销/导出）→
// 多壳体 PLY 点选单颗牙冠直接编辑」，并在每步截图（artifacts/screenshots/video-*.png）供与视频对照。
import { chromium } from 'playwright-core';
import { EDGE, FIX, SHOTS, URL } from './config.mjs';
import { readFileSync } from 'node:fs';

const META = JSON.parse(readFileSync(`${FIX}/prepared-arch.meta.json`, 'utf8'));

const near = (a, b, tol) => Math.abs(a - b) <= tol;
const arrNear = (a, b, tol) =>
  Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((v, i) => near(v, b[i], tol));
const insideBounds = (point, b, margin) =>
  [0, 1, 2].every((i) => point[i] >= b[i] - margin && point[i] <= b[i + 3] + margin);

function parseBinaryStl(buf) {
  if (buf.length < 84) throw new Error('stl 长度不足');
  const triangles = buf.readUInt32LE(80);
  if (buf.length !== 84 + triangles * 50) throw new Error(`stl 长度 ${buf.length} 与三角形数 ${triangles} 不符`);
  return { triangles, bytes: buf.length };
}

const browser = await chromium.launch({
  executablePath: EDGE,
  headless: true,
  args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--no-sandbox'],
});

try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = [];
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(`console: ${m.text()}`);
  });

  const checks = [];
  const check = (name, pass, detail = '') => checks.push([name, !!pass, detail]);
  const state = () => page.evaluate(() => window.__aierState());
  const waitState = (fn, arg, timeout = 180000) => page.waitForFunction(fn, arg, { timeout });
  const shot = (name) => page.screenshot({ path: `${SHOTS}/${name}.png`, timeout: 60000 });
  const downloadBytes = async (testid) => {
    const [dl] = await Promise.all([
      page.waitForEvent('download', { timeout: 30000 }),
      page.click(`[data-testid="${testid}"]`),
    ]);
    const path = await dl.path();
    await waitState(() => !window.__aierState().exportBusy, null, 15000).catch(() => {});
    return { name: dl.suggestedFilename(), bytes: readFileSync(path) };
  };

  await page.goto(URL, { waitUntil: 'networkidle' });
  await page.waitForFunction(() => !!window.__aierState, null, { timeout: 15000 });
  await page.waitForTimeout(300);

  // ------------------------------------------------------------------ A. 视频：导入全牙列扫描（PLY）
  await page.setInputFiles('[data-testid="file-input"]', `${FIX}/prepared-arch.ply`);
  await waitState(() => {
    const s = window.__aierState();
    return s.fileFormat === 'ply' && !s.busy && s.meshStats && s.meshStats.triangleCount === 312096 && s.awaitingPick === true;
  }, null, 120000);
  await page.waitForTimeout(500);
  const sArch = await state();
  await shot('video-01-arch-ply-loaded');
  check(
    '① 上传 PLY 全牙列（312,096 三角形 / 15 壳体），停在点选目标牙',
    sArch.fileFormat === 'ply' && sArch.meshStats.triangleCount === 312096 && sArch.componentCount === 15 && sArch.awaitingPick === true,
    `fmt=${sArch.fileFormat}, tris=${sArch.meshStats.triangleCount}, comp=${sArch.componentCount}`
  );

  // ------------------------------------------------------------------ B. 视频：点选 16 号预备体 → 边缘线 + 牙冠
  const pickScreen = await page.evaluate((p) => window.__aierViewport.modelScreenPoint(p), META.pickPoint);
  await page.mouse.move(pickScreen[0], pickScreen[1], { steps: 3 });
  await page.mouse.down();
  await page.mouse.up();
  await waitState(() => {
    const s = window.__aierState();
    return !!s.design && !s.designBusy && s.designTooth === 16 && !s.marginBusy && !s.pickBusy;
  }, null, 180000);
  await page.waitForTimeout(600);
  const sCrown = await state();
  const dCrown = sCrown.design;
  await shot('video-02-arch-crown-generated');
  check(
    '② 点选 16 号预备体：自动识别边缘线并只对该牙生成牙冠（水密、位于该牙位）',
    !!dCrown &&
      sCrown.designTooth === 16 &&
      dCrown.crownClosed === true &&
      dCrown.minThicknessMm >= 0.079 &&
      sCrown.pointCount > 100 &&
      sCrown.toothRegion.triangleCount === 95744 &&
      sCrown.meshStats.triangleCount === 312096,
    `pts=${sCrown.pointCount}, crown=${dCrown?.crownTriangleCount}, closed=${dCrown?.crownClosed}, minT=${dCrown?.minThicknessMm?.toFixed(3)}, 全牙列=${sCrown.meshStats.triangleCount}`
  );

  // ------------------------------------------------------------------ C. 视频：边缘线编辑（显示曲线/控制点 → 拖点 → 重新生成）
  await page.click('[data-testid="toggle-margin"]');
  await waitState(() => window.__aierState().marginEditMode === true, null, 5000);
  await page.waitForTimeout(400);
  const lenBefore = sCrown.lengthMm;
  const handles = await page.evaluate(() => window.__aierViewport.visibleHandleScreenPositions());
  const center = await page.evaluate((p) => window.__aierViewport.modelScreenPoint(p), META.pickPoint);
  const front = handles
    .map((h, i) => ({ i, x: h[0], y: h[1], d: Math.hypot(h[0] - center[0], h[1] - center[1]) }))
    .sort((a, b) => a.d - b.d)[0];
  await page.mouse.move(front.x, front.y);
  await page.waitForTimeout(150);
  await shot('video-03-margin-handles');
  await page.mouse.down();
  await page.mouse.move(front.x + 7, front.y + 4, { steps: 6 });
  await page.mouse.up();
  await waitState(() => window.__aierState().design === null && !window.__aierState().marginBusy, null, 15000);
  await page.waitForTimeout(300);
  const sDragged = await state();
  await page.click('[data-testid="design-btn"]');
  await waitState(() => {
    const s = window.__aierState();
    return !!s.design && !s.designBusy && s.designTooth === 16;
  }, null, 180000);
  await page.waitForTimeout(600);
  const sRegen = await state();
  await shot('video-04-margin-regenerated');
  check(
    '③ 边缘线控制点可见且可拖动；拖动后牙冠失效，重新生成仍只作用于该牙（水密）',
    sDragged.marginEditMode === true &&
      handles.length > 0 &&
      sDragged.design === null &&
      Math.abs(sDragged.lengthMm - lenBefore) > 0.05 &&
      !!sRegen.design &&
      sRegen.design.crownClosed === true &&
      sRegen.design.minThicknessMm >= 0.079 &&
      sRegen.meshStats.triangleCount === 312096,
    `handles=${handles.length}, len ${lenBefore.toFixed(2)} → ${sDragged.lengthMm.toFixed(2)}, regen crown=${sRegen.design?.crownTriangleCount}`
  );
  await page.click('[data-testid="toggle-margin"]');
  await waitState(() => window.__aierState().marginEditMode === false, null, 5000);

  // ------------------------------------------------------------------ D. 视频：形态调整（局部变形前的轮廓）
  const z0 = sRegen.design.crownBounds[5];
  await page.fill('[data-testid="shape-height"]', '1.06');
  await waitState(() => window.__aierState().shapeDraft.height === 1.06, null, 5000);
  await page.click('[data-testid="shape-apply"]');
  await waitState((z) => {
    const s = window.__aierState();
    return !s.shapeBusy && Math.abs(s.shape.height - 1.06) < 1e-9 && !!s.design && s.design.crownBounds[5] < z - 0.02;
  }, z0, 180000);
  await page.waitForTimeout(600);
  const sShape = await state();
  await shot('video-05-shape-adjusted');
  await page.click('[data-testid="shape-reset"]');
  await waitState((z) => {
    const s = window.__aierState();
    return !s.shapeBusy && Math.abs(s.shape.height - 1) < 1e-9 && !!s.design && Math.abs(s.design.crownBounds[5] - z) < 0.03;
  }, z0, 180000);
  await page.waitForTimeout(400);
  check(
    '④ 形态调整（牙尖高度 1.06）重装配该牙牙冠：顶面降低且仍水密；恢复默认还原',
    sShape.design.crownClosed === true &&
      sShape.design.minThicknessMm >= 0.079 &&
      sShape.design.crownBounds[5] < z0 - 0.02 &&
      sShape.meshStats.triangleCount === 312096,
    `zmax ${z0.toFixed(3)} → ${sShape.design.crownBounds[5].toFixed(3)}`
  );

  // ------------------------------------------------------------------ E. 视频：局部雕刻（笔刷形变）
  await page.click('[data-testid="sculpt-toggle"]');
  await waitState(() => window.__aierState().sculptMode === true, null, 10000);
  await page.waitForTimeout(400);
  const spTop = await page.evaluate(() => window.__aierViewport.crownExtremeScreenPoint([0, 0, 1]));
  await page.mouse.move(spTop[0], spTop[1], { steps: 4 });
  await page.waitForTimeout(250);
  await page.mouse.down();
  await page.mouse.move(spTop[0], spTop[1] + 32, { steps: 8 });
  await page.waitForTimeout(200);
  await page.mouse.up();
  await waitState(() => {
    const s = window.__aierState();
    return !s.sculptBusy && s.sculptSteps === 1;
  }, null, 60000);
  await page.waitForTimeout(400);
  const sSculpt = await state();
  await shot('video-06-crown-sculpted');
  check(
    '⑤ 局部雕刻笔刷：拖动真实改变选中牙牙冠顶面（包围盒变化、拓扑不变、记 1 笔）',
    sSculpt.sculptSteps === 1 &&
      sSculpt.design.crownClosed === true &&
      sSculpt.design.crownTriangleCount === sRegen.design.crownTriangleCount &&
      sSculpt.design.crownBounds[5] < z0 - 0.02 &&
      sSculpt.meshStats.triangleCount === 312096,
    `zmax ${z0.toFixed(3)} → ${sSculpt.design.crownBounds[5].toFixed(3)}, steps=${sSculpt.sculptSteps}`
  );
  await page.click('[data-testid="sculpt-undo"]');
  await waitState(() => {
    const s = window.__aierState();
    return !s.sculptBusy && s.sculptSteps === 0;
  }, null, 15000);
  await page.click('[data-testid="sculpt-toggle"]');
  await waitState(() => window.__aierState().sculptMode === false, null, 5000);

  // ------------------------------------------------------------------ F. 视频：保存/导出牙冠
  const stl = await downloadBytes('export-stl');
  const stlInfo = parseBinaryStl(stl.bytes);
  check(
    '⑥ 导出当前牙冠 STL：二进制结构与牙冠三角形数一致',
    stlInfo.triangles === sRegen.design.crownTriangleCount,
    `${stl.name}, ${stlInfo.triangles} tris, ${stlInfo.bytes} B`
  );

  // ------------------------------------------------------------------ G. 直接编辑已有牙冠（OBJ）——视频「形态编辑」单冠场景
  await page.click('[data-testid="import-mode-crown"]');
  await waitState(() => window.__aierState().importMode === 'crown', null, 10000);
  await page.waitForTimeout(300);
  const toothPanelCount = await page.locator('[data-testid="tooth-panel"]').count();
  await page.setInputFiles('[data-testid="file-input"]', `${FIX}/crown-16.obj`);
  await waitState(() => {
    const s = window.__aierState();
    return s.fileFormat === 'obj' && !s.busy && !!s.editCrown && !s.editBusy;
  }, null, 60000);
  await page.waitForTimeout(500);
  const sOpen = await state();
  const e0 = sOpen.editCrown;
  const b0 = e0.bounds;
  const c0 = e0.checksum;
  // 编辑面板是否在首屏可见（像视频右侧工具面板那样无需滚动）
  const editPanelBox = await page.locator('[data-testid="edit-panel"]').boundingBox();
  await shot('video-07-crown-edit-open');
  check(
    '⑦ 直接编辑导入已有牙冠 OBJ（74,234 三角形 / 37,119 顶点，水密）：隐藏牙位面板，编辑面板首屏可见',
    e0.triangleCount === 74234 &&
      e0.vertexCount === 37119 &&
      e0.closed === true &&
      sOpen.activeStep === 4 &&
      toothPanelCount === 0 &&
      !!editPanelBox &&
      editPanelBox.y < 500 &&
      editPanelBox.y + 200 < 900,
    `tris=${e0.triangleCount}, panelY=${editPanelBox?.y?.toFixed(0)}, panelH=${editPanelBox?.height?.toFixed(0)}`
  );

  // G1. 变换预览 → 应用写入 → 撤销
  await page.fill('[data-testid="transform-tx"]', '0.5');
  await waitState(() => window.__aierState().transform.tx === 0.5, null, 5000);
  await page.waitForTimeout(250);
  const sPreview = await state();
  await page.click('[data-testid="transform-apply"]');
  await waitState((arg) => {
    const s = window.__aierState();
    return !s.editBusy && !s.transformBusy && Math.abs(s.editCrown.bounds[0] - arg.b0[0] - 0.5) < 1e-3 && s.sculptSteps === 1;
  }, { b0 }, 30000);
  await page.waitForTimeout(300);
  const sMoved = await state();
  await shot('video-08-crown-transformed');
  check(
    '⑧ 变换数值仅预览（网格不动）；「应用变换并写入网格」后顶点真实平移 0.5 mm',
    arrNear(sPreview.editCrown.bounds, b0, 1e-9) &&
      near(sMoved.editCrown.bounds[0] - b0[0], 0.5, 1e-3) &&
      near(sMoved.editCrown.bounds[3] - b0[3], 0.5, 1e-3) &&
      sMoved.editCrown.triangleCount === 74234,
    `dx=${(sMoved.editCrown.bounds[0] - b0[0]).toFixed(4)}`
  );
  await page.click('[data-testid="sculpt-undo"]');
  await waitState(() => {
    const s = window.__aierState();
    return !s.sculptBusy && s.sculptSteps === 0;
  }, null, 15000);
  const sUndoMove = await state();
  check(
    '⑨ 撤销变换：顶点与包围盒精确恢复',
    arrNear(sUndoMove.editCrown.bounds, b0, 1e-5) && near(sUndoMove.editCrown.checksum, c0, 1e-2),
    `Δchecksum=${(sUndoMove.editCrown.checksum - c0).toExponential(2)}`
  );

  // G2. 拖动形变笔刷 + 撤销
  await page.click('[data-testid="sculpt-toggle"]');
  await waitState(() => window.__aierState().sculptMode === true, null, 10000);
  await page.waitForTimeout(350);
  const top2 = await page.evaluate(() => window.__aierViewport.crownExtremeScreenPoint([0, 0, 1]));
  await page.mouse.move(top2[0], top2[1], { steps: 4 });
  await page.waitForTimeout(200);
  await page.mouse.down();
  await page.mouse.move(top2[0], top2[1] + 20, { steps: 8 });
  await page.waitForTimeout(200);
  await page.mouse.up();
  await waitState(() => {
    const s = window.__aierState();
    return !s.sculptBusy && s.sculptSteps === 1 && s.editCanUndo === true;
  }, null, 30000);
  await page.waitForTimeout(350);
  const sDrag = await state();
  await shot('video-09-crown-sculpted');
  check(
    '⑩ 拖动笔刷真实改变牙冠顶点（顶面被按下、拓扑不变、记 1 笔）',
    Math.abs(sDrag.editCrown.checksum - c0) > 1 &&
      sDrag.editCrown.bounds[5] < b0[5] - 0.004 &&
      sDrag.editCrown.triangleCount === 74234 &&
      sDrag.editCrown.vertexCount === 37119 &&
      sDrag.editCrown.closed === true,
    `zmax ${b0[5].toFixed(3)} → ${sDrag.editCrown.bounds[5].toFixed(3)}, Δchecksum=${(sDrag.editCrown.checksum - c0).toFixed(1)}`
  );
  await page.click('[data-testid="sculpt-undo"]');
  await waitState(() => {
    const s = window.__aierState();
    return !s.sculptBusy && s.sculptSteps === 0;
  }, null, 15000);

  // G3. 平滑笔刷 + 撤销 + 重置
  await page.click('[data-testid="brush-smooth"]');
  await waitState(() => window.__aierState().brushKind === 'smooth', null, 5000);
  await page.mouse.move(top2[0], top2[1] + 8, { steps: 4 });
  await page.waitForTimeout(250);
  await page.mouse.down();
  await page.mouse.move(top2[0] + 10, top2[1] + 10, { steps: 8 });
  await page.waitForTimeout(200);
  await page.mouse.up();
  await waitState(() => {
    const s = window.__aierState();
    return !s.sculptBusy && s.sculptSteps === 1 && s.editCanUndo === true;
  }, null, 30000);
  const sSmooth = await state();
  check(
    '⑪ 平滑笔刷抹平局部网格（顶点变化、拓扑与顶点数不变）',
    Math.abs(sSmooth.editCrown.checksum - c0) > 0.01 &&
      sSmooth.editCrown.triangleCount === 74234 &&
      sSmooth.editCrown.vertexCount === 37119 &&
      sSmooth.editCrown.closed === true,
    `Δchecksum=${(sSmooth.editCrown.checksum - c0).toFixed(2)}`
  );
  await page.click('[data-testid="sculpt-reset"]');
  await waitState(() => {
    const s = window.__aierState();
    return !s.sculptBusy && s.sculptSteps === 0 && !s.editCanUndo;
  }, null, 15000);
  const sReset = await state();
  await page.click('[data-testid="sculpt-toggle"]');
  await waitState(() => window.__aierState().sculptMode === false, null, 5000);
  await page.waitForTimeout(300);
  check(
    '⑫ 重置为导入状态：顶点、包围盒与撤销栈清空',
    arrNear(sReset.editCrown.bounds, b0, 1e-5) && near(sReset.editCrown.checksum, c0, 1e-2),
    `Δchecksum=${(sReset.editCrown.checksum - c0).toExponential(2)}`
  );

  // G4. 编辑后导出 OBJ / PLY
  const obj = await downloadBytes('export-obj');
  const ply = await downloadBytes('export-ply');
  const objText = obj.bytes.toString('utf8');
  const objV = (objText.match(/^v /gm) || []).length;
  const objF = (objText.match(/^f /gm) || []).length;
  const plyHead = ply.bytes.subarray(0, ply.bytes.indexOf('end_header')).toString('latin1');
  check(
    '⑬ 导出 STL / PLY / OBJ 三种格式：顶点与面数一致',
    objV === 37119 && objF === 74234 && /element vertex 37119/.test(plyHead) && /element face 74234/.test(plyHead),
    `obj v=${objV} f=${objF}, ply=${ply.bytes.length} B`
  );

  // ------------------------------------------------------------------ H. 多壳体 PLY 直接编辑：点选单颗牙冠
  await page.setInputFiles('[data-testid="file-input"]', `${FIX}/prepared-arch.ply`);
  await waitState(() => {
    const s = window.__aierState();
    return s.fileFormat === 'ply' && !s.busy && s.meshStats && s.meshStats.triangleCount === 312096 && s.awaitingPick === true;
  }, null, 120000);
  await page.waitForTimeout(400);
  const pick17 = await page.evaluate((p) => window.__aierViewport.modelScreenPoint(p), META.crown17Point);
  await page.mouse.move(pick17[0], pick17[1], { steps: 3 });
  await page.mouse.down();
  await page.mouse.up();
  await waitState(() => {
    const s = window.__aierState();
    return !s.busy && !s.editBusy && !!s.editCrown && s.editCrown.triangleCount === 17440;
  }, null, 60000);
  await page.waitForTimeout(500);
  const sPick17 = await state();
  await shot('video-10-arch-single-crown-edit');
  check(
    '⑭ 牙冠编辑模式上传 PLY 全牙列 → 点选 17 号牙只提取该单颗牙冠（17,440 三角形 / 8,801 顶点）并进入编辑',
    sPick17.editCrown.triangleCount === 17440 &&
      sPick17.editCrown.vertexCount === 8801 &&
      sPick17.editCrown.closed === false &&
      insideBounds(META.crown17Point, sPick17.editCrown.bounds, 0.5) &&
      sPick17.editCrown.bounds[3] - sPick17.editCrown.bounds[0] < 16 &&
      sPick17.editCrown.bounds[4] - sPick17.editCrown.bounds[1] < 16 &&
      sPick17.editCrown.bounds[5] - sPick17.editCrown.bounds[2] < 14 &&
      sPick17.awaitingPick === false &&
      sPick17.activeStep === 4,
    `tris=${sPick17.editCrown.triangleCount}, verts=${sPick17.editCrown.vertexCount}, bounds=${sPick17.editCrown.bounds.map((v) => v.toFixed(1))}`
  );

  check('无 JS 错误', errors.length === 0, errors.join(' | '));

  let ok = true;
  for (const [name, pass, detail] of checks) {
    console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}${pass ? ' -> ' + detail : ' -> ' + detail}`);
    if (!pass) ok = false;
  }
  console.log(ok ? 'ALL PASS' : 'FAILED');
  process.exitCode = ok ? 0 : 1;
} finally {
  await browser.close();
}
