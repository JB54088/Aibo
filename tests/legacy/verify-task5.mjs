// 任务 5 验收脚本：牙冠移动/旋转/缩放
// 前端 Three.js TransformControls 实时预览 → 确认后把变换参数交给 WASM 算法重跑 build_crown
// （修改 CrownPlacement → 颈缘适配 + 厚度矫正 + 自交/水密认证），返回真实新网格与实测厚度。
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
function dot3(a, b) {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}
function sub3(a, b) {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}
function norm3(a) {
  return Math.hypot(a[0], a[1], a[2]);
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

  await page.goto(URL, { waitUntil: 'networkidle' });
  await page.setInputFiles('[data-testid="file-input"]', STL);
  await page.waitForSelector('[data-testid="mesh-stats"]', { timeout: 15000 });
  await page.waitForSelector('[data-testid="margin-stats"]', { timeout: 30000 });
  await page.waitForTimeout(400);

  // 初始生成（任务 6 起上传后自动生成；等待自动生成完成）
  const genStart = Date.now();
  await page.waitForSelector('[data-testid="design-stats"]', { timeout: 180000 });
  await page.waitForFunction(
    () => {
      const s = window.__aierState();
      return !!s.design && !s.designBusy;
    },
    null,
    { timeout: 180000 }
  );
  const genMs = Date.now() - genStart;
  await page.waitForTimeout(1500);

  const read = () =>
    page.evaluate(() => ({
      s: window.__aierState(),
      ti: window.__aierViewport.transformInfo(),
    }));

  const s0 = await page.evaluate(() => window.__aierState());
  const r0 = await read();
  const p0 = s0.design.placement;
  const b0 = s0.design.crownBounds;
  const ib0 = s0.design.innerBounds;
  const seed0 = s0.seed;
  const panelCount = await page.locator('[data-testid="transform-panel"]').count();
  const stateText0 = (await page.textContent('[data-testid="transform-state"]')) ?? '';
  const applyDisabled0 = await page.locator('[data-testid="transform-apply"]').isDisabled();
  const restoreDisabled0 = await page.locator('[data-testid="transform-restore"]').isDisabled();
  await page.screenshot({ path: `${SHOTS}/task5-initial.png`, timeout: 60000 });

  // A. 数值输入预览（移动）
  await page.fill('[data-testid="transform-tx"]', '0.3');
  await page.fill('[data-testid="transform-tz"]', '0.4');
  await page.waitForTimeout(300);
  const rPreview = await read();
  const stateTextPreview = (await page.textContent('[data-testid="transform-state"]')) ?? '';
  const applyDisabledPreview = await page.locator('[data-testid="transform-apply"]').isDisabled();
  await page.screenshot({ path: `${SHOTS}/task5-preview.png`, timeout: 60000 });

  // 重置预览
  await page.click('[data-testid="transform-reset"]');
  await page.waitForTimeout(300);
  const rAfterReset = await read();

  // B. 移动：平移 Z +0.5mm 并应用重算
  await page.fill('[data-testid="transform-tz"]', '0.5');
  await page.waitForTimeout(150);
  await page.click('[data-testid="transform-apply"]');
  await page.waitForFunction(
    () => {
      const s = window.__aierState();
      return s.appliedCount === 1 && !s.transformBusy;
    },
    null,
    { timeout: 180000 }
  );
  await page.waitForTimeout(800);
  const r1 = await read();
  const s1 = r1.s;
  const p1 = s1.design.placement;
  const b1 = s1.design.crownBounds;
  const stateText1 = (await page.textContent('[data-testid="transform-state"]')) ?? '';
  await page.screenshot({ path: `${SHOTS}/task5-moved.png`, timeout: 60000 });

  // C. 旋转：绕 Z（插入轴）15° 预览 + 应用
  await page.fill('[data-testid="transform-rz"]', '15');
  await page.waitForTimeout(300);
  const rRotPreview = await read();
  await page.click('[data-testid="transform-apply"]');
  await page.waitForFunction(
    () => {
      const s = window.__aierState();
      return s.appliedCount === 2 && !s.transformBusy;
    },
    null,
    { timeout: 180000 }
  );
  await page.waitForTimeout(800);
  const r2 = await read();
  const s2 = r2.s;
  const p2 = s2.design.placement;
  const b2 = s2.design.crownBounds;
  await page.screenshot({ path: `${SHOTS}/task5-rotated.png`, timeout: 60000 });

  // D. 缩放：等比 1.08 预览 + 应用
  await page.fill('[data-testid="transform-rz"]', '0');
  await page.fill('[data-testid="transform-scale"]', '1.08');
  await page.waitForTimeout(300);
  const rScalePreview = await read();
  await page.click('[data-testid="transform-apply"]');
  await page.waitForFunction(
    () => {
      const s = window.__aierState();
      return s.appliedCount === 3 && !s.transformBusy;
    },
    null,
    { timeout: 180000 }
  );
  await page.waitForTimeout(800);
  const r3 = await read();
  const s3 = r3.s;
  const p3 = s3.design.placement;
  const b3 = s3.design.crownBounds;
  await page.screenshot({ path: `${SHOTS}/task5-scaled.png`, timeout: 60000 });

  // E. 恢复自动就位
  await page.click('[data-testid="transform-restore"]');
  await page.waitForFunction(
    () => {
      const s = window.__aierState();
      return s.appliedCount === 0 && !s.transformBusy;
    },
    null,
    { timeout: 180000 }
  );
  await page.waitForTimeout(800);
  const r4 = await read();
  const s4 = r4.s;
  const p4 = s4.design.placement;
  const b4 = s4.design.crownBounds;
  const stateText4 = (await page.textContent('[data-testid="transform-state"]')) ?? '';
  const restoreDisabled4 = await page.locator('[data-testid="transform-restore"]').isDisabled();
  await page.screenshot({ path: `${SHOTS}/task5-restored.png`, timeout: 60000 });

  // F. 鼠标真实拖动视口手柄（移动模式，X 轴）
  const modeIsTranslate = r0.ti?.mode === 'translate';
  // 悬停到 X 轴手柄并拖动
  const axisPoint = await page.evaluate(() => window.__aierViewport.gizmoScreenPoint('X'));
  let rDrag = null;
  let tiAfterHover = null;
  if (axisPoint) {
    await page.mouse.move(axisPoint[0], axisPoint[1], { steps: 6 });
    await page.waitForTimeout(250);
    tiAfterHover = await page.evaluate(() => window.__aierViewport.transformInfo());
    await page.mouse.down();
    await page.mouse.move(axisPoint[0] + 55, axisPoint[1], { steps: 10 });
    await page.waitForTimeout(200);
    await page.mouse.up();
    await page.waitForTimeout(350);
    rDrag = await read();
    await page.screenshot({ path: `${SHOTS}/task5-gizmo.png`, timeout: 60000 });
  }
  // 重置拖拽预览
  if (rDrag) {
    const pending = await page.locator('[data-testid="transform-reset"]').isDisabled();
    if (!pending) await page.click('[data-testid="transform-reset"]');
    await page.waitForTimeout(300);
  }
  const rAfterDragReset = await read();

  // G. 明显非法的变换（平移 9mm）被真实算法拒绝，且保留原设计
  await page.fill('[data-testid="transform-tx"]', '9');
  await page.click('[data-testid="transform-apply"]');
  await page.waitForSelector('[data-testid="transform-status"]', { timeout: 180000 });
  await page.waitForTimeout(400);
  const rBad = await read();
  const badText = (await page.textContent('[data-testid="transform-status"]')) ?? '';
  const statsStillThere = await page.locator('[data-testid="design-stats"]').count();
  await page.screenshot({ path: `${SHOTS}/task5-rejected.png`, timeout: 60000 });

  // ---- 断言 ----
  const checks = [
    ['变换面板在生成牙冠后出现', panelCount === 1, `count=${panelCount}`],
    ['初始手柄已挂载且可见、默认移动模式', !!r0.ti && r0.ti.attached && r0.ti.helperVisible && r0.ti.mode === 'translate', JSON.stringify(r0.ti)],
    ['初始预览变换为单位变换', near(r0.ti.position[0], 0, 1e-6) && near(r0.ti.position[2], 0, 1e-6) && near(r0.ti.scale, 1, 1e-6), JSON.stringify(r0.ti)],
    ['初始状态为自动就位，应用/恢复按钮禁用', stateText0 === '自动就位' && applyDisabled0 && restoreDisabled0, `text=${stateText0}, apply=${applyDisabled0}, restore=${restoreDisabled0}`],
    ['数值输入实时预览：视口外层组按输入平移', near(rPreview.ti.position[0], 0.3, 1e-3) && near(rPreview.ti.position[2], 0.4, 1e-3) && near(rPreview.s.transform.tx, 0.3, 1e-6) && near(rPreview.s.transform.tz, 0.4, 1e-6), JSON.stringify(rPreview.ti.position)],
    ['预览阶段不调用算法：设计就位参数保持不变', near(rPreview.s.design.placement.origin[2], p0.origin[2], 1e-9) && near(rPreview.s.design.placement.scale[1], p0.scale[1], 1e-9) && rPreview.s.appliedCount === 0, `count=${rPreview.s.appliedCount}`],
    ['预览状态提示与按钮状态正确', stateTextPreview.includes('预览中') && !applyDisabledPreview, `text=${stateTextPreview}`],
    ['重置预览后手柄回到单位变换', near(rAfterReset.ti.position[0], 0, 1e-6) && near(rAfterReset.ti.position[2], 0, 1e-6) && near(rAfterReset.s.transform.scale, 1, 1e-6), JSON.stringify(rAfterReset.ti.position)],
    ['应用平移：算法就位原点 Z 平移 +0.5mm', near(p1.origin[2] - p0.origin[2], 0.5, 1e-4) && near(p1.origin[0], p0.origin[0], 1e-4) && near(p1.origin[1], p0.origin[1], 1e-4), `dz=${(p1.origin[2] - p0.origin[2]).toFixed(5)}`],
    ['应用平移：缩放/朝向保持自动就位', near(p1.scale[0], p0.scale[0], 1e-6) && near(p1.scale[1], p0.scale[1], 1e-6) && near(p1.scale[2], p0.scale[2], 1e-6) && dot3(p1.occlusal, p0.occlusal) > 0.99999 && dot3(p1.mesial, p0.mesial) > 0.99999, `scale=${p1.scale.map((v) => v.toFixed(4))}`],
    ['应用平移：算法返回的牙冠网格整体上移 ~0.5mm', near(b1[5] - b0[5], 0.5, 0.2) && near(b1[2], b0[2], 0.06) && near(width(b1, 0), width(b0, 0), 0.05), `zmax Δ=${(b1[5] - b0[5]).toFixed(3)}`],
    ['应用平移：内表面几何保持不变', near(s1.design.innerBounds[2], ib0[2], 1e-4) && near(s1.design.innerBounds[5], ib0[5], 1e-4), JSON.stringify(s1.design.innerBounds)],
    ['应用平移：新牙冠仍水密且厚度达标', s1.design.crownClosed === true && s1.design.minThicknessMm >= 0.079 && s1.design.crownTriangleCount === s0.design.crownTriangleCount, `closed=${s1.design.crownClosed}, min=${s1.design.minThicknessMm?.toFixed(3)}`],
    ['应用平移后预览清零、计数为 1', r1.s.appliedCount === 1 && near(r1.s.transform.tz, 0, 1e-9) && near(r1.ti.position[2], 0, 1e-6) && stateText1.includes('已应用 1 次'), `text=${stateText1}`],
    ['旋转预览：手柄欧拉角 Z ≈ 15°', near(rRotPreview.ti.eulerDeg[2], 15, 0.15) && near(rRotPreview.s.transform.rz, 15, 1e-6), JSON.stringify(rRotPreview.ti.eulerDeg)],
    ['旋转预览阶段设计就位参数未变', near(rRotPreview.s.design.placement.mesial[0], p1.mesial[0], 1e-9) && near(rRotPreview.s.design.placement.mesial[1], p1.mesial[1], 1e-9) && rRotPreview.s.appliedCount === 1, `count=${rRotPreview.s.appliedCount}`],
    ['应用旋转：算法就位近中方向绕插入轴旋转 ~15°', (() => {
      const ang = (Math.acos(Math.min(1, Math.max(-1, dot3(p2.mesial, p1.mesial)))) * 180) / Math.PI;
      return near(ang, 15, 0.6) && dot3(p2.occlusal, p1.occlusal) > 0.9999;
    })(), `angle=${((Math.acos(Math.min(1, dot3(p2.mesial, p1.mesial))) * 180) / Math.PI).toFixed(2)}°`],
    ['应用旋转：就位原点不因旋转移动', near(p2.origin[2], p1.origin[2], 1e-4) && near(p2.origin[0], p1.origin[0], 1e-4) && near(p2.origin[1], p1.origin[1], 1e-4), `origin=${p2.origin.map((v) => v.toFixed(4))}`],
    ['应用旋转：算法返回的牙冠轮廓随旋转改变', Math.abs(width(b2, 0) - width(b1, 0)) > 0.05 || Math.abs(width(b2, 1) - width(b1, 1)) > 0.05, `w0=${width(b1, 0).toFixed(3)}→${width(b2, 0).toFixed(3)}, w1=${width(b1, 1).toFixed(3)}→${width(b2, 1).toFixed(3)}`],
    ['应用旋转：新牙冠仍水密且厚度达标', s2.design.crownClosed === true && s2.design.minThicknessMm >= 0.079, `closed=${s2.design.crownClosed}, min=${s2.design.minThicknessMm?.toFixed(3)}`],
    ['缩放预览：手柄等比缩放系数 ≈ 1.08', near(rScalePreview.ti.scale, 1.08, 1e-3) && near(rScalePreview.s.transform.scale, 1.08, 1e-6), `scale=${rScalePreview.ti.scale.toFixed(4)}`],
    ['缩放预览阶段设计就位参数未变', near(rScalePreview.s.design.placement.scale[0], p2.scale[0], 1e-9) && near(rScalePreview.s.design.placement.scale[1], p2.scale[1], 1e-9) && rScalePreview.s.appliedCount === 2, `count=${rScalePreview.s.appliedCount}`],
    ['应用缩放：算法就位三轴缩放 ×1.08', near(p3.scale[0] / p2.scale[0], 1.08, 2e-3) && near(p3.scale[1] / p2.scale[1], 1.08, 2e-3) && near(p3.scale[2] / p2.scale[2], 1.08, 2e-3), `ratio=${(p3.scale[0] / p2.scale[0]).toFixed(4)}`],
    ['应用缩放：算法返回的牙冠尺寸按 1.08 放大', (() => {
      const r = width(b3, 0) / width(b2, 0);
      const r2 = width(b3, 1) / width(b2, 1);
      return r > 1.05 && r < 1.11 && r2 > 1.05 && r2 < 1.11;
    })(), `ratioX=${(width(b3, 0) / width(b2, 0)).toFixed(4)}, ratioY=${(width(b3, 1) / width(b2, 1)).toFixed(4)}`],
    ['应用缩放：新牙冠仍水密且厚度达标', s3.design.crownClosed === true && s3.design.minThicknessMm >= 0.079, `closed=${s3.design.crownClosed}, min=${s3.design.minThicknessMm?.toFixed(3)}`],
    ['恢复自动就位：就位参数回到初始', near(p4.origin[0], p0.origin[0], 1e-5) && near(p4.origin[2], p0.origin[2], 1e-5) && near(p4.scale[0], p0.scale[0], 1e-6) && near(p4.scale[1], p0.scale[1], 1e-6) && near(p4.scale[2], p0.scale[2], 1e-6) && dot3(p4.mesial, p0.mesial) > 0.99999, JSON.stringify(p4.origin)],
    ['恢复自动就位：牙冠尺寸回到初始且水密', near(b4[5], b0[5], 0.03) && near(width(b4, 0), width(b0, 0), 0.03) && s4.design.crownClosed === true, `zmax=${b4[5].toFixed(3)} vs ${b0[5].toFixed(3)}`],
    ['恢复自动就位后状态与按钮正确', stateText4 === '自动就位' && restoreDisabled4 === true && r4.s.appliedCount === 0, `text=${stateText4}, disabled=${restoreDisabled4}`],
    ['手柄默认移动模式', modeIsTranslate, `mode=${r0.ti?.mode}`],
    ['鼠标悬停命中 X 轴手柄', !!tiAfterHover && tiAfterHover.axis === 'X', `axis=${tiAfterHover?.axis}`],
    ['鼠标拖动 X 轴手柄：视口预览实时变化', !!rDrag && rDrag.ti.position[0] > 0.05 && near(rDrag.ti.position[1], 0, 1e-3) && near(rDrag.ti.position[2], 0, 1e-3), rDrag ? JSON.stringify(rDrag.ti.position) : 'no drag'],
    ['拖动预览阶段不调用算法、状态不变', !!rDrag && rDrag.s.appliedCount === 0 && near(rDrag.s.design.placement.origin[2], p0.origin[2], 1e-9) && near(rDrag.s.design.placement.origin[0], p0.origin[0], 1e-9), rDrag ? `count=${rDrag.s.appliedCount}` : 'no drag'],
    ['手柄拖动不误触发种子点选择', !!rDrag && near(rDrag.s.seed[0], seed0[0], 1e-9) && near(rDrag.s.seed[2], seed0[2], 1e-9), rDrag ? JSON.stringify(rDrag.s.seed) : 'no drag'],
    ['手柄拖动后重置预览回到单位变换', near(rAfterDragReset.ti.position[0], 0, 1e-6) && near(rAfterDragReset.ti.position[1], 0, 1e-6) && near(rAfterDragReset.ti.position[2], 0, 1e-6) && near(rAfterDragReset.s.transform.scale, 1, 1e-6), JSON.stringify(rAfterDragReset.ti.position)],
    ['明显非法的变换被算法拒绝并给出中文提示', badText.includes('牙冠变换失败') && rBad.s.design !== null && near(rBad.s.design.placement.origin[0], p0.origin[0], 1e-6) && rBad.s.appliedCount === 0, `err=${badText}`],
    ['变换被拒绝后原设计仍保留', statsStillThere === 1 && rBad.s.design.crownClosed === true, `stats=${statsStillThere}`],
    ['无 JS 错误', errors.length === 0, errors.join(' | ')],
  ];

  console.log(
    `initial design: ${genMs} ms | transform elapsed: move=${s1.design.elapsedMs.toFixed(0)} ms, rotate=${s2.design.elapsedMs.toFixed(0)} ms, scale=${s3.design.elapsedMs.toFixed(0)} ms, restore=${s4.design.elapsedMs.toFixed(0)} ms`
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
