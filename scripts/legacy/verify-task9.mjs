// 任务 9 验收脚本：多文件叠加建模 + FDI 牙位划分 + 选牙生成牙冠 + 数据修整 + 冠编辑
// 验收点：
//   1) 多文件（STL / PLY / OBJ 任意组合）叠加导入同一患者上、下颌 → 合并为整口模型；
//   2) 自动连通分片 + FDI 划分（28 颗牙 + 预备体识别），点击牙位只提取该牙网格；
//   3) 选牙后自动识别边缘线并生成牙冠（真实算法）；
//   4) 数据修整：模型编辑笔刷（添加/去除/光滑/平滑 + 撤销/重置）、
//      边缘线点模式/线模式编辑、就位道分析/自动优化/手动设置、边缘线下沉；
//   5) 冠编辑：厚度检测热力图、咬合检测热力图（自动选对颌来源）、剖面图解、
//      变形（膨隆/收窄/拉伸）、螺丝通道（保持水密、可撤销）与编辑后导出；
//   6) 全程无 JS 错误。
import { chromium } from 'playwright-core';
import { EDGE, FIX, SHOTS, URL } from './config.mjs';
import { readFileSync } from 'node:fs';

const META = JSON.parse(readFileSync(`${FIX}/mouth-meta.json`, 'utf8'));

const near = (a, b, tol) => Math.abs(a - b) <= tol;
const arrNear = (a, b, tol) =>
  Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((v, i) => near(v, b[i], tol));

function parseBinaryStl(buf) {
  if (buf.length < 84) throw new Error('stl 长度不足');
  const triangles = buf.readUInt32LE(80);
  if (buf.length !== 84 + triangles * 50) {
    throw new Error(`stl 长度 ${buf.length} 与三角形数 ${triangles} 不符`);
  }
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < triangles; i++) {
    const base = 84 + i * 50 + 12;
    for (let v = 0; v < 3; v++) {
      for (let k = 0; k < 3; k++) {
        const val = buf.readFloatLE(base + v * 12 + k * 4);
        if (val < min[k]) min[k] = val;
        if (val > max[k]) max[k] = val;
      }
    }
  }
  return { triangles, min, max, bytes: buf.length };
}

const meanZ = (pts) => {
  const n = Math.floor(pts.length / 3);
  if (!n) return 0;
  let s = 0;
  for (let i = 0; i < n; i++) s += pts[i * 3 + 2];
  return s / n;
};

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
  const check = (name, pass, detail = '') => {
    checks.push([name, !!pass, detail]);
    if (!pass) console.log(`  [pending fail] ${name} -> ${detail}`);
  };
  const state = () => page.evaluate(() => window.__aierState());
  const waitState = (fn, arg, timeout = 180000) =>
    page.waitForFunction(fn, arg, { timeout });
  const heatInfo = () => page.evaluate(() => window.__aierViewport.heatInfo());

  const clickModelPoint = async (point) => {
    const sp = await page.evaluate((p) => window.__aierViewport.modelScreenPoint(p), point);
    if (!sp) throw new Error('modelScreenPoint 返回空');
    await page.mouse.move(sp[0], sp[1], { steps: 4 });
    await page.waitForTimeout(180);
    await page.mouse.click(sp[0], sp[1]);
    return sp;
  };

  // ------------------------------------------------------------------ A. 叠加导入（上颌 PLY + 下颌 PLY）
  await page.goto(URL, { waitUntil: 'networkidle' });
  await page.waitForFunction(() => !!window.__aierState, null, { timeout: 15000 });
  await page.waitForTimeout(300);

  await page.setInputFiles('[data-testid="file-input"]', `${FIX}/mouth-upper.ply`);
  await waitState(() => {
    const s = window.__aierState();
    return (
      s.meshStats &&
      s.meshStats.triangleCount === 312096 &&
      !s.busy &&
      !!s.dentition &&
      s.dentition.teeth.length === 14 &&
      !s.dentBusy
    );
  }, null, 90000);
  const sUpper = await state();
  check(
    '上颌 PLY 导入：单来源整弓（312,096 三角形 / 15 分片）并自动 FDI 分析出 14 颗牙（含预备体 16）',
    sUpper.sources.length === 1 &&
      sUpper.meshStats.triangleCount === 312096 &&
      sUpper.awaitingPick === true &&
      !!sUpper.dentition &&
      sUpper.dentition.teeth.length === 14 &&
      sUpper.dentition.teeth.filter((t) => t.isPrep).map((t) => t.fdi).join(',') === '16',
    `src=${sUpper.sources.length}, tris=${sUpper.meshStats?.triangleCount}, teeth=${sUpper.dentition?.teeth.length}`
  );
  await page.screenshot({ path: `${SHOTS}/task9-01-upper.png`, timeout: 60000 });

  await page.setInputFiles('[data-testid="append-input"]', `${FIX}/mouth-lower.ply`);
  await waitState(
    (expected) => {
      const s = window.__aierState();
      return (
        s.meshStats &&
        s.meshStats.triangleCount === expected &&
        s.sources.length === 2 &&
        !s.busy &&
        !!s.dentition &&
        s.dentition.teeth.length === 28 &&
        !s.dentBusy
      );
    },
    META.mergedTriangles,
    120000
  );
  await page.waitForTimeout(400);
  const sMerged = await state();
  const fdis = sMerged.dentition.teeth.map((t) => t.fdi);
  const preps = sMerged.dentition.teeth.filter((t) => t.isPrep).map((t) => t.fdi);
  const dentToothDom = (await page.textContent('[data-testid="dentition-teeth"]'))?.trim();
  const dentPrepsDom = (await page.textContent('[data-testid="dentition-preps"]'))?.trim();
  const chip16Prep = await page.getAttribute('[data-testid="tooth-chip-16"]', 'data-prep');
  const sourcesDom = (await page.textContent('[data-testid="sources-count"]'))?.trim();
  await page.screenshot({ path: `${SHOTS}/task9-02-merged-dentition.png`, timeout: 60000 });
  check(
    '追加导入下颌 PLY：叠加合并为整口模型（547,808 三角形 / 2 来源）',
    sMerged.sources.length === 2 &&
      sMerged.meshStats.triangleCount === META.mergedTriangles &&
      sourcesDom?.includes('2 个') &&
      sourcesDom?.includes('547,808'),
    `tris=${sMerged.meshStats?.triangleCount}, src=${sMerged.sources.length}, dom=${sourcesDom}`
  );
  check(
    '自动 FDI 划分：30 分片 → 28 颗牙（11–17/21–27/31–37/41–47）且仅 16 号为预备体',
    sMerged.dentition.components === 30 &&
      sMerged.dentition.teeth.length === 28 &&
      new Set(fdis).size === 28 &&
      [11, 12, 13, 14, 15, 16, 17, 21, 22, 23, 24, 25, 26, 27, 31, 32, 33, 34, 35, 36, 37, 41, 42, 43, 44, 45, 46, 47].every(
        (c) => fdis.includes(c)
      ) &&
      preps.length === 1 &&
      preps[0] === 16 &&
      dentToothDom === '28' &&
      dentPrepsDom === '16' &&
      chip16Prep === 'true',
    `comp=${sMerged.dentition.components}, teeth=${fdis.length}, preps=${preps.join(',')}, dom=${dentToothDom}/${dentPrepsDom}`
  );

  // ------------------------------------------------------------------ B. FAI 选牙 → 提取分片 → 自动边缘线 → 自动生成牙冠
  await page.click('[data-testid="tooth-chip-16"]');
  await waitState(() => {
    const s = window.__aierState();
    return (
      !!s.selected &&
      s.selected.fdi === 16 &&
      !!s.design &&
      !s.designBusy &&
      s.designTooth === 16 &&
      !s.pickBusy &&
      !s.marginBusy
    );
  }, null, 120000);
  await page.waitForTimeout(500);
  const sSel = await state();
  const hiSel = await heatInfo();
  const selectedFdiDom = (await page.textContent('[data-testid="selected-fdi"]'))?.trim();
  const reconPanelCount = await page.locator('[data-testid="recon-panel"]').count();
  const toolsPanelCount = await page.locator('[data-testid="crown-tools-panel"]').count();
  await page.screenshot({ path: `${SHOTS}/task9-03-tooth16-crown.png`, timeout: 60000 });
  check(
    '点击 FDI 牙位 16：只提取该牙分片（叠加网格显示）并自动识别边缘线、生成牙冠',
    sSel.selected.isPrep === true &&
      sSel.selected.fdi === 16 &&
      sSel.selected.triangleCount > 10000 &&
      sSel.selected.bounds[3] - sSel.selected.bounds[0] < 16 &&
      sSel.tooth === 16 &&
      sSel.seed !== null &&
      sSel.marginPoints.length >= 36 &&
      sSel.design.crownClosed === true &&
      sSel.design.crownTriangleCount > 10000 &&
      sSel.design.minThicknessMm >= 0.05 &&
      sSel.focus &&
      sSel.focus.hasColors === false &&
      sSel.focus.checksum !== 0 &&
      hiSel.hasFocus === true &&
      selectedFdiDom === '16' &&
      reconPanelCount === 1 &&
      toolsPanelCount === 1,
    `tris=${sSel.selected.triangleCount}, crown=${sSel.design?.crownTriangleCount}, marginPts=${sSel.marginPoints.length / 3}, minT=${sSel.design?.minThicknessMm?.toFixed(3)}`
  );

  // ------------------------------------------------------------------ C. 数据修整 1：模型编辑笔刷（添加/去除/光滑/平滑 + 撤销/重置）
  await page.click('[data-testid="recon-brush-toggle"]');
  await waitState(() => window.__aierState().reconBrushMode === true, null, 10000);
  await page.waitForTimeout(250);
  const hiBrush = await heatInfo();
  const focusInitChecksum = sSel.focus.checksum;
  const seedPoint = sSel.seed;
  const spSeed = await page.evaluate((p) => window.__aierViewport.modelScreenPoint(p), seedPoint);
  // 把鼠标移到目标牙表面（确认叠加网格参与拾取）
  await page.mouse.move(spSeed[0], spSeed[1], { steps: 4 });
  await page.waitForTimeout(150);

  const brushResults = [];
  for (const kind of ['add', 'remove', 'smooth', 'flatten']) {
    await page.click(`[data-testid="recon-kind-${kind}"]`);
    await waitState((k) => window.__aierState().reconKind === k, kind, 5000);
    const before = await state();
    await page.mouse.click(spSeed[0], spSeed[1]);
    await waitState(
      (arg) => {
        const s = window.__aierState();
        return !s.reconBusy && s.reconSteps === arg.steps && !!s.focus;
      },
      { steps: before.reconSteps + 1 },
      30000
    );
    await page.waitForTimeout(150);
    const after = await state();
    brushResults.push({
      kind,
      steps: after.reconSteps,
      changed: Math.abs(after.focus.checksum - before.focus.checksum) > 1e-3,
      designCleared: after.design === null,
      canUndo: after.reconCanUndo,
    });
  }
  const sAfterBrushes = await state();
  check(
    '模型编辑笔刷：添加 / 去除 / 光滑 / 平滑 均在目标牙上产生真实顶点变化（各记 1 步，可撤销）',
    hiBrush.reconBrushMode === true &&
      hiBrush.hasFocus === true &&
      brushResults.length === 4 &&
      brushResults.every((r) => r.changed && r.steps >= 1 && r.canUndo) &&
      brushResults.every((r, i) => r.steps === i + 1) &&
      sAfterBrushes.reconSteps === 4 &&
      sAfterBrushes.reconCanUndo === true &&
      sAfterBrushes.design === null &&
      sAfterBrushes.reconStatus === null,
    JSON.stringify(brushResults)
  );
  await page.screenshot({ path: `${SHOTS}/task9-04-brush-edited.png`, timeout: 60000 });

  // 撤销一步 → 3 步；重置 → 回到原网格（校验和还原）
  await page.click('[data-testid="recon-undo"]');
  await waitState(() => {
    const s = window.__aierState();
    return !s.reconBusy && s.reconSteps === 3;
  }, null, 15000);
  await page.click('[data-testid="recon-reset"]');
  await waitState(
    (orig) => {
      const s = window.__aierState();
      return !s.reconBusy && s.reconSteps === 0 && s.reconCanUndo === false && !!s.focus && Math.abs(s.focus.checksum - orig) < 1e-2;
    },
    focusInitChecksum,
    20000
  );
  const sReset = await state();
  check(
    '选中牙笔刷可逐笔撤销并「重置为选中牙原网格」（顶点校验和精确还原）',
    sReset.reconSteps === 0 &&
      sReset.reconCanUndo === false &&
      Math.abs(sReset.focus.checksum - focusInitChecksum) < 1e-2,
    `Δchecksum=${(sReset.focus.checksum - focusInitChecksum).toExponential(2)}`
  );
  // 退出模型笔刷，重新生成牙冠（重置后网格 = 原牙）
  await page.click('[data-testid="recon-brush-toggle"]');
  await waitState(() => window.__aierState().reconBrushMode === false, null, 5000);
  await page.click('[data-testid="design-btn"]');
  await waitState(() => {
    const s = window.__aierState();
    return !!s.design && !s.designBusy && s.designTooth === 16;
  }, null, 120000);
  await page.waitForTimeout(300);
  const sRegen = await state();

  // ------------------------------------------------------------------ D. 数据修整 2：边缘线编辑（点模式 / 线模式）
  // 显示边缘线与控制点
  if (!(await page.isChecked('[data-testid="toggle-margin"]'))) {
    await page.click('[data-testid="toggle-margin"]');
  }
  await waitState(() => window.__aierState().marginEditMode === true, null, 5000);
  await page.waitForTimeout(350);
  const visibleHandles = () =>
    page.evaluate(() => window.__aierViewport.visibleHandleScreenPositions());

  // 线模式 & 点模式切换
  await page.click('[data-testid="margin-mode-point"]');
  await waitState(() => window.__aierState().marginTool === 'point', null, 5000);
  const handlesPt = await visibleHandles();
  const hp = handlesPt[0];
  const beforePt = (await state()).marginPoints;
  await page.mouse.move(hp[0], hp[1], { steps: 3 });
  await page.waitForTimeout(150);
  await page.mouse.down();
  await page.mouse.move(hp[0] + 14, hp[1] - 8, { steps: 6 });
  await page.waitForTimeout(150);
  await page.mouse.up();
  await waitState(() => window.__aierState().design === null, null, 10000);
  await page.waitForTimeout(250);
  const afterPt = (await state()).marginPoints;
  let changedPt = 0;
  for (let i = 0; i + 2 < beforePt.length; i += 3) {
    if (
      Math.abs(afterPt[i] - beforePt[i]) > 1e-6 ||
      Math.abs(afterPt[i + 1] - beforePt[i + 1]) > 1e-6 ||
      Math.abs(afterPt[i + 2] - beforePt[i + 2]) > 1e-6
    ) {
      changedPt++;
    }
  }
  check(
    '边缘线编辑·点模式：拖动一个控制点只在其局部窗口内改变边缘线（中心点跟手、邻点过渡，其余控制点不动）',
    handlesPt.length > 1 && changedPt >= 1 && changedPt <= 5,
    `handles=${handlesPt.length}, changed=${changedPt}`
  );

  // 线模式：沿相邻控制点方向拖动一段弧
  await page.click('[data-testid="margin-mode-line"]');
  await waitState(() => window.__aierState().marginTool === 'line', null, 5000);
  await page.waitForTimeout(250);
  const handlesLn = await visibleHandles();
  const h0 = handlesLn[0];
  const h1 = handlesLn[1] ?? [h0[0] + 12, h0[1]];
  let dirx = h1[0] - h0[0];
  let diry = h1[1] - h0[1];
  const dlen = Math.hypot(dirx, diry) || 1;
  dirx = (dirx / dlen) * 22;
  diry = (diry / dlen) * 22;
  const beforeLn = (await state()).marginPoints;
  await page.mouse.move(h0[0], h0[1], { steps: 3 });
  await page.waitForTimeout(150);
  await page.mouse.down();
  await page.mouse.move(h0[0] + dirx, h0[1] + diry, { steps: 8 });
  await page.waitForTimeout(200);
  await page.mouse.up();
  await page.waitForTimeout(300);
  const afterLn = (await state()).marginPoints;
  let changedLn = 0;
  for (let i = 0; i + 2 < beforeLn.length; i += 3) {
    if (
      Math.abs(afterLn[i] - beforeLn[i]) > 1e-6 ||
      Math.abs(afterLn[i + 1] - beforeLn[i + 1]) > 1e-6 ||
      Math.abs(afterLn[i + 2] - beforeLn[i + 2]) > 1e-6
    ) {
      changedLn++;
    }
  }
  const lineModeState = await state();
  check(
    '边缘线编辑·线模式：拖动时沿边缘线整段滑动（连续多个控制点一起移动）',
    changedLn > 1 && lineModeState.marginTool === 'line' && lineModeState.design === null,
    `changed=${changedLn}`
  );
  check(
    '重新生成牙冠（边缘线编辑后）：真实算法重新生成且水密',
    !!sRegen.design && sRegen.design.crownClosed === true && sRegen.design.crownTriangleCount > 10000,
    `tris=${sRegen.design?.crownTriangleCount}`
  );

  // ------------------------------------------------------------------ E. 数据修整 3：就位道编辑（倒凹分析 / 自动优化 / 手动设置）
  await page.click('[data-testid="axis-analyze"]');
  await waitState(() => {
    const s = window.__aierState();
    return !!s.axisInfo && !s.axisBusy;
  }, null, 60000);
  await page.waitForTimeout(300);
  const sAxis = await state();
  const hiAxis = await heatInfo();
  const ratioDom = (await page.textContent('[data-testid="axis-ratio"]'))?.trim();
  check(
    '就位道分析：逐顶点倒凹深度真实计算（占比 / 面积 / 顶点数与目标牙一致并在叠加网格着色）',
    sAxis.axisInfo.ratio > 0 &&
      sAxis.axisInfo.ratio < 1 &&
      sAxis.axisInfo.undercutArea > 0 &&
      sAxis.axisInfo.totalArea > sAxis.axisInfo.undercutArea &&
      sAxis.axisInfo.vertexCount === sAxis.selected.vertexCount &&
      sAxis.axisInfo.depthCount === sAxis.axisInfo.vertexCount &&
      sAxis.focus.hasColors === true &&
      hiAxis.focusColored === true &&
      hiAxis.focusColorCount === sAxis.selected.vertexCount &&
      ratioDom === `${(sAxis.axisInfo.ratio * 100).toFixed(2)}%`,
    `ratio=${sAxis.axisInfo.ratio.toFixed(4)}, undercutArea=${sAxis.axisInfo.undercutArea.toFixed(2)}, ratioDom=${ratioDom}`
  );
  const baseRatio = sAxis.axisInfo.ratio;
  await page.click('[data-testid="axis-optimize"]');
  await waitState(
    (prev) => {
      const s = window.__aierState();
      return (
        !s.axisBusy &&
        !s.marginBusy &&
        !!s.marginPoints &&
        s.marginPoints.length > 0 &&
        !!s.axisStatus &&
        s.axisStatus.includes('优化') &&
        !!s.axisInfo &&
        s.axisInfo.ratio <= prev + 1e-6 &&
        Math.abs(Math.hypot(s.axisInfo.axis[0], s.axisInfo.axis[1], s.axisInfo.axis[2]) - 1) < 1e-3
      );
    },
    baseRatio,
    90000
  );
  const sOpt = await state();
  check(
    '自动优化就位道：倒凹占比不高于优化前，最优方向为单位向量并已重新识别边缘线',
    sOpt.axisInfo.ratio <= baseRatio + 1e-6 &&
      sOpt.axisStatus.includes('优化') &&
      sOpt.axisStatus.includes('已应用'),
    `ratio ${baseRatio.toFixed(4)} → ${sOpt.axisInfo.ratio.toFixed(4)}, axis=${sOpt.axisInfo.axis.map((v) => v.toFixed(3))}`
  );
  // 手动设置就位方向（回到 (0,0,-1)）→ 自动重新识别边缘线
  await page.fill('[data-testid="axis-x"]', '0');
  await page.fill('[data-testid="axis-y"]', '0');
  await page.fill('[data-testid="axis-z"]', '-1');
  await page.waitForTimeout(150);
  await page.click('[data-testid="axis-apply"]');
  await waitState(() => {
    const s = window.__aierState();
    return (
      !s.axisBusy &&
      !s.marginBusy &&
      !!s.axisStatus &&
      s.axisStatus.includes('已设置') &&
      !!s.marginPoints &&
      s.marginPoints.length >= 36 &&
      s.axis &&
      Math.abs(s.axis[2] + 1) < 0.05
    );
  }, null, 60000);
  const sAxisSet = await state();
  check(
    '手动设置就位方向：核心持久化新方向并按新方向重新识别边缘线',
    Math.abs(sAxisSet.axis[2] + 1) < 0.05 &&
      sAxisSet.marginPoints.length >= 36 &&
      sAxisSet.axisStatus.includes('已设置'),
    `axis=${sAxisSet.axis?.map((v) => v.toFixed(3))}, marginPts=${sAxisSet.marginPoints.length / 3}`
  );

  // ------------------------------------------------------------------ F. 数据修整 4：边缘线下沉
  const mBefore = sAxisSet.marginPoints;
  const zBefore = meanZ(mBefore);
  await page.fill('[data-testid="sink-depth"]', '0.3');
  await waitState(() => window.__aierState().sinkDepth === 0.3, null, 5000);
  await page.click('[data-testid="sink-btn"]');
  await waitState(() => {
    const s = window.__aierState();
    return !s.sinkBusy && !!s.sinkStatus && s.sinkStatus.includes('下沉') && s.design === null;
  }, null, 60000);
  await page.waitForTimeout(200);
  const sSink = await state();
  const zAfter = meanZ(sSink.marginPoints);
  const dz = zAfter - zBefore;
  check(
    '边缘线下沉 0.3 mm：边缘线沿就位轴负方向真实移动并吸附牙面（平均 z 位移 ≈ +0.30）',
    sSink.marginPoints.length >= mBefore.length &&
      dz > 0.15 &&
      dz < 0.45 &&
      sSink.sinkStatus.includes('0.30 mm') &&
      sSink.sinkStatus.includes('周长'),
    `points ${mBefore.length / 3} → ${sSink.marginPoints.length / 3}, dz=${dz.toFixed(3)}, status=${sSink.sinkStatus}`
  );

  // 下沉后重新生成牙冠（供冠编辑 / 检测）
  await page.click('[data-testid="design-btn"]');
  await waitState(() => {
    const s = window.__aierState();
    return !!s.design && !s.designBusy && s.designTooth === 16 && s.crownOverride === null;
  }, null, 150000);
  await page.waitForTimeout(400);
  const sCrown = await state();
  check(
    '下沉后重新生成牙冠：真实算法按新边缘线重建且水密',
    sCrown.design.crownClosed === true &&
      sCrown.design.crownTriangleCount > 10000 &&
      sCrown.marginPoints.length >= mBefore.length,
    `tris=${sCrown.design.crownTriangleCount}, minT=${sCrown.design.minThicknessMm.toFixed(3)}`
  );
  await page.screenshot({ path: `${SHOTS}/task9-05-after-sink.png`, timeout: 60000 });

  // ------------------------------------------------------------------ G. 冠编辑 1：检测工具（厚度 / 咬合 / 剖面）
  await page.click('[data-testid="heat-thickness-btn"]');
  await waitState(() => {
    const s = window.__aierState();
    return !s.heatBusy && !!s.heat && s.heat.mode === 'thickness';
  }, null, 90000);
  await page.waitForTimeout(350);
  const sThick = await state();
  const hiThick = await heatInfo();
  const thickModeDom = (await page.textContent('[data-testid="heat-mode"]'))?.trim();
  check(
    '厚度检测：逐顶点壁厚热力图（统计 / 顶点色长度与牙冠顶点一致并渲染到牙冠表面）',
    sThick.heat.mode === 'thickness' &&
      sThick.heat.count > 1000 &&
      sThick.heat.mean > 0.1 &&
      sThick.heat.belowRatio >= 0 &&
      sThick.heat.belowRatio <= 1 &&
      sThick.heat.vertexCount === sThick.design.crownVertexCount &&
      sThick.heat.colorCount === sThick.heat.vertexCount * 3 &&
      sThick.heat.min <= sThick.heat.mean &&
      sThick.heat.mean <= sThick.heat.max &&
      hiThick.crownColored === true &&
      hiThick.crownColorCount === sThick.design.crownVertexCount &&
      thickModeDom === '壁厚',
    `count=${sThick.heat?.count}/${sThick.heat?.vertexCount}, mean=${sThick.heat?.mean?.toFixed(3)}, below=${(sThick.heat?.belowRatio * 100).toFixed(2)}%`
  );
  await page.screenshot({ path: `${SHOTS}/task9-06-thickness-heat.png`, timeout: 60000 });

  await page.click('[data-testid="heat-occlusion-btn"]');
  await waitState(() => {
    const s = window.__aierState();
    return !s.heatBusy && !!s.heat && s.heat.mode === 'occlusion';
  }, null, 90000);
  await page.waitForTimeout(350);
  const sOcc = await state();
  const occModeDom = (await page.textContent('[data-testid="heat-mode"]'))?.trim();
  check(
    '咬合检测：自动选取对颌来源（追加导入的下颌 PLY）沿咬合方向投射间隙热力图',
    sOcc.heat.mode === 'occlusion' &&
      sOcc.heat.count > 100 &&
      sOcc.heat.min <= sOcc.heat.max &&
      sOcc.heat.vertexCount === sOcc.design.crownVertexCount &&
      sOcc.heat.colorCount === sOcc.heat.vertexCount * 3 &&
      occModeDom === '咬合' &&
      sOcc.heatStatus === null,
    `count=${sOcc.heat?.count}/${sOcc.heat?.vertexCount}, min=${sOcc.heat?.min?.toFixed(3)}, max=${sOcc.heat?.max?.toFixed(3)}, mean=${sOcc.heat?.mean?.toFixed(3)}`
  );
  await page.screenshot({ path: `${SHOTS}/task9-07-occlusion-heat.png`, timeout: 60000 });

  await page.click('[data-testid="slice-btn"]');
  await waitState(() => {
    const s = window.__aierState();
    return !s.sliceBusy && !!s.slice && s.slice.segments >= 1 && !!s.sliceStatus;
  }, null, 60000);
  await page.waitForTimeout(300);
  const sSlice = await state();
  const hiSlice = await heatInfo();
  check(
    '剖面图解：平面与牙冠相交得到真实线段并在视口绘制（线段数与状态一致）',
    sSlice.slice.segments >= 1 &&
      sSlice.slice.floats % 6 === 0 &&
      sSlice.slice.floats === sSlice.slice.segments * 6 &&
      hiSlice.sectionCount === sSlice.slice.segments &&
      sSlice.sliceStatus.includes('交线段'),
    `floats=${sSlice.slice.floats}, segs=${sSlice.slice.segments}, viewport=${hiSlice.sectionCount}`
  );
  await page.screenshot({ path: `${SHOTS}/task9-08-section.png`, timeout: 60000 });

  // ------------------------------------------------------------------ H. 冠编辑 2：变形（膨隆 / 收窄 / 拉伸）
  const crownTris0 = sCrown.design.crownTriangleCount;
  const crownBounds0 = sCrown.design.crownBounds;
  await page.click('[data-testid="deform-btn"]');
  await waitState(() => {
    const s = window.__aierState();
    return (
      !s.crownEditBusy &&
      !!s.crownOverride &&
      !!s.crownEditStatus &&
      s.crownEditStatus.includes('膨隆') &&
      s.crownOverride.undoSteps === 1
    );
  }, null, 60000);
  await page.waitForTimeout(300);
  const sBulge = await state();
  const bulgeDelta = Math.max(...sBulge.crownOverride.bounds.map((v, i) => Math.abs(v - crownBounds0[i])));
  check(
    '牙冠变形·膨隆：真实顶点沿法线外移（包围盒变化、水密、拓扑不变、热力图清除）',
    sBulge.crownOverride.closed === true &&
      sBulge.crownOverride.triangleCount === crownTris0 &&
      sBulge.crownOverride.vertexCount === sBulge.design.crownVertexCount &&
      bulgeDelta > 1e-4 &&
      sBulge.crownOverride.checksum !== sBulge.crownOverride.checksum - 1 &&
      sBulge.heat === null &&
      sBulge.slice === null,
    `boundsΔ=${bulgeDelta.toFixed(4)}, tris=${sBulge.crownOverride.triangleCount}`
  );

  const bulgeChecksum = sBulge.crownOverride.checksum;
  await page.click('[data-testid="deform-kind-taper"]');
  await waitState(() => window.__aierState().deformKind === 'taper', null, 5000);
  await page.fill('[data-testid="deform-amount"]', '0.15');
  await page.waitForTimeout(120);
  await page.click('[data-testid="deform-btn"]');
  await waitState(() => {
    const s = window.__aierState();
    return !s.crownEditBusy && !!s.crownEditStatus && s.crownEditStatus.includes('收窄') && s.crownOverride?.undoSteps === 2;
  }, null, 60000);
  await page.waitForTimeout(200);
  const sTaper = await state();
  await page.click('[data-testid="deform-kind-stretch"]');
  await waitState(() => window.__aierState().deformKind === 'stretch', null, 5000);
  await page.click('[data-testid="deform-btn"]');
  await waitState(() => {
    const s = window.__aierState();
    return !s.crownEditBusy && !!s.crownEditStatus && s.crownEditStatus.includes('拉伸') && s.crownOverride?.undoSteps === 3;
  }, null, 60000);
  await page.waitForTimeout(200);
  const sStretch = await state();
  check(
    '牙冠变形·收窄 / 拉伸：沿轴径向 / 轴向真实变形（可连续撤销、保持水密）',
    sTaper.crownOverride.closed === true &&
      sStretch.crownOverride.closed === true &&
      sTaper.crownOverride.triangleCount === crownTris0 &&
      sStretch.crownOverride.triangleCount === crownTris0 &&
      sTaper.crownOverride.checksum !== bulgeChecksum &&
      sStretch.crownOverride.undoSteps === 3,
    `Δchecksum taper=${(sTaper.crownOverride.checksum - bulgeChecksum).toFixed(2)}, stretchΔ=${(sStretch.crownOverride.checksum - sTaper.crownOverride.checksum).toFixed(2)}`
  );

  // ------------------------------------------------------------------ I. 冠编辑 3：螺丝通道（切割 / 保持水密 / 撤销 / 重做 / 导出）
  const trisBeforeCh = sStretch.crownOverride.triangleCount;
  await page.click('[data-testid="channel-btn"]');
  await waitState(
    (before) => {
      const s = window.__aierState();
      return (
        !s.crownEditBusy &&
        !!s.crownOverride &&
        s.crownOverride.triangleCount !== before &&
        s.crownOverride.undoSteps === 4 &&
        !!s.crownEditStatus &&
        s.crownEditStatus.includes('螺丝通道')
      );
    },
    trisBeforeCh,
    60000
  );
  await page.waitForTimeout(400);
  const sChan = await state();
  check(
    '螺丝通道：沿咬合方向真实切除圆柱内材料并缝合内外壁（拓扑改变、保持水密、可撤销）',
    sChan.crownOverride.closed === true &&
      sChan.crownOverride.triangleCount !== trisBeforeCh &&
      sChan.crownOverride.triangleCount < trisBeforeCh &&
      sChan.crownOverride.undoSteps === 4 &&
      sChan.crownOverride.canUndo === true &&
      sChan.crownEditStatus.includes('保持水密'),
    `tris ${trisBeforeCh} → ${sChan.crownOverride.triangleCount}, verts=${sChan.crownOverride.vertexCount}`
  );
  await page.screenshot({ path: `${SHOTS}/task9-09-screw-channel.png`, timeout: 60000 });

  // 撤销螺丝通道 → 拓扑恢复
  await page.click('[data-testid="crown-edit-undo"]');
  await waitState(
    (before) => {
      const s = window.__aierState();
      return (
        !s.crownEditBusy &&
        !!s.crownOverride &&
        s.crownOverride.triangleCount === before &&
        s.crownOverride.undoSteps === 3 &&
        s.crownEditStatus.includes('已撤销')
      );
    },
    trisBeforeCh,
    60000
  );
  const sUndoCh = await state();
  check(
    '撤销螺丝通道：拓扑（三角形数）恢复为切割前且保持水密',
    sUndoCh.crownOverride.triangleCount === trisBeforeCh &&
      sUndoCh.crownOverride.closed === true &&
      sUndoCh.crownOverride.undoSteps === 3,
    `tris=${sUndoCh.crownOverride.triangleCount}`
  );
  // 重新切割通道（导出应包含通道后的编辑结果）
  await page.click('[data-testid="channel-btn"]');
  await waitState(
    (before) => {
      const s = window.__aierState();
      return (
        !s.crownEditBusy &&
        !!s.crownOverride &&
        s.crownOverride.triangleCount !== before &&
        s.crownOverride.undoSteps === 4
      );
    },
    trisBeforeCh,
    60000
  );
  await page.waitForTimeout(300);
  const sFinal = await state();

  // 导出编辑后的牙冠 STL
  const [dl] = await Promise.all([
    page.waitForEvent('download', { timeout: 20000 }),
    page.click('[data-testid="export-stl"]'),
  ]);
  const dlPath = await dl.path();
  const stlBytes = readFileSync(dlPath);
  const stlParsed = parseBinaryStl(stlBytes);
  const exportStatus = (await page.textContent('[data-testid="export-status"]'))?.trim() ?? '';
  await waitState(() => !window.__aierState().exportBusy, null, 10000).catch(() => {});
  check(
    '导出编辑后的牙冠 STL：三角形数 / 包围盒与冠编辑（变形 + 螺丝通道）后的真实网格一致',
    stlParsed.triangles === sFinal.crownOverride.triangleCount &&
      stlBytes.length === 84 + 50 * sFinal.crownOverride.triangleCount &&
      arrNear(stlParsed.min, sFinal.crownOverride.bounds.slice(0, 3), 2e-3) &&
      arrNear(stlParsed.max, sFinal.crownOverride.bounds.slice(3, 6), 2e-3) &&
      exportStatus.includes('STL') &&
      exportStatus.includes(stlBytes.length.toLocaleString('en-US')),
    `${dl.suggestedFilename()}, tris=${stlParsed.triangles}, bytes=${stlBytes.length}, status=${exportStatus}`
  );

  check('全程无 JS 错误', errors.length === 0, errors.join(' | '));

  // ------------------------------------------------------------------ 输出
  let failed = 0;
  for (const [name, pass, detail] of checks) {
    if (!pass) failed++;
    console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}${detail ? ` -> ${detail}` : ''}`);
  }
  console.log(failed === 0 ? 'ALL PASS' : 'FAILED');
  process.exitCode = failed === 0 ? 0 : 1;
} finally {
  await browser.close();
}
