// 用法（Windows PowerShell）：node scripts/visual/preview-first-pan.mjs baseline test-results/first-pan-visual/baseline-build
// 调整并构建后运行 node scripts/visual/preview-first-pan.mjs after；仅在宿主机串行启动隔离的桌面实例。
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { access, copyFile, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { _electron } from '@playwright/test';

const [label = 'after', appDir = '.'] = process.argv.slice(2);
if (!/^[a-zA-Z0-9_-]+$/.test(label)) throw Error('请输入截图轮次，例如 baseline 或 after');
const repo = process.cwd(), build = path.resolve(appDir), output = path.resolve('test-results/first-pan-visual', label);
const executablePath = createRequire(import.meta.url)('electron');
await mkdir(output, { recursive: true });
if (build !== repo) {
  // 旧构建只保存应用产物，通过目录联接使用同一套桌面媒体工具。
  for (const name of ['vendor', 'build']) {
    try { await access(path.join(build, name)); } catch { await symlink(path.resolve(name), path.join(build, name), 'junction'); }
  }
}

async function seed(root) {
  const folder = path.join(root, 'projects', 'fieldwork');
  for (const child of ['assets', 'recovery', 'cache']) await mkdir(path.join(folder, child), { recursive: true });
  const uuid = n => '46a2d240-6141-4e95-9ab1-' + String(n).padStart(12, '0');
  await copyFile(path.join(repo, 'tests/fixtures/sample.png'), path.join(folder, 'assets/location.png'));
  const doc = { schemaVersion: 6, id: uuid(1), name: '车站采访 · 现场记录', revision: 0, camera: { x: 0, y: 0, scale: 1 }, groups: [], notes: [], connections: [], markers: [],
    assets: [{ id: uuid(2), kind: 'image', path: 'assets/location.png', name: '现场参考图', status: 'ready' }],
    objects: [{ id: uuid(3), kind: 'image', assetId: uuid(2), x: 130, y: 190, width: 230, height: 150, groupId: null }] };
  for (const [i, title] of ['采访提纲', '进站前录制三十秒环境声', '核对受访者授权与素材编号'].entries()) {
    doc.objects.push({ id: uuid(i + 4), kind: 'rectangle', groupId: null, x: 80 + i * 230, y: 55, width: 205, height: 82, fill: '#e8effa', stroke: '#47668a', text: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: title }] }] } });
  }
  await writeFile(path.join(folder, 'project.json'), JSON.stringify(doc));
  return folder;
}

for (const scale of [1, 1.5]) for (const theme of ['light', 'dark']) {
  const id = theme + '-' + scale * 100, root = await mkdtemp(path.join(os.tmpdir(), 'workbench-visual-pan-'));
  const folder = await seed(root), env = { ...process.env, WORKBENCH_E2E_ROOT: root };
  delete env.ELECTRON_RUN_AS_NODE;
  let app;
  try {
    app = await _electron.launch({ executablePath, args: ['--force-device-scale-factor=' + scale, build], env });
    const page = await app.firstWindow();
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1240, 760));
    const capture = async name => {
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      await page.screenshot({ path: path.join(output, id + '-' + name + '.png'), animations: 'allow', scale: 'device' });
    };
    await page.addInitScript(({ theme }) => {
      localStorage.setItem('workbench-theme', JSON.stringify({ mode: theme, forceMotion: false }));
      sessionStorage.removeItem('workbench-splash-shown');
    }, { theme });
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    const restart = async () => { await page.reload({ waitUntil: 'domcontentloaded' }); await page.locator('.splash').waitFor({ state: 'attached' }); };
    await restart();
    // 固定应用动画的时间轴，拍摄期间字体、视觉层及媒体的正常绘制继续运行。
    await page.waitForFunction(() => document.querySelector('.splash')?.getAnimations({ subtree: true }).length);
    for (const [name, ms] of [['early', 650], ['mid-1200', 1200], ['late-2600', 2600], ['complete', 3000]]) {
      await page.evaluate(time => { for (const anim of document.querySelector('.splash').getAnimations({ subtree: true })) { anim.pause(); anim.currentTime = time; } }, ms);
      await capture(name);
    }
    await page.locator('.splash').waitFor({ state: 'detached' });
    await capture('home');
    await restart(); await page.keyboard.press('Escape'); await page.locator('.splash').waitFor({ state: 'detached' });
    await page.keyboard.press('Tab');
    const focus = await page.evaluate(() => document.activeElement?.outerHTML.slice(0, 220));
    assert.ok(focus && !focus.startsWith('<body'), 'Tab 未聚焦首页入口');
    await capture('keyboard');
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await restart();
    const reducedMotion = await page.evaluate(() => ({ requested: matchMedia('(prefers-reduced-motion: reduce)').matches, pathAnimations: document.querySelector('.splash-svg')?.getAnimations({ subtree: true }).length }));
    await capture('reduced');
    await page.locator('.splash').waitFor({ state: 'detached' });
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await page.locator('.glass-folder-more').click();
    await page.getByRole('menuitem', { name: '打开项目', exact: true }).click();
    const canvas = page.locator('.canvas');
    await canvas.locator('canvas').first().waitFor(); await page.waitForTimeout(650);
    await capture('canvas-before');
    const bounds = await canvas.boundingBox();
    const x = bounds.x + 115, y = bounds.y + Math.min(440, bounds.height - 90);
    await page.mouse.move(x, y); await page.mouse.down({ button: 'middle' }); await page.mouse.move(x + 112, y + 42, { steps: 14 });
    await capture('drag-hold'); await page.mouse.up({ button: 'middle' });
    await capture('drag-end');
    const projectFile = path.join(folder, 'project.json');
    let camera;
    for (let i = 0; i < 50; i++) { camera = JSON.parse(await readFile(projectFile, 'utf8')).camera; if (camera.x === 112 && camera.y === 42) break; await page.waitForTimeout(100); }
    assert.deepEqual(camera, { x: 112, y: 42, scale: 1 });
    // 统计相对左上角背景的字形墨迹，避免整屏空白把相似度虚增。阈值为最大颜色通道差 20。
    const metric = await app.evaluate(({ nativeImage }, { dir, id }) => {
      const mask = name => {
        const image = nativeImage.createFromPath(dir + '/' + id + '-' + name + '.png'), pixels = image.toBitmap();
        const result = new Uint8Array(pixels.length / 4);
        for (let i = 0; i < result.length; i++) if (Math.max(...[0, 1, 2].map(k => Math.abs(pixels[i * 4 + k] - pixels[k]))) > 20) result[i] = 1;
        return result;
      };
      const final = mask('complete'), ink = final.reduce((sum, v) => sum + v, 0);
      return Object.fromEntries(['early', 'mid-1200', 'late-2600', 'complete'].map(name => {
        const other = mask(name); let overlap = 0, union = 0, total = 0;
        for (let i = 0; i < final.length; i++) { if (other[i] && final[i]) overlap++; if (other[i] || final[i]) union++; total += other[i]; }
        return [name, { ink: total, finalInk: ink, iou: union ? overlap / union : 0 }];
      }));
    }, { dir: output, id });
    assert.ok(metric.complete.ink > 100, '未获得可测量的开屏字形');
    await writeFile(path.join(output, id + '.json'), JSON.stringify({ scale, theme, focus, reducedMotion, camera, metric }, null, 2));
    console.log(id, JSON.stringify(metric));
  } finally { await app?.close(); await rm(root, { recursive: true, force: true }); }
}
