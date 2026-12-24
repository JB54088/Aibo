// 任务 2 验收脚本：真实 STL 上传 → WASM 解析 → Three.js 显示 → 交互 → 非法文件拒绝。
import { chromium } from 'playwright-core';
import { EDGE, SHOTS, URL } from './config.mjs';
import { readFileSync, writeFileSync } from 'node:fs';

const STL = process.env.AIER_STL;
if (!STL) throw new Error('Set AIER_STL to the path of the original binary STL sample.');

// 从二进制 STL 头部计算三角形数量（独立于 WASM 算法，作为对照基准）
const stlBytes = readFileSync(STL);
const expectedTriangles = stlBytes.readUInt32LE(80);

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
  await page.waitForSelector('[data-testid="core-version"]');

  // 1. 非法文件：扩展名错误
  const badTxt = `${SHOTS}/not-a-mesh.txt`;
  writeFileSync(badTxt, 'hello');
  await page.setInputFiles('[data-testid="file-input"]', badTxt);
  await page.waitForSelector('[data-testid="upload-error"]');
  const extError = (await page.textContent('[data-testid="upload-error"]'))?.trim();

  // 2. 非法文件：扩展名是 .stl 但内容不是 STL（考验真实解析器）
  const fakeStl = `${SHOTS}/fake.stl`;
  writeFileSync(fakeStl, 'this is not an stl file at all');
  await page.setInputFiles('[data-testid="file-input"]', fakeStl);
  await page.waitForFunction(
    () => (document.querySelector('[data-testid="upload-error"]')?.textContent || '').includes('STL'),
    null,
    { timeout: 5000 }
  );
  const parseError = (await page.textContent('[data-testid="upload-error"]'))?.trim();

  // 3. 真实 STL：先清掉错误状态（重新上传会覆盖）
  await page.setInputFiles('[data-testid="file-input"]', STL);
  await page.waitForSelector('[data-testid="mesh-stats"]', { timeout: 30000 });
  await page.waitForTimeout(600);

  const triangles = (await page.textContent('[data-testid="stat-triangles"]'))?.replace(/,/g, '');
  const vertices = (await page.textContent('[data-testid="stat-vertices"]'))?.replace(/,/g, '');
  const sizeText = (await page.textContent('[data-testid="stat-size"]'))?.trim();
  const errorStillVisible = await page.locator('[data-testid="upload-error"]').count();
  const hasCanvas = await page.locator('.viewport canvas').count();

  await page.screenshot({ path: `${SHOTS}/task2-stl.png` });

  // 4. 交互：拖动旋转 / 滚轮缩放 → 画面应发生变化
  const canvas = page.locator('.viewport canvas');
  const box = await canvas.boundingBox();
  if (!box) throw new Error('no canvas box');
  const cx = box.x + box.width / 2;
  const cy = box.y + box.height / 2;

  const shotBefore = await canvas.screenshot();
  await page.mouse.move(cx, cy);
  await page.mouse.down();
  await page.mouse.move(cx + 120, cy + 60, { steps: 8 });
  await page.mouse.up();
  await page.waitForTimeout(500);
  const shotAfterRotate = await canvas.screenshot();
  await page.mouse.move(cx, cy);
  await page.mouse.wheel(0, -400);
  await page.waitForTimeout(500);
  const shotAfterZoom = await canvas.screenshot();

  const rotateChanged = !shotBefore.equals(shotAfterRotate);
  const zoomChanged = !shotAfterRotate.equals(shotAfterZoom);

  const checks = [
    ['非 .stl 扩展名被拒绝', !!extError && extError.includes('不支持'), extError || ''],
    ['伪造 .stl 被解析器拒绝', !!parseError && parseError.includes('STL'), parseError || ''],
    [`三角形数与源文件一致 (${expectedTriangles})`, Number(triangles) === expectedTriangles, `got ${triangles}`],
    ['顶点数 > 0', Number(vertices) > 0, `got ${vertices}`],
    ['包围盒尺寸显示三项', /^[\d.]+ × [\d.]+ × [\d.]+$/.test(sizeText || ''), sizeText || ''],
    ['成功导入后错误提示消失', errorStillVisible === 0, `count=${errorStillVisible}`],
    ['3D 画布已创建', hasCanvas === 1, `count=${hasCanvas}`],
    ['鼠标拖动旋转改变画面', rotateChanged, ''],
    ['滚轮缩放改变画面', zoomChanged, ''],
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
