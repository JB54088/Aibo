// 任务 7 验收脚本：全牙列（上颌全部牙齿）模型 → 点选目标牙 → 只对选中的牙操作
// 模拟数据：fixtures/prepared-arch.stl
//   上颌 14 颗解剖牙冠 + 牙龈牙弓底座 + 16 号牙预备体（每个壳体为独立连通分片，共 15 片）。
// 验收点：
//   1) 上传全牙列模型后不自动对整牙列生成，而是提示在模型上点选目标牙；
//   2) 点选预备体 → 核心只提取该牙分片（95,744 三角形），边缘线/内表面/牙冠只在该分片上计算，
//      整牙列网格不被修改，牙冠落在选中牙位上；
//   3) 形态调整 / 局部雕刻 / 边缘线调整 + 重新生成都只作用于选中牙的牙冠；
//   4) 重新选择目标牙可清空并再次点选；更换牙位只换解剖模板。
import { chromium } from 'playwright-core';
import { EDGE, FIX, SHOTS, URL } from './config.mjs';
import { readFileSync } from 'node:fs';

const STL = `${FIX}/prepared-arch.stl`;
const META = JSON.parse(
  readFileSync(`${FIX}/prepared-arch.meta.json`, 'utf8')
);

const browser = await chromium.launch({
  executablePath: EDGE,
  headless: true,
  args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--no-sandbox'],
});

function near(a, b, tol) {
  return Math.abs(a - b) <= tol;
}
function inside(point, bounds, margin) {
  return [0, 1, 2].every(
    (i) => point[i] >= bounds[i] - margin && point[i] <= bounds[i + 3] + margin
  );
}
function boundsInside(b, outer, margin) {
  return [0, 1, 2].every((i) => b[i] >= outer[i] - margin) &&
    [3, 4, 5].every((i) => b[i] <= outer[i] + margin);
}

try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = [];
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(`console: ${m.text()}`);
  });

  const state = () => page.evaluate(() => window.__aierState());
  const waitDesignIdle = (toothCode, timeout = 180000) =>
    page.waitForFunction(
      (code) => {
        const s = window.__aierState();
        return !!s.design && !s.designBusy && s.designTooth === code;
      },
      toothCode,
      { timeout }
    );

  // 点击模型上的预备体顶面（由生成脚本写入 meta 的模型坐标 → 屏幕坐标）
  const clickPreparedTooth = async () => {
    const sp = await page.evaluate((p) => window.__aierViewport.modelScreenPoint(p), META.pickPoint);
    if (!sp) throw new Error('无法取得目标牙屏幕坐标');
    await page.mouse.move(sp[0], sp[1], { steps: 3 });
    await page.waitForTimeout(120);
    await page.mouse.click(sp[0], sp[1]);
    return sp;
  };

  // ------------------------------------------------------------------ A. 初始状态
  await page.goto(URL, { waitUntil: 'networkidle' });
  await page.waitForFunction(() => !!window.__aierState, null, { timeout: 15000 });
  await page.waitForTimeout(300);
  const initState = await state();

  // ------------------------------------------------------------------ B. 上传全牙列 STL
  const t0 = Date.now();
  await page.setInputFiles('[data-testid="file-input"]', STL);
  await page.waitForSelector('[data-testid="mesh-stats"]', { timeout: 60000 });
  const parseMs = Date.now() - t0;
  // 等待一段时间：不应自动识别边缘线或生成牙冠
  await page.waitForTimeout(2500);
  const sUpload = await state();
  const statTris = (await page.textContent('[data-testid="stat-triangles"]')) ?? '';
  const archPanelText = (await page.textContent('[data-testid="arch-panel"]')) ?? '';
  const stageText0 = (await page.textContent('[data-testid="stage-status"]')) ?? '';
  const noMarginStats = (await page.locator('[data-testid="margin-stats"]').count()) === 0;
  const noDesignStats = (await page.locator('[data-testid="design-stats"]').count()) === 0;
  const step0Active = await page.getAttribute('[data-testid="step-0"]', 'data-active');
  await page.screenshot({ path: `${SHOTS}/task7-01-arch-upload.png`, timeout: 60000 });

  // ------------------------------------------------------------------ C. 点选预备体 → 只对选中牙生成
  const pickScreen = await clickPreparedTooth();
  await page.waitForSelector('[data-testid="margin-stats"]', { timeout: 60000 });
  await waitDesignIdle(16);
  const pickMs = Date.now() - t0;
  await page.waitForTimeout(800);
  const sPicked = await state();
  const dPick = sPicked.design;
  const region = sPicked.toothRegion;
  const designToothDom = (await page.textContent('[data-testid="design-tooth"]')) ?? '';
  const regionTrisDom = (await page.textContent('[data-testid="tooth-region-tris"]')) ?? '';
  const step4Active = await page.getAttribute('[data-testid="step-4"]', 'data-active');
  const statTrisAfter = (await page.textContent('[data-testid="stat-triangles"]')) ?? '';
  const marginPts = sPicked.marginPoints;
  const marginLocalized =
    marginPts.length > 0 &&
    Array.from({ length: marginPts.length / 3 }, (_, i) => [
      marginPts[i * 3],
      marginPts[i * 3 + 1],
      marginPts[i * 3 + 2],
    ]).every((p) => inside(p, region.bounds, 6));
  await page.screenshot({ path: `${SHOTS}/task7-02-arch-picked.png`, timeout: 60000 });

  // ------------------------------------------------------------------ D. 牙冠调整只作用于选中牙
  // D1. 形态参数：高度 1.12 → 只重装配该牙牙冠，整牙列网格不变
  const zmax0 = dPick.crownBounds[5];
  const scale0 = dPick.placement.scale;
  const regionBounds0 = [...region.bounds];
  await page.fill('[data-testid="shape-height"]', '1.12');
  await page.click('[data-testid="shape-apply"]');
  await page.waitForFunction(
    () => {
      const s = window.__aierState();
      return !s.shapeBusy && Math.abs(s.shape.height - 1.12) < 1e-9 && !!s.design;
    },
    null,
    { timeout: 180000 }
  );
  await page.waitForTimeout(600);
  const sShape = await state();
  const dShape = sShape.design;
  // 恢复默认形态
  await page.click('[data-testid="shape-reset"]');
  await page.waitForFunction(
    () => {
      const s = window.__aierState();
      return !s.shapeBusy && Math.abs(s.shape.height - 1) < 1e-9 && !!s.design;
    },
    null,
    { timeout: 180000 }
  );
  await page.waitForTimeout(600);
  const sShapeReset = await state();

  // D2. 局部雕刻：一笔形变 + 撤销/重置，仍只作用于选中牙牙冠
  await page.click('[data-testid="sculpt-toggle"]');
  await page.waitForTimeout(250);
  const spTop = await page.evaluate(() => ({
    pt: window.__aierViewport.crownExtremeScreenPoint([0, 0, 1]),
    top: window.__aierViewport.crownExtremePoint([0, 0, 1]),
  }));
  await page.mouse.move(spTop.pt[0], spTop.pt[1], { steps: 4 });
  await page.waitForTimeout(200);
  await page.mouse.down();
  await page.mouse.move(spTop.pt[0], spTop.pt[1] + 35, { steps: 8 });
  await page.mouse.up();
  await page.waitForFunction(
    () => {
      const s = window.__aierState();
      return s.sculptSteps === 1 && !s.sculptBusy;
    },
    null,
    { timeout: 60000 }
  );
  await page.waitForTimeout(400);
  const sSculpt = await state();
  await page.screenshot({ path: `${SHOTS}/task7-03-arch-sculpt.png`, timeout: 60000 });
  await page.click('[data-testid="sculpt-toggle"]');
  await page.waitForTimeout(200);
  await page.click('[data-testid="sculpt-reset"]');
  await page.waitForFunction(
    () => {
      const s = window.__aierState();
      return s.sculptSteps === 0 && !s.sculptBusy;
    },
    null,
    { timeout: 60000 }
  );
  await page.waitForTimeout(300);
  const sSculptReset = await state();

  // D3. 边缘线调整：拖动选中牙控制点 → 牙冠失效 → 重新生成（follow 路径）
  const lenBefore = sSculptReset.lengthMm;
  await page.click('[data-testid="toggle-margin"]');
  await page.waitForTimeout(300);
  // 取靠近牙面中心的可见控制点（牙面正对相机，拖动稳定）
  const handles = await page.evaluate(() => window.__aierViewport.visibleHandleScreenPositions());
  const center = await page.evaluate((p) => window.__aierViewport.modelScreenPoint(p), META.pickPoint);
  const front = handles
    .map((h, i) => ({ i, x: h[0], y: h[1], d: Math.hypot(h[0] - center[0], h[1] - center[1]) }))
    .sort((a, b) => a.d - b.d)[0];
  await page.mouse.move(front.x, front.y);
  await page.mouse.down();
  await page.mouse.move(front.x + 6, front.y + 3, { steps: 6 });
  await page.mouse.up();
  await page.waitForTimeout(450);
  const sDragged = await state();
  const statsAfterDrag = await page.locator('[data-testid="design-stats"]').count();
  await page.click('[data-testid="design-btn"]');
  await page.waitForSelector('[data-testid="design-stats"]', { timeout: 180000 });
  await waitDesignIdle(16);
  await page.waitForTimeout(600);
  const sRegen = await state();
  const marginLocalizedRegen = Array.from(
    { length: sRegen.marginPoints.length / 3 },
    (_, i) => [
      sRegen.marginPoints[i * 3],
      sRegen.marginPoints[i * 3 + 1],
      sRegen.marginPoints[i * 3 + 2],
    ]
  ).every((p) => inside(p, region.bounds, 6));
  await page.screenshot({ path: `${SHOTS}/task7-04-arch-margin.png`, timeout: 60000 });

  // ------------------------------------------------------------------ E. 更换牙位（只换解剖模板）
  await page.click('[data-testid="tooth-26"]');
  await waitDesignIdle(26);
  await page.waitForTimeout(600);
  const sTooth26 = await state();
  const dTooth26 = sTooth26.design;
  await page.click('[data-testid="tooth-16"]');
  await waitDesignIdle(16);
  await page.waitForTimeout(500);
  const sTooth16 = await state();

  // ------------------------------------------------------------------ F. 重新选择目标牙
  await page.click('[data-testid="pick-target"]');
  await page.waitForTimeout(400);
  const sRepick = await state();
  const repickHint = (await page.textContent('[data-testid="pick-hint"]')) ?? '';
  await page.screenshot({ path: `${SHOTS}/task7-05-arch-repick.png`, timeout: 60000 });
  await clickPreparedTooth();
  await waitDesignIdle(16);
  await page.waitForTimeout(700);
  const sPicked2 = await state();

  const checks = [
    ['初始默认 16 号牙且未上传（无全牙列面板）', initState.tooth === 16 && initState.multiTooth === false && initState.meshStats === null, `tooth=${initState.tooth}`],
    ['上传全牙列 STL（312,096 三角形 / 15 个分片）', sUpload.multiTooth === true && sUpload.componentCount === 15 && statTris === '312,096' && archPanelText.includes('15 个'), `components=${sUpload.componentCount}, tris=${statTris}, parse=${parseMs}ms`],
    ['全牙列上传后不自动生成整牙列：等待点选目标牙', sUpload.design === null && sUpload.designBusy === false && sUpload.awaitingPick === true && sUpload.marginPoints.length === 0 && noMarginStats && noDesignStats && sUpload.activeStep === 0 && step0Active === 'true', `design=${!!sUpload.design}, awaiting=${sUpload.awaitingPick}, step=${sUpload.activeStep}`],
    ['界面提示在右侧模型上点击目标牙（步骤条停在「选择牙位」）', stageText0.includes('全牙列模型') && stageText0.includes('点击') && archPanelText.includes('预备体'), stageText0],

    ['点击预备体后只提取该牙分片（95,744 三角形，非整牙列）', !!region && region.triangleCount === 95744 && region.vertexCount === 47874 && regionTrisDom === '95,744' && sPicked.awaitingPick === false && sPicked.pickBusy === false, JSON.stringify(region && { tris: region.triangleCount, verts: region.vertexCount })],
    ['目标牙分片为单颗牙尺寸（约 11×11×11 mm）', region && region.bounds[3] - region.bounds[0] < 16 && region.bounds[4] - region.bounds[1] < 16 && region.bounds[5] - region.bounds[2] < 14 && region.bounds[3] - region.bounds[0] > 8, JSON.stringify(region && region.bounds.map((v) => +v.toFixed(2)))],
    ['点选后自动识别选中牙边缘线并自动生成牙冠（16 号牙）', !!dPick && sPicked.designTooth === 16 && designToothDom === '16 号牙' && sPicked.pointCount > 100 && sPicked.lengthMm > 16 && sPicked.lengthMm < 32, `pts=${sPicked.pointCount}, len=${sPicked.lengthMm.toFixed(2)}mm, pick→design=${pickMs - parseMs}ms`],
    ['边缘线只落在选中牙上（全部采样点位于目标牙分片附近）', marginLocalized, `pts=${sPicked.pointCount}, region=[${region.bounds.map((v) => v.toFixed(1))}]`],
    ['选中牙牙冠水密达标且只位于该牙位（包络在目标牙附近）', dPick.crownClosed === true && dPick.minThicknessMm >= 0.079 && dPick.innerTriangleCount > 10000 && dPick.crownTriangleCount > 10000 && boundsInside(dPick.crownBounds, region.bounds, 4) && step4Active === 'true', `inner=${dPick.innerTriangleCount}, crown=${dPick.crownTriangleCount}, minT=${dPick.minThicknessMm.toFixed(3)}, bounds=${dPick.crownBounds.map((v) => v.toFixed(2))}`],
    ['整牙列网格未被改动（仅叠加选中牙的牙冠）', statTrisAfter === '312,096' && sameCount(sPicked.meshStats, sUpload.meshStats), `tris=${statTrisAfter}`],

    ['形态调整只重装配选中牙牙冠（高度 1.12 → 缩放/轮廓变化、仍水密）', dShape.crownClosed === true && dShape.minThicknessMm >= 0.079 && Math.abs(dShape.placement.scale[2] - scale0[2]) > 0.05 && Math.abs(dShape.crownBounds[5] - zmax0) > 0.05 && near(dShape.placement.origin[0], dPick.placement.origin[0], 1e-6) && near(dShape.placement.origin[1], dPick.placement.origin[1], 1e-6), `z ${zmax0.toFixed(3)} → ${dShape.crownBounds[5].toFixed(3)}, scaleZ ${scale0[2].toFixed(3)} → ${dShape.placement.scale[2].toFixed(3)}`],
    ['恢复默认形态后回到初始牙冠', near(sShapeReset.design.crownBounds[5], zmax0, 0.03) && sShapeReset.toothRegion.bounds.every((v, i) => near(v, regionBounds0[i], 1e-6)), `z=${sShapeReset.design.crownBounds[5].toFixed(3)} vs ${zmax0.toFixed(3)}`],

    ['局部雕刻只形变选中牙牙冠（咬合面顶点下移、水密达标）', sSculpt.sculptSteps === 1 && sSculpt.design.crownClosed === true && sSculpt.design.minThicknessMm >= 0.079 && sSculpt.design.crownBounds[5] < zmax0 - 0.05 && sSculpt.design.crownTriangleCount === dPick.crownTriangleCount, `zmax ${zmax0.toFixed(3)} → ${sSculpt.design.crownBounds[5].toFixed(3)}`],
    ['重置雕刻恢复到装配外表面', sSculptReset.sculptSteps === 0 && near(sSculptReset.design.crownBounds[5], zmax0, 0.03), `zmax=${sSculptReset.design.crownBounds[5].toFixed(3)}`],

    ['拖动选中牙边缘线控制点 → 原牙冠失效（需重新生成）', sDragged.design === null && sDragged.designTooth === null && statsAfterDrag === 0 && sDragged.activeStep === 3 && Math.abs(sDragged.lengthMm - lenBefore) > 0.05 && sDragged.toothRegion.triangleCount === 95744, `len ${lenBefore.toFixed(2)} → ${sDragged.lengthMm.toFixed(2)}, step=${sDragged.activeStep}`],
    ['重新生成仍只作用于选中牙（follow 路径、边缘线仍在目标牙上）', !!sRegen.design && sRegen.designTooth === 16 && sRegen.design.crownClosed === true && sRegen.design.minThicknessMm >= 0.079 && marginLocalizedRegen && boundsInside(sRegen.design.crownBounds, region.bounds, 4), `crown tris=${sRegen.design?.crownTriangleCount}, status=${sRegen.designStatus}`],

    ['更换牙位 16 → 26 只更换解剖模板（仍在同一颗选中牙上）', sTooth26.designTooth === 26 && dTooth26.crownClosed === true && sTooth26.toothRegion.triangleCount === 95744 && near(dTooth26.placement.origin[0], sRegen.design.placement.origin[0], 1e-6) && near(dTooth26.placement.origin[2], sRegen.design.placement.origin[2], 1e-6) && sTooth26.design.crownTriangleCount !== dPick.crownTriangleCount, `tooth=${sTooth26.designTooth}, origin=${dTooth26.placement.origin.map((v) => v.toFixed(2))}, tris ${dPick.crownTriangleCount}→${dTooth26.crownTriangleCount}`],
    ['切回 16 号牙恢复原解剖形态（与当前选中牙上 16 号牙的设计一致）', sTooth16.designTooth === 16 && sTooth16.design.crownClosed === true && near(sTooth16.design.crownBounds[5], sRegen.design.crownBounds[5], 0.03) && sTooth16.design.crownTriangleCount === sRegen.design.crownTriangleCount && sTooth16.toothRegion.triangleCount === 95744, `zmax=${sTooth16.design.crownBounds[5].toFixed(3)} vs ${sRegen.design.crownBounds[5].toFixed(3)}, tris=${sTooth16.design.crownTriangleCount} vs ${sRegen.design.crownTriangleCount}`],

    ['重新选择目标牙：清空设计并回到等待点选', sRepick.design === null && sRepick.toothRegion === null && sRepick.awaitingPick === true && sRepick.marginPoints.length === 0 && sRepick.activeStep === 0 && repickHint.includes('预备体'), `step=${sRepick.activeStep}, hint=${repickHint.slice(0, 20)}`],
    ['再次点选预备体：重新只对该牙生成牙冠', !!sPicked2.design && sPicked2.designTooth === 16 && sPicked2.toothRegion.triangleCount === 95744 && sPicked2.design.crownClosed === true && sPicked2.awaitingPick === false && near(sPicked2.design.crownBounds[5], zmax0, 0.05), `zmax=${sPicked2.design?.crownBounds[5].toFixed(3)}`],
    ['无 JS 错误', errors.length === 0, errors.join(' | ')],
  ];

  console.log(
    `timing: parse ${parseMs} ms | pick→crown ${pickMs - parseMs} ms | pick screen point ${pickScreen.map((v) => v.toFixed(0))}`
  );
  let ok = true;
  for (const [name, pass, detail] of checks) {
    console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}${pass ? '' : ' -> ' + detail}`);
    if (!pass) ok = false;
  }
  console.log(ok ? 'ALL PASS' : 'FAILED');
  process.exitCode = ok ? 0 : 1;
} finally {
  await browser.close();
}

function sameCount(a, b) {
  // 只比较上传时固定的网格统计（若状态里未暴露 meshStats 则视为相同）
  if (!a || !b) return true;
  return JSON.stringify(a) === JSON.stringify(b);
}
