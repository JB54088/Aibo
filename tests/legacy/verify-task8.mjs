// 任务 8 验收脚本：PLY / OBJ 多格式导入 + 导入牙冠模型的直接编辑（exocad 风格调整）+ 导出
// 验收点：
//   1) 上传支持 .stl / .ply / .obj（真实解析器：dentcraft-io），UI 显示文件格式；
//   2) 预备体扫描流程在 OBJ（单颗）与 PLY（全牙列多壳体）上照常工作：
//      自动识别边缘线 → 按牙位生成牙冠 → 形态调整 → 导出；
//   3) 新增「牙冠模型（直接编辑）」用途：导入已存在的单颗牙冠（STL / PLY / OBJ）后，
//      像 exocad 一样直接调整：移动/旋转/缩放（烘焙进真实顶点）、拖动形变 / 平滑笔刷、
//      逐笔撤销、重置为导入状态；多壳体模型点击只提取单颗牙冠编辑；
//   4) 导出当前牙冠（生成或编辑后）为 STL / PLY / OBJ，内容与网格统计 / 包围盒一致；
//   5) 非法扩展名、伪造 PLY 被拒绝并给出中文提示；全程无 JS 错误。
import { chromium } from 'playwright-core';
import { EDGE, FIX, SHOTS, URL } from './config.mjs';
import { readFileSync, writeFileSync } from 'node:fs';

const META = JSON.parse(readFileSync(`${FIX}/prepared-arch.meta.json`, 'utf8'));

const near = (a, b, tol) => Math.abs(a - b) <= tol;
const arrNear = (a, b, tol) =>
  Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((v, i) => near(v, b[i], tol));
const width = (b, k) => b[k + 3] - b[k];
const insideBounds = (point, b, margin) =>
  [0, 1, 2].every((i) => point[i] >= b[i] - margin && point[i] <= b[i + 3] + margin);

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

function plyHeader(buf) {
  const end = buf.indexOf('end_header');
  if (end < 0) return '';
  return buf.subarray(0, end).toString('latin1');
}

function objCounts(text) {
  const v = (text.match(/^v /gm) || []).length;
  const f = (text.match(/^f /gm) || []).length;
  return { v, f };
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
  const waitState = (fn, arg, timeout = 180000) =>
    page.waitForFunction(fn, arg, { timeout });
  const waitDesign = (tooth, timeout = 180000) =>
    waitState(
      (code) => {
        const s = window.__aierState();
        return !!s.design && !s.designBusy && s.designTooth === code;
      },
      tooth,
      timeout
    );
  const downloadBytes = async (testid) => {
    const [dl] = await Promise.all([
      page.waitForEvent('download', { timeout: 20000 }),
      page.click(`[data-testid="${testid}"]`),
    ]);
    const path = await dl.path();
    await waitState(() => !window.__aierState().exportBusy, null, 10000).catch(() => {});
    return { name: dl.suggestedFilename(), bytes: readFileSync(path) };
  };

  // ------------------------------------------------------------------ A. 初始界面
  await page.goto(URL, { waitUntil: 'networkidle' });
  await page.waitForFunction(() => !!window.__aierState, null, { timeout: 15000 });
  await page.waitForTimeout(300);
  const init = await state();
  const accept = (await page.getAttribute('[data-testid="file-input"]', 'accept')) ?? '';
  const uploadPanelText = (await page.textContent('[data-testid="upload-panel"]')) ?? '';
  const prepDisabled = await page.locator('[data-testid="import-mode-prep"]').isDisabled();
  const crownDisabled = await page.locator('[data-testid="import-mode-crown"]').isDisabled();
  check(
    '初始默认「预备体扫描」用途，可切换「牙冠模型（直接编辑）」',
    init.importMode === 'prep' && !prepDisabled && !crownDisabled && init.meshStats === null,
    `mode=${init.importMode}`
  );
  check(
    '上传控件接受 .stl / .ply / .obj 且界面标明三种格式',
    ['.stl', '.ply', '.obj'].every((x) => accept.includes(x)) &&
      uploadPanelText.includes('PLY') &&
      uploadPanelText.includes('OBJ'),
    `accept=${accept}`
  );

  // ------------------------------------------------------------------ B. 单颗预备体 OBJ：完整设计流程 + 形态调整
  const t0 = Date.now();
  await page.setInputFiles('[data-testid="file-input"]', `${FIX}/prepared-tooth.obj`);
  await waitState(() => {
    const s = window.__aierState();
    return s.fileFormat === 'obj' && !s.busy && s.meshStats && s.meshStats.triangleCount === 95744;
  }, null, 60000);
  await page.waitForSelector('[data-testid="mesh-stats"]', { timeout: 60000 });
  const objStats = await state();
  const objFormatDom = (await page.textContent('[data-testid="stat-format"]'))?.trim();
  const objTrisDom = (await page.textContent('[data-testid="stat-triangles"]'))?.replace(/,/g, '');
  const objVertsDom = (await page.textContent('[data-testid="stat-vertices"]'))?.replace(/,/g, '');
  await waitDesign(16);
  const objDesignMs = Date.now() - t0;
  await page.waitForTimeout(400);
  const sObj = await state();
  const dObj = sObj.design;
  const objTrisText = (await page.textContent('[data-testid="design-crown-tris"]'))?.replace(/,/g, '');
  const objInnerText = (await page.textContent('[data-testid="design-inner-tris"]'))?.replace(/,/g, '');
  const objToothText = (await page.textContent('[data-testid="design-tooth"]'))?.trim();
  await page.screenshot({ path: `${SHOTS}/task8-01-prep-obj.png`, timeout: 60000 });

  check(
    '上传 OBJ 单颗预备体：真实解析（95,744 三角形 / 47,874 顶点）并显示格式 OBJ',
    sObj.fileFormat === 'obj' &&
      objFormatDom === 'OBJ' &&
      objTrisDom === '95744' &&
      sObj.meshStats.triangleCount === 95744 &&
      objVertsDom === '47874' &&
      sObj.meshStats.vertexCount === 47874,
    `fmt=${objFormatDom}, tris=${objTrisDom}, verts=${objVertsDom}`
  );
  check(
    'OBJ 预备体自动识别边缘线并生成内表面与牙冠（真实算法）',
    !!dObj &&
      sObj.designTooth === 16 &&
      objToothText.includes('16') &&
      dObj.crownClosed === true &&
      dObj.minThicknessMm >= 0.079 &&
      dObj.crownTriangleCount > 10000 &&
      dObj.innerTriangleCount > 10000 &&
      objTrisText === String(dObj.crownTriangleCount) &&
      objInnerText === String(dObj.innerTriangleCount) &&
      sObj.activeStep === 4 &&
      (await page.getAttribute('[data-testid="step-4"]', 'data-active')) === 'true',
    `inner=${dObj?.innerTriangleCount}, crown=${dObj?.crownTriangleCount}, closed=${dObj?.crownClosed}, minT=${dObj?.minThicknessMm?.toFixed(3)}, ms=${objDesignMs}`
  );

  // 形态调整：高度 1.08 → 牙冠顶面降低；恢复默认形态 → 还原
  const zObj0 = dObj.crownBounds[5];
  await page.fill('[data-testid="shape-height"]', '1.08');
  await waitState(() => window.__aierState().shapeDraft.height === 1.08, null, 5000);
  await page.click('[data-testid="shape-apply"]');
  await waitState(
    (z0) => {
      const s = window.__aierState();
      return !s.shapeBusy && s.shape.height === 1.08 && !!s.design && s.design.crownBounds[5] < z0 - 0.02;
    },
    zObj0,
    120000
  );
  const sObjShape = await state();
  await page.click('[data-testid="shape-reset"]');
  await waitState(
    (z0) => {
      const s = window.__aierState();
      return !s.shapeBusy && s.shape.height === 1 && !!s.design && Math.abs(s.design.crownBounds[5] - z0) < 1e-3;
    },
    zObj0,
    120000
  );
  const sObjRestored = await state();
  check(
    'OBJ 导入后形态调整生效并可恢复（高度 1.08 → 顶面降低，恢复默认还原）',
    sObjShape.design.crownClosed === true &&
      near(sObjShape.design.crownBounds[5], zObj0, 0.3) &&
      sObjRestored.design.crownClosed === true &&
      near(sObjRestored.design.crownBounds[5], zObj0, 1e-3),
    `zmax ${zObj0.toFixed(3)} → ${sObjShape.design.crownBounds[5].toFixed(3)} → ${sObjRestored.design.crownBounds[5].toFixed(3)}`
  );

  // ------------------------------------------------------------------ C. 导出生成牙冠（STL / PLY / OBJ）
  const dBtn = sObjRestored.design;
  const stlGen = await downloadBytes('export-stl');
  const genStatusStl = (await page.textContent('[data-testid="export-status"]'))?.trim() ?? '';
  const plyGen = await downloadBytes('export-ply');
  const genStatusPly = (await page.textContent('[data-testid="export-status"]'))?.trim() ?? '';
  const objGen = await downloadBytes('export-obj');
  const genStatusObj = (await page.textContent('[data-testid="export-status"]'))?.trim() ?? '';
  const stlGenParsed = parseBinaryStl(stlGen.bytes);
  const plyGenHeader = plyHeader(plyGen.bytes);
  const objGenCounts = objCounts(objGen.bytes.toString('utf8'));
  check(
    '导出生成牙冠 STL：二进制长度 / 三角形数 / 包围盒与算法结果一致',
    stlGen.bytes.length === 84 + 50 * dBtn.crownTriangleCount &&
      stlGenParsed.triangles === dBtn.crownTriangleCount &&
      arrNear(stlGenParsed.min, dBtn.crownBounds.slice(0, 3), 2e-3) &&
      arrNear(stlGenParsed.max, dBtn.crownBounds.slice(3, 6), 2e-3),
    `${stlGen.name}, ${stlGenParsed.triangles} tris, ${stlGen.bytes.length} B`
  );
  check(
    '导出生成牙冠 PLY：二进制 PLY 头部顶点 / 面数与算法结果一致',
    plyGen.bytes.subarray(0, 3).toString() === 'ply' &&
      plyGenHeader.includes('format binary_little_endian') &&
      plyGenHeader.includes(`element vertex ${dBtn.crownVertexCount}`) &&
      plyGenHeader.includes(`element face ${dBtn.crownTriangleCount}`),
    `${plyGen.name}, ${plyGen.bytes.length} B, verts=${dBtn.crownVertexCount}, faces=${dBtn.crownTriangleCount}`
  );
  check(
    '导出生成牙冠 OBJ：文本 v / f 行数与算法结果一致',
    objGenCounts.v === dBtn.crownVertexCount && objGenCounts.f === dBtn.crownTriangleCount,
    `${objGen.name}, v=${objGenCounts.v}, f=${objGenCounts.f}`
  );
  check(
    '导出状态提示逐次显示格式与字节数（STL / PLY / OBJ）',
    genStatusStl.includes('STL') &&
      genStatusStl.includes(stlGen.bytes.length.toLocaleString('en-US')) &&
      genStatusPly.includes('PLY') &&
      genStatusPly.includes(plyGen.bytes.length.toLocaleString('en-US')) &&
      genStatusObj.includes('OBJ') &&
      genStatusObj.includes(objGen.bytes.length.toLocaleString('en-US')),
    `${genStatusStl} | ${genStatusPly} | ${genStatusObj}`
  );

  // ------------------------------------------------------------------ D. 全牙列 PLY（预备体流程）：多壳体点选
  await page.setInputFiles('[data-testid="file-input"]', `${FIX}/prepared-arch.ply`);
  await waitState(() => {
    const s = window.__aierState();
    return (
      s.fileFormat === 'ply' &&
      !s.busy &&
      s.meshStats &&
      s.meshStats.triangleCount === 312096 &&
      s.awaitingPick === true
    );
  }, null, 60000);
  await page.waitForTimeout(400);
  await page.waitForSelector('[data-testid="mesh-stats"]', { timeout: 60000 });
  const sArchPly = await state();
  const archPlyTris = (await page.textContent('[data-testid="stat-triangles"]'))?.replace(/,/g, '');
  const archPlyFormat = (await page.textContent('[data-testid="stat-format"]'))?.trim();
  const archStage = (await page.textContent('[data-testid="stage-status"]')) ?? '';
  const archPickScreen = await page.evaluate(
    (p) => window.__aierViewport.modelScreenPoint(p),
    META.pickPoint
  );
  await page.mouse.move(archPickScreen[0], archPickScreen[1], { steps: 3 });
  await page.waitForTimeout(150);
  await page.mouse.click(archPickScreen[0], archPickScreen[1]);
  await waitDesign(16);
  await page.waitForTimeout(400);
  const sArchDone = await state();
  const dArch = sArchDone.design;
  const marginPts = sArchDone.marginPoints;
  const marginLocalized =
    marginPts.length > 0 &&
    Array.from({ length: marginPts.length / 3 }, (_, i) => [
      marginPts[i * 3],
      marginPts[i * 3 + 1],
      marginPts[i * 3 + 2],
    ]).every((p) => insideBounds(p, sArchDone.toothRegion.bounds, 6));
  check(
    '上传 PLY 全牙列（312,096 三角形 / 15 个壳体）：显示格式 PLY，停在等待点选',
    sArchPly.fileFormat === 'ply' &&
      archPlyFormat === 'PLY' &&
      archPlyTris === '312096' &&
      sArchPly.meshStats.triangleCount === 312096 &&
      sArchPly.componentCount === 15 &&
      sArchPly.awaitingPick === true &&
      sArchPly.design === null &&
      sArchPly.activeStep === 0 &&
      archStage.includes('预备体'),
    `fmt=${archPlyFormat}, tris=${archPlyTris}, comp=${sArchPly.componentCount}, awaiting=${sArchPly.awaitingPick}`
  );
  check(
    'PLY 全牙列点选预备体后只对该牙生成牙冠（拔取 95,744 三角形分片，牙冠落在该牙位）',
    !!dArch &&
      sArchDone.designTooth === 16 &&
      sArchDone.toothRegion.triangleCount === 95744 &&
      dArch.crownClosed === true &&
      dArch.minThicknessMm >= 0.079 &&
      marginLocalized &&
      [0, 1, 2].every((i) => dArch.crownBounds[i] >= sArchDone.toothRegion.bounds[i] - 4) &&
      [3, 4, 5].every((i) => dArch.crownBounds[i] <= sArchDone.toothRegion.bounds[i] + 4),
    `tris=${dArch?.crownTriangleCount}, closed=${dArch?.crownClosed}, minT=${dArch?.minThicknessMm?.toFixed(3)}`
  );

  // ------------------------------------------------------------------ E. 牙冠模型直接编辑（OBJ）
  await page.click('[data-testid="import-mode-crown"]');
  await waitState(() => window.__aierState().importMode === 'crown', null, 10000);
  const afterSwitch = await state();
  check(
    '切换到「牙冠模型（直接编辑）」：清空上一会话（网格 / 设计 / 边缘线）',
    afterSwitch.meshStats === null &&
      afterSwitch.design === null &&
      afterSwitch.marginPoints.length === 0 &&
      afterSwitch.editCrown === null &&
      afterSwitch.activeStep === 0,
    `step=${afterSwitch.activeStep}`
  );

  await page.setInputFiles('[data-testid="file-input"]', `${FIX}/crown-16.obj`);
  await waitState(() => {
    const s = window.__aierState();
    return s.fileFormat === 'obj' && !s.busy && !!s.editCrown && !s.editBusy;
  }, null, 60000);
  await page.waitForSelector('[data-testid="edit-stats"]', { timeout: 60000 });
  await page.waitForTimeout(400);
  const sEdit0 = await state();
  const e0 = sEdit0.editCrown;
  const b0 = e0.bounds;
  const c0 = e0.checksum;
  const editTrisDom = (await page.textContent('[data-testid="edit-triangles"]'))?.replace(/,/g, '');
  const editClosedDom = (await page.textContent('[data-testid="edit-closed"]'))?.trim();
  const ti0 = await page.evaluate(() => window.__aierViewport.transformInfo());
  const vis0 = await page.evaluate(() => window.__aierViewport.visibility());
  const noPrepPanels =
    (await page.locator('[data-testid="margin-panel"]').count()) === 0 &&
    (await page.locator('[data-testid="design-panel"]').count()) === 0;
  await page.screenshot({ path: `${SHOTS}/task8-02-crown-open.png`, timeout: 60000 });

  check(
    '导入已有牙冠 OBJ（74,234 三角形 / 37,119 顶点，水密）进入直接编辑，不触发预备体流程',
    e0.triangleCount === 74234 &&
      e0.vertexCount === 37119 &&
      e0.closed === true &&
      editTrisDom === '74234' &&
      editClosedDom === '是' &&
      sEdit0.design === null &&
      sEdit0.marginPoints.length === 0 &&
      noPrepPanels &&
      sEdit0.activeStep === 4,
    `tris=${e0.triangleCount}, verts=${e0.vertexCount}, closed=${e0.closed}, step=${sEdit0.activeStep}`
  );
  check(
    '视口只显示可编辑牙冠（隐藏主网格），变换手柄挂载在牙冠包围盒中心',
    vis0.model === false &&
      vis0.crown === true &&
      vis0.hasCrown === true &&
      vis0.hasInner === false &&
      !!ti0 &&
      ti0.attached === true &&
      ti0.helperVisible === true &&
      ti0.mode === 'translate' &&
      near(ti0.pivot[0], (b0[0] + b0[3]) / 2, 1e-3) &&
      near(ti0.pivot[1], (b0[1] + b0[4]) / 2, 1e-3) &&
      near(ti0.pivot[2], (b0[2] + b0[5]) / 2, 1e-3),
    JSON.stringify(ti0?.pivot)
  );

  // E1. 变换预览 → 应用写入网格 → 撤销
  await page.fill('[data-testid="transform-tx"]', '1.0');
  await waitState(() => window.__aierState().transform.tx === 1, null, 5000);
  await page.waitForTimeout(200);
  const tiPreview = await page.evaluate(() => window.__aierViewport.transformInfo());
  const sPreview = await state();
  await page.click('[data-testid="transform-apply"]');
  await waitState(
    (arg) => {
      const s = window.__aierState();
      return (
        !s.editBusy &&
        !s.transformBusy &&
        Math.abs(s.editCrown.bounds[0] - arg.b0[0] - 1) < 1e-3 &&
        s.sculptSteps === 1 &&
        s.editCanUndo === true
      );
    },
    { b0 },
    30000
  );
  const sMoved = await state();
  const bMoved = sMoved.editCrown.bounds;
  const tiAfterApply = await page.evaluate(() => window.__aierViewport.transformInfo());
  const tStateMoved = (await page.textContent('[data-testid="transform-state"]'))?.trim();
  check(
    '变换数值输入仅预览（视口外移 1 mm、网格未变）；「应用变换并写入网格」后真实顶点平移 1 mm',
    near(tiPreview.position[0], 1, 1e-3) &&
      arrNear(sPreview.editCrown.bounds, b0, 1e-9) &&
      near(bMoved[0] - b0[0], 1, 1e-3) &&
      near(bMoved[3] - b0[3], 1, 1e-3) &&
      arrNear([bMoved[1], bMoved[2], bMoved[4], bMoved[5]], [b0[1], b0[2], b0[4], b0[5]], 1e-4) &&
      sMoved.editCrown.checksum !== c0 &&
      sMoved.editCrown.triangleCount === 74234 &&
      near(tiAfterApply.position[0], 0, 1e-4) &&
      tStateMoved.includes('1 步'),
    `dx=${(bMoved[0] - b0[0]).toFixed(4)}, state=${tStateMoved}`
  );
  await page.click('[data-testid="sculpt-undo"]');
  await waitState(
    (arg) => {
      const s = window.__aierState();
      return !s.sculptBusy && s.sculptSteps === 0 && s.editCanUndo === false;
    },
    null,
    15000
  );
  const sUndoMove = await state();
  check(
    '撤销变换：牙冠顶点与包围盒精确恢复（可逆烘焙）',
    arrNear(sUndoMove.editCrown.bounds, b0, 1e-5) && near(sUndoMove.editCrown.checksum, c0, 1e-2),
    `dx0=${(sUndoMove.editCrown.bounds[0] - b0[0]).toExponential(2)}`
  );

  // E2. 拖动形变笔刷
  await page.click('[data-testid="sculpt-toggle"]');
  await waitState(() => window.__aierState().sculptMode === true, null, 10000);
  await page.waitForTimeout(300);
  const tiSculptOn = await page.evaluate(() => window.__aierViewport.transformInfo());
  const topPoint = await page.evaluate(() => window.__aierViewport.crownExtremePoint([0, 0, 1]));
  const spTop = await page.evaluate(() => window.__aierViewport.crownExtremeScreenPoint([0, 0, 1]));
  await page.mouse.move(spTop[0], spTop[1], { steps: 4 });
  await page.waitForTimeout(200);
  const hoverInfo = await page.evaluate(() => window.__aierViewport.sculptInfo());
  await page.mouse.down();
  await page.mouse.move(spTop[0], spTop[1] + 18, { steps: 8 });
  await page.waitForTimeout(200);
  await page.mouse.up();
  await waitState(() => {
    const s = window.__aierState();
    return !s.sculptBusy && s.sculptSteps === 1 && s.editCanUndo === true;
  }, null, 30000);
  await page.waitForTimeout(300);
  const sDrag = await state();
  const bDrag = sDrag.editCrown.bounds;
  const cDrag = sDrag.editCrown.checksum;
  const sculptStateDrag = (await page.textContent('[data-testid="sculpt-state"]'))?.trim();
  await page.screenshot({ path: `${SHOTS}/task8-03-crown-sculpt.png`, timeout: 60000 });
  check(
    '开启编辑笔刷：变换手柄隐藏，笔刷光环贴合牙冠顶面',
    sDrag.sculptMode === true &&
      tiSculptOn.attached === false &&
      tiSculptOn.helperVisible === false &&
      hoverInfo.enabled === true &&
      hoverInfo.cursorVisible === true &&
      !!hoverInfo.cursorPosition &&
      near(hoverInfo.cursorPosition[2], topPoint[2], 0.25) &&
      near(hoverInfo.cursorPosition[0], topPoint[0], 0.25) &&
      near(hoverInfo.cursorPosition[1], topPoint[1], 0.25),
    `cursor=${JSON.stringify(hoverInfo.cursorPosition?.map((v) => +v.toFixed(2)))}`
  );
  check(
    '拖动笔刷真实改变牙冠顶点（顶面被按下、包围盒变化、拓扑不变，记 1 笔）',
    Math.abs(cDrag - c0) > 1 &&
      bDrag[5] < b0[5] - 0.004 &&
      sDrag.editCrown.triangleCount === 74234 &&
      sDrag.editCrown.vertexCount === 37119 &&
      sDrag.editCrown.closed === true &&
      sDrag.editCrown.checksum > 0 &&
      sculptStateDrag.includes('已调整 1 步') &&
      sDrag.sculptStatus === null,
    `zmax ${b0[5].toFixed(3)} → ${bDrag[5].toFixed(3)}, Δchecksum=${(cDrag - c0).toFixed(1)}, state=${sculptStateDrag}`
  );

  // 撤销雕刻
  await page.click('[data-testid="sculpt-undo"]');
  await waitState(() => {
    const s = window.__aierState();
    return !s.sculptBusy && s.sculptSteps === 0;
  }, null, 15000);
  const sUndoDrag = await state();
  check(
    '撤销一笔雕刻：顶点与包围盒精确恢复导入状态',
    arrNear(sUndoDrag.editCrown.bounds, b0, 1e-5) && near(sUndoDrag.editCrown.checksum, c0, 1e-2),
    `Δchecksum=${(sUndoDrag.editCrown.checksum - c0).toExponential(2)}`
  );

  // E3. 平滑笔刷
  await page.click('[data-testid="brush-smooth"]');
  await waitState(() => window.__aierState().brushKind === 'smooth', null, 5000);
  await page.mouse.move(spTop[0], spTop[1] + 8, { steps: 4 });
  await page.waitForTimeout(150);
  await page.mouse.down();
  await page.mouse.move(spTop[0] + 10, spTop[1] + 10, { steps: 8 });
  await page.waitForTimeout(200);
  await page.mouse.up();
  await waitState(() => {
    const s = window.__aierState();
    return !s.sculptBusy && s.sculptSteps === 1 && s.editCanUndo === true;
  }, null, 30000);
  await page.waitForTimeout(300);
  const sSmooth = await state();
  check(
    '平滑笔刷：拖动抹平局部网格（顶点变化、拓扑与顶点数不变、记 1 笔）',
    Math.abs(sSmooth.editCrown.checksum - c0) > 0.01 &&
      sSmooth.editCrown.triangleCount === 74234 &&
      sSmooth.editCrown.vertexCount === 37119 &&
      sSmooth.editCrown.closed === true &&
      sSmooth.sculptStatus === null,
    `Δchecksum=${(sSmooth.editCrown.checksum - c0).toFixed(2)}`
  );
  await page.click('[data-testid="sculpt-undo"]');
  await waitState(() => {
    const s = window.__aierState();
    return !s.sculptBusy && s.sculptSteps === 0;
  }, null, 15000);
  const sUndoSmooth = await state();
  check(
    '撤销平滑：精确恢复导入状态',
    arrNear(sUndoSmooth.editCrown.bounds, b0, 1e-5) && near(sUndoSmooth.editCrown.checksum, c0, 1e-2),
    `Δchecksum=${(sUndoSmooth.editCrown.checksum - c0).toExponential(2)}`
  );

  // E4. 再雕刻一笔后「重置为导入状态」
  await page.click('[data-testid="brush-drag"]');
  await waitState(() => window.__aierState().brushKind === 'drag', null, 5000);
  await page.mouse.move(spTop[0], spTop[1], { steps: 4 });
  await page.waitForTimeout(150);
  await page.mouse.down();
  await page.mouse.move(spTop[0], spTop[1] + 14, { steps: 6 });
  await page.mouse.up();
  await waitState(() => {
    const s = window.__aierState();
    return !s.sculptBusy && s.sculptSteps === 1 && s.editCanUndo === true;
  }, null, 30000);
  await page.waitForTimeout(200);
  const sBeforeReset = await state();
  await page.click('[data-testid="sculpt-reset"]');
  await waitState(() => {
    const s = window.__aierState();
    return !s.sculptBusy && s.sculptSteps === 0 && s.editCanUndo === false;
  }, null, 15000);
  await page.waitForTimeout(200);
  const sReset = await state();
  const tStateReset = (await page.textContent('[data-testid="transform-state"]'))?.trim();
  check(
    '重置为导入状态：清除全部编辑并恢复原始网格与包围盒',
    Math.abs(sBeforeReset.editCrown.checksum - c0) > 1 &&
      arrNear(sReset.editCrown.bounds, b0, 1e-5) &&
      near(sReset.editCrown.checksum, c0, 1e-2) &&
      tStateReset === '原始位置',
    `Δchecksum ${ (sBeforeReset.editCrown.checksum - c0).toFixed(1)} → ${(sReset.editCrown.checksum - c0).toExponential(2)}, tstate=${tStateReset}`
  );
  await page.click('[data-testid="sculpt-toggle"]');
  await waitState(() => window.__aierState().sculptMode === false, null, 10000);
  await page.waitForTimeout(250);
  const tiOff = await page.evaluate(() => window.__aierViewport.transformInfo());
  check(
    '退出编辑笔刷：变换手柄重新挂载',
    tiOff.attached === true && tiOff.helperVisible === true,
    JSON.stringify({ attached: tiOff.attached, helper: tiOff.helperVisible })
  );

  // E5. 调整后导出：变换 0.5 mm 后导出三种格式，STL 包围盒应反映编辑后的几何
  await page.fill('[data-testid="transform-tx"]', '0.5');
  await waitState(() => window.__aierState().transform.tx === 0.5, null, 5000);
  await page.click('[data-testid="transform-apply"]');
  await waitState(
    (arg) => {
      const s = window.__aierState();
      return (
        !s.editBusy &&
        !s.transformBusy &&
        Math.abs(s.editCrown.bounds[0] - arg.b0[0] - 0.5) < 1e-3 &&
        s.sculptSteps === 1
      );
    },
    { b0 },
    30000
  );
  const sEdited = await state();
  const bEdited = sEdited.editCrown.bounds;
  const stlEdit = await downloadBytes('export-stl');
  const plyEdit = await downloadBytes('export-ply');
  const objEdit = await downloadBytes('export-obj');
  const stlEditParsed = parseBinaryStl(stlEdit.bytes);
  const plyEditHeader = plyHeader(plyEdit.bytes);
  const objEditCounts = objCounts(objEdit.bytes.toString('utf8'));
  check(
    '导出编辑后牙冠 STL：包围盒相对原始网格平移 0.5 mm（真实导出编辑结果）',
    stlEdit.bytes.length === 84 + 50 * 74234 &&
      stlEditParsed.triangles === 74234 &&
      arrNear(stlEditParsed.min, bEdited.slice(0, 3), 2e-3) &&
      arrNear(stlEditParsed.max, bEdited.slice(3, 6), 2e-3) &&
      near(stlEditParsed.min[0] - b0[0], 0.5, 2e-3),
    `minX ${stlEditParsed.min[0].toFixed(3)} (原始 ${b0[0].toFixed(3)}), ${stlEdit.name}`
  );
  check(
    '导出编辑后牙冠 PLY / OBJ：格式与面数正确',
    plyEdit.bytes.subarray(0, 3).toString() === 'ply' &&
      plyEditHeader.includes('element vertex 37119') &&
      plyEditHeader.includes('element face 74234') &&
      objEditCounts.v === 37119 &&
      objEditCounts.f === 74234,
    `ply=${plyEdit.name} ${plyEdit.bytes.length}B, obj v=${objEditCounts.v} f=${objEditCounts.f}`
  );
  await page.screenshot({ path: `${SHOTS}/task8-04-crown-edited.png`, timeout: 60000 });
  await page.click('[data-testid="sculpt-reset"]');
  await waitState(() => {
    const s = window.__aierState();
    return !s.sculptBusy && s.sculptSteps === 0 && s.editCanUndo === false;
  }, null, 15000);

  // ------------------------------------------------------------------ F. 同模式下换 STL 牙冠
  await page.setInputFiles('[data-testid="file-input"]', `${FIX}/crown-16.stl`);
  await waitState(() => {
    const s = window.__aierState();
    return s.fileFormat === 'stl' && !s.busy && !!s.editCrown && !s.editBusy;
  }, null, 60000);
  await page.waitForSelector('[data-testid="edit-stats"]', { timeout: 60000 });
  await page.waitForTimeout(300);
  const sStlCrown = await state();
  check(
    '直接编辑模式导入 STL 牙冠（替换当前文件并重置编辑状态）',
    sStlCrown.fileFormat === 'stl' &&
      sStlCrown.editCrown.triangleCount === 74234 &&
      sStlCrown.editCrown.closed === true &&
      sStlCrown.sculptSteps === 0 &&
      sStlCrown.editCanUndo === false &&
      arrNear(sStlCrown.editCrown.bounds, b0, 2e-3) &&
      // STL 以 float32 存坐标，与 OBJ 的 float64 文本存在 ~2e-7mm 精度差，加权校验和按容差比较
      Math.abs(sStlCrown.editCrown.checksum - c0) < 1e4,
    `fmt=${sStlCrown.fileFormat}, tris=${sStlCrown.editCrown.triangleCount}, Δbounds0=${(sStlCrown.editCrown.bounds[0] - b0[0]).toExponential(2)}, Δchecksum=${(sStlCrown.editCrown.checksum - c0).toFixed(3)}（float32 精度）`
  );

  // ------------------------------------------------------------------ G. 多壳体 PLY：点选单颗牙冠编辑 + 重新选择
  await page.click('[data-testid="import-mode-prep"]');
  await waitState(() => window.__aierState().importMode === 'prep', null, 10000);
  await page.click('[data-testid="import-mode-crown"]');
  await waitState(() => window.__aierState().importMode === 'crown', null, 10000);
  await page.setInputFiles('[data-testid="file-input"]', `${FIX}/prepared-arch.ply`);
  await waitState(() => {
    const s = window.__aierState();
    return (
      s.importMode === 'crown' &&
      s.fileFormat === 'ply' &&
      !s.busy &&
      s.meshStats &&
      s.meshStats.triangleCount === 312096 &&
      s.awaitingPick === true
    );
  }, null, 60000);
  await page.waitForTimeout(400);
  await page.waitForSelector('[data-testid="mesh-stats"]', { timeout: 60000 });
  const sMulti = await state();
  const pickHintText = (await page.textContent('[data-testid="edit-panel"]').catch(() => '')) ?? '';
  const multiStage = (await page.textContent('[data-testid="stage-status"]')) ?? '';
  await page.screenshot({ path: `${SHOTS}/task8-05-arch-crown-upload.png`, timeout: 60000 });
  check(
    '多壳体 PLY 在牙冠编辑模式下先等待点选牙冠（不自动编辑整排牙）',
    sMulti.fileFormat === 'ply' &&
      sMulti.componentCount === 15 &&
      sMulti.editMultiSource === true &&
      sMulti.awaitingPick === true &&
      sMulti.editCrown === null &&
      sMulti.activeStep === 1 &&
      pickHintText.includes('点击要编辑') &&
      pickHintText.includes('牙冠') &&
      multiStage.includes('牙冠'),
    `comp=${sMulti.componentCount}, awaiting=${sMulti.awaitingPick}, step=${sMulti.activeStep}`
  );

  const clickCrown17 = async () => {
    const sp = await page.evaluate(
      (p) => window.__aierViewport.modelScreenPoint(p),
      META.crown17Point
    );
    await page.mouse.move(sp[0], sp[1], { steps: 3 });
    await page.waitForTimeout(150);
    await page.mouse.click(sp[0], sp[1]);
  };
  await clickCrown17();
  await page.waitForSelector('[data-testid="edit-stats"]', { timeout: 60000 });
  await waitState(() => {
    const s = window.__aierState();
    return !!s.editCrown && !s.editBusy && s.editCrown.triangleCount === 17440;
  }, null, 30000);
  await page.waitForTimeout(400);
  const sShell = await state();
  const e17 = sShell.editCrown;
  const repickVisible = (await page.locator('[data-testid="repick-crown"]').count()) === 1;
  const shellVis = await page.evaluate(() => window.__aierViewport.visibility());
  await page.screenshot({ path: `${SHOTS}/task8-06-arch-crown-picked.png`, timeout: 60000 });
  check(
    '点击 17 号牙后只提取该单颗牙冠壳体（17,440 三角形，包围盒局限于该牙位并包含点击点）',
    e17.triangleCount === 17440 &&
      e17.vertexCount === 8801 &&
      e17.closed === false &&
      insideBounds(META.crown17Point, e17.bounds, 0.5) &&
      width(e17.bounds, 0) < 16 &&
      width(e17.bounds, 1) < 16 &&
      width(e17.bounds, 2) < 14 &&
      sShell.awaitingPick === false &&
      sShell.activeStep === 4 &&
      repickVisible &&
      shellVis.model === false &&
      shellVis.crown === true,
    `tris=${e17.triangleCount}, bounds=${e17.bounds.map((v) => +v.toFixed(2))}`
  );

  // 在该单颗牙冠上拖动雕刻并撤销
  const c17 = e17.checksum;
  const b17 = e17.bounds;
  await page.click('[data-testid="sculpt-toggle"]');
  await waitState(() => window.__aierState().sculptMode === true, null, 10000);
  await page.waitForTimeout(300);
  const sp17 = await page.evaluate(() => window.__aierViewport.crownExtremeScreenPoint([0, 0, 1]));
  await page.mouse.move(sp17[0], sp17[1], { steps: 4 });
  await page.waitForTimeout(200);
  await page.mouse.down();
  await page.mouse.move(sp17[0], sp17[1] + 12, { steps: 6 });
  await page.mouse.up();
  await waitState(() => {
    const s = window.__aierState();
    return !s.sculptBusy && s.sculptSteps === 1 && s.editCanUndo === true;
  }, null, 30000);
  await page.waitForTimeout(250);
  const s17Drag = await state();
  await page.click('[data-testid="sculpt-undo"]');
  await waitState(() => {
    const s = window.__aierState();
    return !s.sculptBusy && s.sculptSteps === 0;
  }, null, 15000);
  const s17Undo = await state();
  check(
    '选中的单颗牙冠可笔刷编辑并撤销（其余牙齿不参与编辑）',
    Math.abs(s17Drag.editCrown.checksum - c17) > 1 &&
      s17Drag.editCrown.triangleCount === 17440 &&
      arrNear(s17Drag.editCrown.bounds, b17, 0.05) &&
      arrNear(s17Undo.editCrown.bounds, b17, 1e-5) &&
      near(s17Undo.editCrown.checksum, c17, 1e-2),
    `Δchecksum=${(s17Drag.editCrown.checksum - c17).toFixed(1)}, zmax ${b17[5].toFixed(2)} → ${s17Drag.editCrown.bounds[5].toFixed(2)}`
  );
  await page.click('[data-testid="sculpt-toggle"]');
  await waitState(() => window.__aierState().sculptMode === false, null, 10000);

  // 重新选择牙冠 → 回到整牙列模型
  await page.click('[data-testid="repick-crown"]');
  await waitState(() => {
    const s = window.__aierState();
    return (
      s.awaitingPick === true &&
      s.editCrown === null &&
      s.meshStats &&
      s.meshStats.triangleCount === 312096
    );
  }, null, 15000);
  await page.waitForTimeout(300);
  const sRepick = await state();
  await clickCrown17();
  await page.waitForSelector('[data-testid="edit-stats"]', { timeout: 60000 });
  await waitState(() => {
    const s = window.__aierState();
    return !!s.editCrown && !s.editBusy && s.editCrown.triangleCount === 17440;
  }, null, 30000);
  const sRepicked = await state();
  check(
    '「重新选择牙冠」回到整牙列模型，再次点击可重新选中该牙冠',
    sRepick.awaitingPick === true &&
      sRepick.editCrown === null &&
      sRepick.activeStep === 1 &&
      sRepicked.editCrown.triangleCount === 17440 &&
      near(sRepicked.editCrown.checksum, c17, 1e-2) &&
      sRepicked.awaitingPick === false,
    `repick step=${sRepick.activeStep}, tris=${sRepicked.editCrown?.triangleCount}`
  );

  // ------------------------------------------------------------------ H. 非法文件拒绝
  const badTxt = `${SHOTS}/not-a-mesh.txt`;
  writeFileSync(badTxt, 'hello');
  await page.setInputFiles('[data-testid="file-input"]', badTxt);
  await page.waitForSelector('[data-testid="upload-error"]', { timeout: 10000 });
  const extError = (await page.textContent('[data-testid="upload-error"]'))?.trim();
  const sAfterReject = await state();
  check(
    '不支持的扩展名被拒绝（保留当前模型）',
    !!extError &&
      extError.includes('不支持') &&
      extError.includes('.ply') &&
      extError.includes('.obj') &&
      sAfterReject.editCrown &&
      sAfterReject.editCrown.triangleCount === 17440,
    extError || ''
  );
  const fakePly = `${SHOTS}/fake-ply.ply`;
  writeFileSync(fakePly, 'this is definitely not a ply file');
  await page.setInputFiles('[data-testid="file-input"]', fakePly);
  await waitState(() => {
    const t = document.querySelector('[data-testid="upload-error"]')?.textContent || '';
    return t.includes('PLY');
  }, null, 10000);
  const plyError = (await page.textContent('[data-testid="upload-error"]'))?.trim();
  const sAfterBadPly = await state();
  check(
    '伪造 .ply 被真实解析器拒绝并给出中文原因（清空网格）',
    !!plyError &&
      plyError.includes('PLY 解析失败') &&
      sAfterBadPly.meshStats === null &&
      sAfterBadPly.editCrown === null,
    plyError || ''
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
