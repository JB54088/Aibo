// 任务 3 验收脚本：真实预备体 STL → WASM 边缘线识别 → 蓝色闭合曲线 + 可拖控制点 + 表面吸附。
import { chromium } from 'playwright-core';
import { EDGE, FIX, SHOTS, URL } from './config.mjs';

const STL = `${FIX}/prepared-tooth.stl`;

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

  await page.goto(URL, { waitUntil: 'networkidle' });
  await page.setInputFiles('[data-testid="file-input"]', STL);
  await page.waitForSelector('[data-testid="mesh-stats"]', { timeout: 15000 });
  await page.waitForSelector('[data-testid="margin-stats"]', { timeout: 30000 });
  // 任务 6 起：上传后会自动为所选牙位生成内表面与牙冠（真实算法），等待自动生成完成
  await page.waitForSelector('[data-testid="design-stats"]', { timeout: 180000 });
  await page.waitForFunction(
    () => {
      const s = window.__aierState();
      return !!s.design && !s.designBusy;
    },
    null,
    { timeout: 180000 }
  );
  // 牙冠不透明显示时会遮挡控制点，开启「显示边缘线与控制点」后再拖动
  await page.click('[data-testid="toggle-margin"]');
  await page.waitForTimeout(500);

  const state0 = await page.evaluate(() => {
    const s = window.__aierState();
    return { pointCount: s.pointCount, lengthMm: s.lengthMm, pts: s.marginPoints, seed: s.seed };
  });
  const statusCount = await page.locator('[data-testid="margin-status"]').count();
  const handles0 = await page.evaluate(() => window.__aierViewport.handleScreenPositions());

  // 1) 闭合性：平均相邻点间距 & 首尾闭环间距
  const n = state0.pointCount;
  let sumStep = 0;
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    const d = Math.hypot(
      state0.pts[j * 3] - state0.pts[i * 3],
      state0.pts[j * 3 + 1] - state0.pts[i * 3 + 1],
      state0.pts[j * 3 + 2] - state0.pts[i * 3 + 2]
    );
    sumStep += d;
  }
  const avgStep = sumStep / n;
  const closingGap = Math.hypot(
    state0.pts[0] - state0.pts[(n - 1) * 3],
    state0.pts[1] - state0.pts[(n - 1) * 3 + 1],
    state0.pts[2] - state0.pts[(n - 1) * 3 + 2]
  );
  // 2) 曲线贴合表面：抽样 12 个点求到网格表面的最近距离
  const sampled = [];
  for (let k = 0; k < 12; k++) {
    const idx = Math.floor((k / 12) * n);
    sampled.push([state0.pts[idx * 3], state0.pts[idx * 3 + 1], state0.pts[idx * 3 + 2]]);
  }
  const maxSurfDist = await page.evaluate(async (pts) => {
    let max = 0;
    for (const p of pts) {
      const d = await window.__aierState().surfaceDistance(p);
      if (d > max) max = d;
    }
    return max;
  }, sampled);

  await page.screenshot({ path: `${SHOTS}/task3-margin.png` });

  // 3) 拖动控制点：位置变化 + 吸附到表面
  const handleStep = Math.max(1, Math.floor(n / 24));
  const [hx, hy] = handles0[0];
  await page.mouse.move(hx, hy);
  await page.mouse.down();
  await page.mouse.move(hx + 30, hy + 25, { steps: 6 });
  await page.mouse.up();
  await page.waitForTimeout(400);

  const state1 = await page.evaluate(() => {
    const s = window.__aierState();
    return { pointCount: s.pointCount, lengthMm: s.lengthMm, pts: s.marginPoints };
  });
  const draggedIdx = 0;
  const draggedPoint = state1.pts.slice(draggedIdx * 3, draggedIdx * 3 + 3);
  const movedMm = Math.hypot(
    draggedPoint[0] - state0.pts[draggedIdx * 3],
    draggedPoint[1] - state0.pts[draggedIdx * 3 + 1],
    draggedPoint[2] - state0.pts[draggedIdx * 3 + 2]
  );
  const dragSurfDist = await page.evaluate(
    (p) => window.__aierState().surfaceDistance(p),
    draggedPoint
  );
  const lengthAfterDrag = state1.lengthMm;

  await page.screenshot({ path: `${SHOTS}/task3-dragged.png` });

  // 4) 点击模型重新选种子点 → 再点「识别边缘线」
  const canvasBox = await page.locator('.viewport canvas').boundingBox();
  let seedChanged = false;
  if (canvasBox) {
    const cx = canvasBox.x + canvasBox.width / 2;
    const cy = canvasBox.y + canvasBox.height / 2;
    for (const f of [0.45, 0.6, 0.3]) {
      const tx = hx + (cx - hx) * f;
      const ty = hy + (cy - hy) * f;
      await page.mouse.click(tx, ty);
      await page.waitForTimeout(250);
      const st = await page.evaluate(() => window.__aierState().seed);
      if (st && Math.hypot(st[0] - state0.seed[0], st[1] - state0.seed[1], st[2] - state0.seed[2]) > 0.1) {
        seedChanged = true;
        break;
      }
    }
  }
  await page.click('[data-testid="detect-btn"]');
  await page.waitForTimeout(2600);
  const state2 = await page.evaluate(() => {
    const s = window.__aierState();
    return { pointCount: s.pointCount, lengthMm: s.lengthMm, seed: s.seed };
  });
  const statusCount2 = await page.locator('[data-testid="margin-status"]').count();

  const checks = [
    ['自动识别出边缘线', statusCount === 0 && n > 20, `points=${n}, status=${statusCount}`],
    ['采样点数量合理 (>20)', n > 20, `n=${n}`],
    ['周长在 8–55mm 内', state0.lengthMm >= 8 && state0.lengthMm <= 55, `${state0.lengthMm.toFixed(2)}mm`],
    ['曲线闭合（首尾间距≈采样步长）', avgStep > 0 && avgStep < 0.5 && closingGap < 0.5, `avgStep=${avgStep.toFixed(3)}mm, closingGap=${closingGap.toFixed(3)}mm`],
    ['曲线采样点贴合表面 (<0.05mm)', maxSurfDist < 0.05, `${maxSurfDist.toFixed(4)}mm`],
    ['控制点已生成 (>5)', handles0.length > 5, `${handles0.length}`],
    ['拖动控制点后位置改变', movedMm > 0.2, `${movedMm.toFixed(2)}mm`],
    ['拖动点吸附在牙体表面 (<0.01mm)', dragSurfDist < 0.01, `${dragSurfDist.toFixed(4)}mm`],
    ['拖动后周长更新', Math.abs(lengthAfterDrag - state0.lengthMm) > 0.01, `${state0.lengthMm.toFixed(2)} → ${lengthAfterDrag.toFixed(2)}`],
    ['拖动后点数不变', state1.pointCount === n, `${state1.pointCount}`],
    ['点击模型已更新种子点', seedChanged, JSON.stringify(state2.seed)],
    ['重新识别成功且周长合理', statusCount2 === 0 && state2.pointCount > 20 && state2.lengthMm >= 8 && state2.lengthMm <= 55, `n=${state2.pointCount}, len=${state2.lengthMm.toFixed(2)}`],
    ['无 JS 错误', errors.length === 0, errors.join(' | ')],
  ];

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
