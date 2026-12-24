// 任务 4 验收脚本：真实预备体 STL → WASM 内表面 + 参数化牙冠（厚度矫正/自交检查）→ 视口叠加显示。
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
  await page.waitForTimeout(400);

  // 1) 生成内表面与牙冠（任务 6 起上传后自动生成；等待自动生成完成）
  const t0 = Date.now();
  await page.waitForSelector('[data-testid="design-stats"]', { timeout: 180000 });
  await page.waitForFunction(
    () => {
      const s = window.__aierState();
      return !!s.design && !s.designBusy;
    },
    null,
    { timeout: 180000 }
  );
  const genMs = Date.now() - t0;
  await page.waitForTimeout(1500);

  const state0 = await page.evaluate(() => window.__aierState());
  const d0 = state0.design;
  const vis0 = await page.evaluate(() => window.__aierViewport.visibility());
  const statusCount0 = await page.locator('[data-testid="design-status"]').count();
  const innerTrisDom = await page.textContent('[data-testid="design-inner-tris"]');
  const crownTrisDom = await page.textContent('[data-testid="design-crown-tris"]');
  const minThickDom = await page.textContent('[data-testid="design-min-thickness"]');
  const closedDom = await page.textContent('[data-testid="design-closed"]');

  await page.screenshot({ path: `${SHOTS}/task4-crown.png`, timeout: 60000 });

  // 2) 隐藏牙冠 → 只看内表面
  await page.click('[data-testid="toggle-crown"]');
  await page.waitForTimeout(900);
  const visInnerOnly = await page.evaluate(() => window.__aierViewport.visibility());
  await page.screenshot({ path: `${SHOTS}/task4-inner.png`, timeout: 60000 });

  // 3) 恢复牙冠 + 半透明（可看到内表面被牙冠包覆）
  await page.click('[data-testid="toggle-crown"]');
  await page.click('[data-testid="toggle-xray"]');
  await page.waitForTimeout(900);
  const visXray = await page.evaluate(() => window.__aierViewport.visibility());
  await page.screenshot({ path: `${SHOTS}/task4-xray.png`, timeout: 60000 });
  await page.click('[data-testid="toggle-xray"]');

  // 4) 开启「显示边缘线与控制点」后拖动控制点，已生成的设计应失效（选朝向镜头的控制点，拖动更稳定）
  await page.click('[data-testid="toggle-margin"]');
  await page.waitForTimeout(300);
  const handles = await page.evaluate(() => window.__aierViewport.handleScreenPositions());
  const front = handles
    .map((h, i) => ({ i, x: h[0], y: h[1] }))
    .sort((a, b) => b.y - a.y)[0];
  await page.mouse.move(front.x, front.y);
  await page.mouse.down();
  await page.mouse.move(front.x + 8, front.y + 2, { steps: 4 });
  await page.mouse.up();
  await page.waitForTimeout(500);
  const cleared = await page.evaluate(() => {
    const s = window.__aierState();
    const stats = document.querySelectorAll('[data-testid="design-stats"]').length;
    return { design: s.design, stats };
  });

  // 5) 编辑后重新生成（走 follow 跟随路径）
  await page.click('[data-testid="design-btn"]');
  await page.waitForSelector('[data-testid="design-stats"]', { timeout: 120000 });
  await page.waitForFunction(() => !window.__aierState().designBusy, null, { timeout: 120000 });
  await page.waitForTimeout(600);
  const state1 = await page.evaluate(() => window.__aierState());
  const d1 = state1.design;

  // 6) 非法参数被拒绝（粘接间隙 5mm 超出 0–0.5mm）
  await page.fill('[data-testid="param-cement-gap"]', '5');
  await page.click('[data-testid="design-btn"]');
  await page.waitForSelector('[data-testid="design-status"]', { timeout: 30000 });
  const errText = (await page.textContent('[data-testid="design-status"]')) ?? '';
  const afterBad = await page.evaluate(() => ({
    design: window.__aierState().design,
  }));

  const checks = [
    ['生成完成且无错误提示', statusCount0 === 0 && !!d0, `status=${statusCount0}, genMs=${genMs}`],
    ['内表面三角形 > 10000', !!d0 && d0.innerTriangleCount > 10000, `${d0?.innerTriangleCount}`],
    ['牙冠三角形 > 10000', !!d0 && d0.crownTriangleCount > 10000, `${d0?.crownTriangleCount}`],
    ['面板显示内表面三角形数与状态一致', innerTrisDom === d0.innerTriangleCount.toLocaleString(), `dom=${innerTrisDom}`],
    ['面板显示牙冠三角形数与状态一致', crownTrisDom === d0.crownTriangleCount.toLocaleString(), `dom=${crownTrisDom}`],
    ['最小厚度在合理区间 (0.04–1.0mm)', !!d0 && d0.minThicknessMm > 0.04 && d0.minThicknessMm <= 1.0, `${d0?.minThicknessMm?.toFixed(3)}mm`],
    ['面板显示最小厚度', /mm$/.test((minThickDom ?? '').trim()), `dom=${minThickDom}`],
    ['牙冠水密封闭', !!d0 && d0.crownClosed === true && (closedDom ?? '').trim() === '是', `closed=${d0?.crownClosed}, dom=${closedDom}`],
    ['内表面位于边缘线上方且覆盖预备体顶部', !!d0 && d0.innerBounds[2] >= 7.9 && d0.innerBounds[5] <= 12.6 && d0.innerBounds[5] >= 11.9, `z=${d0?.innerBounds[2]}..${d0?.innerBounds[5]}`],
    ['牙冠从边缘线开始并高出预备体顶部', !!d0 && d0.crownBounds[2] <= 8.05 && d0.crownBounds[2] >= 7.9 && d0.crownBounds[5] > 12.6, `z=${d0?.crownBounds[2]}..${d0?.crownBounds[5]}`],
    ['牙冠径向尺寸大于预备体 (覆盖牙体)', !!d0 && d0.crownBounds[3] - d0.crownBounds[0] > 8.5 && d0.crownBounds[4] - d0.crownBounds[1] > 8.5, `${d0 ? (d0.crownBounds[3] - d0.crownBounds[0]).toFixed(2) : '?'} × ${d0 ? (d0.crownBounds[4] - d0.crownBounds[1]).toFixed(2) : '?'}`],
    ['视口已渲染内表面与牙冠', vis0.hasInner && vis0.hasCrown && vis0.inner && vis0.crown, JSON.stringify(vis0)],
    ['隐藏牙冠开关生效', visInnerOnly.crown === false && visInnerOnly.inner === true, JSON.stringify(visInnerOnly)],
    ['半透明开关下仍显示两层', visXray.crown === true && visXray.inner === true, JSON.stringify(visXray)],
    ['拖动边缘线后已生成的牙冠失效', cleared.design === null && cleared.stats === 0, JSON.stringify(cleared)],
    ['编辑边缘线后可重新生成 (follow 路径)', !!d1 && d1.crownClosed === true && d1.innerTriangleCount > 10000, `tris=${d1?.crownTriangleCount}`],
    ['非法粘接间隙被拒绝并给出中文提示', errText.includes('粘接间隙') && afterBad.design === null, `err=${errText}`],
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
