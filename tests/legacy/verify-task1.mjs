// 任务 1 验收脚本：在真实浏览器里验证 WASM 核心（Web Worker）可加载、可调用。
import { chromium } from 'playwright-core';
import { EDGE, SHOTS, URL } from './config.mjs';

const browser = await chromium.launch({
  executablePath: EDGE,
  headless: true,
  args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--no-sandbox'],
});

try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const errors = [];
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(`console: ${m.text()}`);
  });
  page.on('response', (r) => {
    if (r.status() >= 400) errors.push(`http ${r.status()}: ${r.url()}`);
  });

  await page.goto(URL, { waitUntil: 'networkidle' });
  await page.waitForSelector('[data-testid="core-version"]', { timeout: 15000 });
  // 等待 Worker 返回版本号（元素本身在首帧就存在，内容为占位符）
  await page.waitForFunction(
    () => (document.querySelector('[data-testid="core-version"]')?.textContent ?? '').includes('0.1.0'),
    { timeout: 15000 }
  );

  const version = (await page.textContent('[data-testid="core-version"]'))?.trim();
  const ping = (await page.textContent('[data-testid="core-ping"]'))?.trim();
  const body = await page.textContent('body');

  await page.screenshot({ path: `${SHOTS}/task1-core.png` });

  const checks = [
    ['核心版本 = 0.1.0', (version || '').includes('0.1.0'), `got ${version}`],
    ['ping 往返 = pong:42', ping === 'pong:42', `got ${ping}`],
    ['算法栈包含 dentcraft-design', body.includes('dentcraft-design'), 'stack text'],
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
