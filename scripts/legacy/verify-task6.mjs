// 任务 6 验收脚本：视频同款工作流
// ① 先在牙位图（FDI）选择牙位 → ② 上传 STL → ③ 自动识别边缘线并生成内表面 + 牙冠（真实算法）
// → ④ 边缘线调整（显示/拖动控制点，失效后重新生成）→ ⑤ 牙冠调整：
//    形态参数（DentCraft anatomy 模板重建）、位置变换、局部雕刻（笔刷真实形变 + 撤销/重置）。
import { chromium } from 'playwright-core';
import { EDGE, FIX, SHOTS, URL } from './config.mjs';

const STL = `${FIX}/prepared-tooth.stl`;

const browser = await chromium.launch({
  executablePath: EDGE,
  headless: true,
  args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--no-sandbox'],
});

function near(a, b, tol) {
  return Math.abs(a - b) <= tol;
}
function sameArray(a, b, tol) {
  return a.length === b.length && a.every((v, i) => near(v, b[i], tol));
}
function width(b, axis) {
  return b[3 + axis] - b[axis];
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

  // ------------------------------------------------------------------ A. 先选牙位（未上传影像）
  await page.goto(URL, { waitUntil: 'networkidle' });
  await page.waitForFunction(() => !!window.__aierState, null, { timeout: 15000 });
  await page.waitForTimeout(300);

  const cellCount = await page.locator('.tooth-cell').count();
  const hasAllTeeth = await page.evaluate(() => {
    const codes = [];
    for (let q = 1; q <= 4; q++) for (let i = 1; i <= 8; i++) codes.push(q * 10 + i);
    return codes.every((c) => !!document.querySelector(`[data-testid="tooth-${c}"]`));
  });
  const initState = await state();
  const selected0 = await page.getAttribute('[data-testid="tooth-16"]', 'data-selected');
  const toothText0 = (await page.textContent('[data-testid="tooth-selected"]')) ?? '';
  const stepCount = await page.locator('[data-testid="steps"] .step').count();
  const stepsText0 = (await page.textContent('[data-testid="steps"]')) ?? '';
  const stepActive0 = await page.getAttribute('[data-testid="step-0"]', 'data-active');
  await page.screenshot({ path: `${SHOTS}/task6-01-tooth.png`, timeout: 60000 });

  // 选 26 号牙（左上第一磨牙）：选中态与状态同步
  await page.click('[data-testid="tooth-26"]');
  await page.waitForTimeout(150);
  const selected26 = await page.getAttribute('[data-testid="tooth-26"]', 'data-selected');
  const selected16After = await page.getAttribute('[data-testid="tooth-16"]', 'data-selected');
  const toothText26 = (await page.textContent('[data-testid="tooth-selected"]')) ?? '';
  const s26 = await state();
  // 回到 16 再上传（本脚本以 16 为初始牙位）
  await page.click('[data-testid="tooth-16"]');
  await page.waitForTimeout(150);
  const sBack = await state();
  // 点击牙位不应触发生成（尚未上传影像）
  const noDesignBeforeUpload = s26.design === null && sBack.design === null && sBack.designBusy === false;
  const sameMarginUnchanged = sBack.marginPoints.length === 0;

  // ------------------------------------------------------------------ B. 上传 STL → 自动生成 3D 模型
  const t0 = Date.now();
  await page.setInputFiles('[data-testid="file-input"]', STL);
  await page.waitForSelector('[data-testid="mesh-stats"]', { timeout: 15000 });
  await page.waitForSelector('[data-testid="margin-stats"]', { timeout: 60000 });
  const marginReadyMs = Date.now() - t0;
  // 不点击任何生成按钮：等待自动生成完成（真实算法）
  await page.waitForSelector('[data-testid="design-stats"]', { timeout: 180000 });
  await waitDesignIdle(16);
  const autoMs = Date.now() - t0;
  await page.waitForTimeout(1200);

  const sAuto = await state();
  const d16 = sAuto.design;
  const autoStep = sAuto.activeStep;
  const step4Active = await page.getAttribute('[data-testid="step-4"]', 'data-active');
  const designToothDom = (await page.textContent('[data-testid="design-tooth"]')) ?? '';
  const marginPointCount0 = sAuto.pointCount;
  const seed0 = sAuto.seed;
  const bounds16 = d16.crownBounds;
  const scale16 = d16.placement.scale;
  const innerTrisDom = (await page.textContent('[data-testid="design-inner-tris"]')) ?? '';
  const crownTrisDom = (await page.textContent('[data-testid="design-crown-tris"]')) ?? '';
  await page.screenshot({ path: `${SHOTS}/task6-02-auto.png`, timeout: 60000 });

  // ------------------------------------------------------------------ C. 换牙位 → 自动重新生成
  await page.click('[data-testid="tooth-26"]');
  // 立即进入自动重生成（不点设计面板按钮）
  await waitDesignIdle(26);
  await page.waitForTimeout(800);
  const sPre26 = await state();
  const d26 = sPre26.design;
  const bounds26 = d26.crownBounds;
  const scale26 = d26.placement.scale;
  const designToothDom26 = (await page.textContent('[data-testid="design-tooth"]')) ?? '';
  await page.screenshot({ path: `${SHOTS}/task6-03-tooth26.png`, timeout: 60000 });

  // 切回 16：自动重生成并恢复 16 的解剖形态
  await page.click('[data-testid="tooth-16"]');
  await waitDesignIdle(16);
  await page.waitForTimeout(800);
  const sBack16 = await state();
  const d16b = sBack16.design;

  // ------------------------------------------------------------------ D. 边缘线调整（牙冠生成后）
  const lenBefore = sBack16.lengthMm;
  await page.click('[data-testid="toggle-margin"]');
  await page.waitForTimeout(300);
  const sEdit = await state();
  const handles = await page.evaluate(() => window.__aierViewport.handleScreenPositions());
  const front = handles
    .map((h, i) => ({ i, x: h[0], y: h[1] }))
    .sort((a, b) => b.y - a.y)[0];
  await page.screenshot({ path: `${SHOTS}/task6-04-margin-edit.png`, timeout: 60000 });
  await page.mouse.move(front.x, front.y);
  await page.mouse.down();
  await page.mouse.move(front.x + 26, front.y + 8, { steps: 8 });
  await page.mouse.up();
  await page.waitForTimeout(500);
  const sDragged = await state();
  const statsAfterDrag = await page.locator('[data-testid="design-stats"]').count();
  const seedAfterDrag = sDragged.seed;
  // 重新生成（边缘线已调整 → follow 路径）
  await page.click('[data-testid="design-btn"]');
  await page.waitForSelector('[data-testid="design-stats"]', { timeout: 180000 });
  await waitDesignIdle(16);
  await page.waitForTimeout(600);
  const sRegen = await state();
  const dRegen = sRegen.design;
  // 退出边缘线编辑模式（编辑时变换手柄会隐藏，避免遮挡控制点）
  await page.click('[data-testid="toggle-margin"]');
  await page.waitForTimeout(300);

  // ------------------------------------------------------------------ E. 牙冠形态调整（解剖模板参数）
  const zmax0 = sRegen.design.crownBounds[5];
  const scale0 = sRegen.design.placement.scale;
  await page.fill('[data-testid="shape-height"]', '1.12');
  await page.waitForTimeout(200);
  const shapeStateDirty = (await page.textContent('[data-testid="shape-state"]')) ?? '';
  const sDraft = await state();
  await page.click('[data-testid="shape-apply"]');
  await page.waitForFunction(
    () => {
      const s = window.__aierState();
      return !s.shapeBusy && Math.abs(s.shape.height - 1.12) < 1e-9 && !!s.design;
    },
    null,
    { timeout: 180000 }
  );
  await page.waitForTimeout(700);
  const sShape = await state();
  const dShape = sShape.design;
  const shapeStateApplied = (await page.textContent('[data-testid="shape-state"]')) ?? '';
  const zmaxShape = dShape.crownBounds[5];
  const scaleShape = dShape.placement.scale;
  await page.screenshot({ path: `${SHOTS}/task6-05-shape.png`, timeout: 60000 });

  // 非法形态参数被算法拒绝，且不改变已确认形态
  await page.fill('[data-testid="shape-wear"]', '5');
  await page.click('[data-testid="shape-apply"]');
  await page.waitForSelector('[data-testid="shape-status"]', { timeout: 30000 });
  const shapeErr = (await page.textContent('[data-testid="shape-status"]')) ?? '';
  const sBadShape = await state();

  // 恢复默认形态
  await page.fill('[data-testid="shape-wear"]', '0');
  await page.click('[data-testid="shape-reset"]');
  await page.waitForFunction(
    () => {
      const s = window.__aierState();
      return (
        !s.shapeBusy &&
        Math.abs(s.shape.height - 1) < 1e-9 &&
        Math.abs(s.shape.wear) < 1e-9 &&
        !!s.design
      );
    },
    null,
    { timeout: 180000 }
  );
  await page.waitForTimeout(600);
  const sShapeReset = await state();
  const dShapeReset = sShapeReset.design;
  const shapeStateReset = (await page.textContent('[data-testid="shape-state"]')) ?? '';

  // ------------------------------------------------------------------ F. 局部雕刻（笔刷形变）
  const zmaxBefore = dShapeReset.crownBounds[5];
  const placementBefore = dShapeReset.placement;
  await page.click('[data-testid="sculpt-toggle"]');
  await page.waitForTimeout(300);
  const sSculptOn = await state();
  const tiSculpt = await page.evaluate(() => window.__aierViewport.transformInfo());
  const sp0 = await page.evaluate(() => ({
    pt: window.__aierViewport.crownExtremeScreenPoint([0, 0, 1]),
    top: window.__aierViewport.crownExtremePoint([0, 0, 1]),
  }));
  await page.mouse.move(sp0.pt[0], sp0.pt[1], { steps: 4 });
  await page.waitForTimeout(250);
  const sculptHover = await page.evaluate(() => window.__aierViewport.sculptInfo());
  // 第一笔：从咬合面顶部向下拖动，把牙尖拉低
  await page.mouse.down();
  await page.mouse.move(sp0.pt[0], sp0.pt[1] + 40, { steps: 8 });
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
  const sSculpt1 = await state();
  const dSculpt1 = sSculpt1.design;
  const zmaxAfter1 = dSculpt1.crownBounds[5];
  const sculptState1 = (await page.textContent('[data-testid="sculpt-state"]')) ?? '';
  await page.screenshot({ path: `${SHOTS}/task6-06-sculpt.png`, timeout: 60000 });

  // 第二笔：再次从当前顶部向下拖
  const sp1 = await page.evaluate(() => ({
    pt: window.__aierViewport.crownExtremeScreenPoint([0, 0, 1]),
  }));
  await page.mouse.move(sp1.pt[0], sp1.pt[1], { steps: 4 });
  await page.waitForTimeout(200);
  await page.mouse.down();
  await page.mouse.move(sp1.pt[0], sp1.pt[1] + 40, { steps: 8 });
  await page.mouse.up();
  await page.waitForFunction(
    () => {
      const s = window.__aierState();
      return s.sculptSteps === 2 && !s.sculptBusy;
    },
    null,
    { timeout: 60000 }
  );
  await page.waitForTimeout(400);
  const sSculpt2 = await state();
  const zmaxAfter2 = sSculpt2.design.crownBounds[5];

  // 撤销一笔：回到第一笔之后
  await page.click('[data-testid="sculpt-undo"]');
  await page.waitForFunction(
    () => {
      const s = window.__aierState();
      return s.sculptSteps === 1 && !s.sculptBusy;
    },
    null,
    { timeout: 60000 }
  );
  await page.waitForTimeout(400);
  const sUndo = await state();
  const zmaxUndo = sUndo.design.crownBounds[5];

  // 重置雕刻：回到装配完成时的外表面
  await page.click('[data-testid="sculpt-reset"]');
  await page.waitForFunction(
    () => {
      const s = window.__aierState();
      return s.sculptSteps === 0 && !s.sculptBusy;
    },
    null,
    { timeout: 60000 }
  );
  await page.waitForTimeout(400);
  const sReset = await state();
  const dReset = sReset.design;
  const zmaxReset = dReset.crownBounds[5];
  const sculptStateReset = (await page.textContent('[data-testid="sculpt-state"]')) ?? '';

  // 退出雕刻模式：变换手柄恢复
  await page.click('[data-testid="sculpt-toggle"]');
  await page.waitForTimeout(250);
  const sSculptOff = await state();
  const tiOff = await page.evaluate(() => window.__aierViewport.transformInfo());

  const checks = [
    ['牙位图包含全部 32 颗恒牙（FDI）', cellCount === 32 && hasAllTeeth, `cells=${cellCount}`],
    ['默认选中 16 号牙并显示牙位名称', initState.tooth === 16 && selected0 === 'true' && toothText0.includes('16 号牙') && toothText0.includes('第一磨牙'), toothText0],
    ['步骤条含 5 个步骤且初始处于「选择牙位」', stepCount === 5 && stepActive0 === 'true' && stepsText0.includes('选择牙位') && stepsText0.includes('牙冠调整'), stepsText0],
    ['点击 26 号牙后牙位切换（选中态/名称/状态一致）', selected26 === 'true' && selected16After === 'false' && toothText26.includes('26 号牙') && toothText26.includes('左上') && s26.tooth === 26, toothText26],
    ['仅选择牙位不会提前触发生成', noDesignBeforeUpload && sameMarginUnchanged, `design=${s26.design}, marginPts=${sBack.marginPoints.length}`],

    ['上传后自动识别边缘线并自动生成 3D 模型（无需点击生成按钮）', !!d16 && sAuto.designTooth === 16 && sAuto.designBusy === false && d16.crownClosed === true, `auto=${autoMs}ms, margin=${marginReadyMs}ms`],
    ['自动生成的牙位与所选牙位一致（16）', designToothDom === '16 号牙' && sAuto.tooth === 16, `dom=${designToothDom}`],
    ['自动生成结果：内表面/牙冠三角形数与面板一致', d16.innerTriangleCount > 10000 && d16.crownTriangleCount > 10000 && innerTrisDom === d16.innerTriangleCount.toLocaleString() && crownTrisDom === d16.crownTriangleCount.toLocaleString(), `inner=${d16.innerTriangleCount}, crown=${d16.crownTriangleCount}`],
    ['自动生成牙冠水密且最小厚度达标', d16.crownClosed === true && d16.minThicknessMm >= 0.079 && d16.minThicknessMm <= 1.0, `minT=${d16.minThicknessMm.toFixed(3)}, closed=${d16.crownClosed}`],
    ['自动生成后步骤条进入「牙冠调整」', autoStep === 4 && step4Active === 'true', `step=${autoStep}`],

    ['更换牙位 16 → 26 自动重新生成牙冠（未点击按钮）', !!d26 && sPre26.designTooth === 26 && sPre26.designBusy === false && designToothDom26 === '26 号牙', `tooth=${sPre26.designTooth}`],
    ['26 号牙牙冠为左上第一磨牙的解剖形态（与 16 号互为左右镜像，非复制）', d26.crownClosed === true && d26.minThicknessMm >= 0.079 && !sameArray(bounds26, bounds16, 0.2) && near(bounds26[0], -bounds16[3], 0.05) && near(bounds26[3], -bounds16[0], 0.05), `x16=[${bounds16[0].toFixed(2)}, ${bounds16[3].toFixed(2)}], x26=[${bounds26[0].toFixed(2)}, ${bounds26[3].toFixed(2)}]`],
    ['切回 16 号牙恢复 16 的解剖形态（就位参数与初始一致）', sBack16.designTooth === 16 && sameArray(d16b.placement.scale, scale16, 1e-4) && near(d16b.crownBounds[5], bounds16[5], 0.02) && d16b.crownClosed === true, `scale=${d16b.placement.scale.map((v) => v.toFixed(4))}`],
    ['换牙位不改变已识别的边缘线', sPre26.pointCount === marginPointCount0 && sBack16.pointCount === marginPointCount0, `${marginPointCount0} → ${sPre26.pointCount} → ${sBack16.pointCount}`],

    ['开启「显示边缘线与控制点」后控制点可拖动', sEdit.marginEditMode === true && handles.length > 5, `handles=${handles.length}`],
    ['牙冠生成后拖动边缘线控制点 → 原牙冠失效（步骤回到边缘线调整）', sDragged.design === null && sDragged.designTooth === null && statsAfterDrag === 0 && sDragged.activeStep === 3 && Math.abs(sDragged.lengthMm - lenBefore) > 0.005, `len ${lenBefore.toFixed(2)} → ${sDragged.lengthMm.toFixed(2)}, step=${sDragged.activeStep}`],
    ['拖动边缘线不误改种子点', !!seedAfterDrag && sameArray(seedAfterDrag, seed0, 1e-9), JSON.stringify(seedAfterDrag)],
    ['调整边缘线后重新生成牙冠（follow 路径）', !!dRegen && sRegen.designTooth === 16 && dRegen.crownClosed === true && dRegen.minThicknessMm >= 0.079, `tris=${dRegen?.crownTriangleCount}`],

    ['形态参数修改后提示「未应用」，未调用算法前设计不变', shapeStateDirty.includes('未应用') && Math.abs(sDraft.shapeDraft.height - 1.12) < 1e-9 && Math.abs(sDraft.shape.height - 1) < 1e-9 && sDraft.appliedCount === 0, shapeStateDirty],
    ['应用形态参数：牙冠按新模板重新装配（高度 1.12 → 缩放/轮廓变化、仍水密达标）', dShape.crownClosed === true && dShape.minThicknessMm >= 0.079 && Math.abs(scaleShape[2] - scale0[2]) > 0.05 && Math.abs(zmaxShape - zmax0) > 0.05 && sShape.shape.height === 1.12, `scaleZ ${scale0[2].toFixed(3)} → ${scaleShape[2].toFixed(3)}, zmax ${zmax0.toFixed(3)} → ${zmaxShape.toFixed(3)}`],
    ['形态应用后状态与面板显示正确', shapeStateApplied.includes('已应用自定义形态') && sShape.shapeDraft.height === 1.12, shapeStateApplied],
    ['非法形态参数被算法拒绝并给出中文提示，已确认形态不变', shapeErr.includes('咬合磨耗') && shapeErr.includes('超出允许范围') && Math.abs(sBadShape.shape.wear) < 1e-9 && Math.abs(sBadShape.design.crownBounds[5] - zmaxShape) < 1e-4, shapeErr],
    ['恢复默认形态：牙冠回到默认形态（轮廓与缩放恢复）', sShapeReset.shape.height === 1 && near(dShapeReset.crownBounds[5], zmax0, 0.03) && sameArray(dShapeReset.placement.scale, scale0, 1e-3) && shapeStateReset.includes('默认形态'), `z=${dShapeReset.crownBounds[5].toFixed(3)} vs ${zmax0.toFixed(3)}, state=${shapeStateReset}`],

    ['开启雕刻笔刷：进入雕刻模式且变换手柄隐藏', sSculptOn.sculptMode === true && !!tiSculpt && tiSculpt.helperVisible === false && tiSculpt.attached === false, JSON.stringify(tiSculpt)],
    ['悬停牙冠表面：笔刷光环跟随并定位到命中点', sculptHover.enabled === true && sculptHover.cursorVisible === true && !!sculptHover.cursorPosition && sameArray(sculptHover.cursorPosition, sp0.top, 0.08), JSON.stringify(sculptHover)],
    ['拖动笔刷：牙冠外表面真实形变（咬合面顶点被拉低）', sSculpt1.sculptSteps === 1 && sSculpt1.sculptStatus === null && zmaxAfter1 < zmaxBefore - 0.05, `zmax ${zmaxBefore.toFixed(3)} → ${zmaxAfter1.toFixed(3)}`],
    ['雕刻后牙冠仍水密且满足厚度要求（未破坏内表面/颈缘）', dSculpt1.crownClosed === true && dSculpt1.minThicknessMm >= 0.079 && dSculpt1.crownTriangleCount === dShapeReset.crownTriangleCount && sameArray(dSculpt1.placement.origin, placementBefore.origin, 1e-9), `closed=${dSculpt1.crownClosed}, minT=${dSculpt1.minThicknessMm.toFixed(3)}`],
    ['雕刻状态显示已雕刻笔数', sculptState1.includes('已雕刻 1 笔') && sSculpt2.sculptSteps === 2, sculptState1],
    ['第二笔雕刻继续改变牙冠表面', Math.abs(zmaxAfter2 - zmaxAfter1) > 0.01, `${zmaxAfter1.toFixed(3)} → ${zmaxAfter2.toFixed(3)}`],
    ['撤销一笔：精确恢复到第一笔之后的外表面', sUndo.sculptSteps === 1 && near(zmaxUndo, zmaxAfter1, 1e-3) && Math.abs(zmaxUndo - zmaxAfter2) > 0.01 && sUndo.design.crownClosed === true, `zmax ${zmaxAfter2.toFixed(4)} → undo ${zmaxUndo.toFixed(4)} (期望 ${zmaxAfter1.toFixed(4)})`],
    ['重置雕刻：恢复到装配完成时的外表面', sReset.sculptSteps === 0 && near(zmaxReset, zmaxBefore, 1e-3) && sculptStateReset === '拖动牙冠表面开始雕刻' && dReset.crownClosed === true && dReset.minThicknessMm >= 0.079, `zmax ${zmaxReset.toFixed(4)} (期望 ${zmaxBefore.toFixed(4)}), state=${sculptStateReset}`],
    ['雕刻过程不误触发种子点选择、不改变就位参数', sameArray(sSculpt2.seed, seed0, 1e-9) && sameArray(dReset.placement.origin, placementBefore.origin, 1e-9) && sameArray(dReset.placement.mesial, placementBefore.mesial, 1e-9), JSON.stringify(sSculpt2.seed)],
    ['退出雕刻模式：变换手柄重新挂载', sSculptOff.sculptMode === false && !!tiOff && tiOff.attached === true && tiOff.helperVisible === true, JSON.stringify(tiOff)],
    ['无 JS 错误', errors.length === 0, errors.join(' | ')],
  ];

  console.log(
    `timing: margin ${marginReadyMs} ms | auto design ${(autoMs - marginReadyMs).toFixed(0)} ms | total auto ${autoMs} ms`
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
