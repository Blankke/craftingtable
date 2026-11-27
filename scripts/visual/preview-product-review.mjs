// 用法：宿主机 PowerShell 先 npm.cmd run build，再 node scripts/visual/preview-product-review.mjs。
// 仅使用独立临时项目，明暗、100%/150% 对照图保存至 test-results/product-review/。
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { copyFile, mkdir, mkdtemp, rename, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { _electron } from '@playwright/test';

const output = path.resolve('test-results/product-review');
await mkdir(output, { recursive: true });
const executablePath = createRequire(import.meta.url)('electron');
const note = '开场保留十五秒环境声。镜头从站外广场跟随第一班列车进入站台。\n采访确认\n拍摄前确认录音设备、人员肖像授权和现场开放时间。';

async function seed(root) {
  const folder = path.join(root, 'projects', 'release-preview');
  await mkdir(path.join(folder, 'assets'), { recursive: true });
  const doc = { schemaVersion: 6, id: crypto.randomUUID(), revision: 0, name: '城市声音 · 创作工作台', camera: { x: 0, y: 0, scale: 1 }, notes: [], groups: [], markers: [], connections: [], objects: [], assets: [] };
  for (const [i, kind, file] of [[0, 'video', 'sample.mp4'], [1, 'audio', 'sample.wav']]) {
    const id = crypto.randomUUID();
    await copyFile(path.join('tests/fixtures', file), path.join(folder, 'assets', file));
    doc.assets.push({ id, kind, name: file, path: 'assets/' + file, durationUs: 2_000_000, status: 'ready' });
    doc.objects.push({ id: crypto.randomUUID(), kind: 'media', assetId: id, x: 60, y: 80 + i * 130, width: 500, height: 100, inUs: 0, outUs: 2_000_000, pixelsPerSecond: 250, color: '#5268e8', groupId: null });
  }
  doc.objects.push({ id: crypto.randomUUID(), kind: 'rectangle', x: 60, y: 360, width: 180, height: 100, fill: '#e8ecff', stroke: '#5268e8', groupId: null });
  await writeFile(path.join(folder, 'project.json'), JSON.stringify(doc));
  return folder;
}
for (const scale of [1, 1.5]) for (const theme of ['light', 'dark']) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'workbench-product-review-'));
  let app;
  try {
    const folder = await seed(root), env = { ...process.env, WORKBENCH_E2E_ROOT: root };
    delete env.ELECTRON_RUN_AS_NODE;
    app = await _electron.launch({ executablePath, args: ['--force-device-scale-factor=' + scale, '.'], env });
    const page = await app.firstWindow();
    const size = (w, h) => app.evaluate(({ BrowserWindow }, [w, h]) => BrowserWindow.getAllWindows()[0].setSize(w, h), [w, h]);
    const capture = async name => {
      await page.waitForTimeout(550);
      const png = await app.evaluate(async ({ BrowserWindow }) => (await BrowserWindow.getAllWindows()[0].webContents.capturePage()).toPNG().toString('base64'));
      await writeFile(path.join(output, `${name}-${theme}-${scale}.png`), Buffer.from(png, 'base64'));
    };
    await size(1440, 960);
    await page.locator('.gf-hit').first().waitFor();
    await page.locator('.splash').waitFor({ state: 'detached' });
    if (theme === 'dark') { await page.getByRole('button', { name: '切换到深色模式' }).click(); await page.waitForTimeout(1200); }
    await page.mouse.move(670, 620); await capture('home');
    await page.locator('.gf-hit').first().hover(); await page.waitForTimeout(850); await capture('home-open');
    await page.locator('.glass-folder-more').click(); await page.getByRole('menuitem', { name: '打开项目', exact: true }).click();
    await page.locator('.canvas canvas').first().waitFor(); await page.waitForTimeout(1200); await capture('canvas');
    await page.getByRole('button', { name: '切换为缩略图网格' }).click();
    await page.getByRole('button', { name: '试听 sample.wav', exact: true }).click();
    await page.locator('.asset-audition svg').waitFor(); await capture('audition');
    await page.getByRole('button', { name: '关闭试听 sample.wav' }).click();
    // 移走刚刚复制的测试音频，核对真实 IPC 失败不会改变保存状态。
    await rename(path.join(folder, 'assets/sample.wav'), path.join(folder, 'assets/moved.wav'));
    await page.locator('.asset').filter({ hasText: 'sample.wav' }).click({ button: 'right' });
    await page.getByRole('menuitem', { name: '在资源管理器中显示' }).click();
    await page.locator('.asset-action-error').waitFor();
    assert.equal(await page.locator('.workspace-header-center span').innerText(), '已保存'); await capture('asset-reveal-failure');
    await page.locator('.mode-switch-btn').filter({ hasText: '笔记' }).click();
    await page.getByLabel('笔记名称', { exact: true }).fill('清晨车站 · 镜头与收音');
    await page.locator('.note-tiptap .ProseMirror').fill(note);
    for (const [w, h] of [[1440, 960], [1024, 768]]) {
      await size(w, h); await capture('notes-' + w);
      const width = await page.locator('.note-tiptap .ProseMirror').evaluate(el => el.clientWidth);
      console.log(`${theme} / ${scale * 100}% / ${w}：正文 ${width}px`);
      if (w !== 1024) continue;
      assert.ok(width >= 520); assert.equal(await page.locator('.note-assist').count(), 0);
      await page.getByRole('button', { name: '目录', exact: true }).focus(); await page.keyboard.press('Enter');
      await page.locator('.note-assist').waitFor(); await capture('notes-overlay');
    }
  } finally { await app?.close(); await rm(root, { recursive: true, force: true }); }
}
