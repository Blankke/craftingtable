// 使用示例（宿主机 PowerShell）：npx.cmd playwright test tests/e2e/image-stack-actions.spec.ts --output=test-results/photo-interactions/after
// 复拍基线时将 WORKBENCH_STACK_BASELINE 设置为旧构建目录，并将输出目录改为 test-results/photo-interactions/baseline。
import { _electron, expect, test, type ElectronApplication } from '@playwright/test';
import { createRequire } from 'node:module';
import { access, copyFile, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { newDocument, type CanvasObject, type ProjectDocument } from '../../src/core/document';

for (const scale of [1, 1.5]) for (const theme of ['light', 'dark']) test(`叠图逐图菜单 ${theme} ${scale * 100}%`, async ({}, testInfo) => {
  test.setTimeout(60_000);
  const root = await mkdtemp(path.join(os.tmpdir(), 'workbench-stack-menu-')), folder = path.join(root, 'projects', '场景参考');
  const baseline = process.env.WORKBENCH_STACK_BASELINE, build = path.resolve(baseline || '.');
  if (baseline) for (const name of ['build', 'vendor']) {
    try { await access(path.join(build, name)); } catch { await symlink(path.resolve(name), path.join(build, name), 'junction'); }
  }
  const doc = newDocument('场景参考'), images: Extract<CanvasObject, { kind: 'image' }>[] = [];
  await mkdir(path.join(folder, 'assets'), { recursive: true });
  for (const [i, source] of ['build/source/Crafting_Table_JE4_BE3.png', 'tests/fixtures/sample.jpg', 'tests/fixtures/sample.png'].entries()) {
    const name = ['工作台.png', '镜头构图.jpg', '色彩参考.png'][i], assetId = crypto.randomUUID();
    await copyFile(source, path.join(folder, 'assets', name));
    doc.assets.push({ id: assetId, name, kind: 'image', path: 'assets/' + name, status: 'ready' });
    images.push({ id: crypto.randomUUID(), kind: 'image', groupId: null, assetId, x: i * 250, y: 0, width: 200, height: 160, caption: ['封面', '构图', '色彩'][i] });
  }
  const stackId = crypto.randomUUID();
  doc.objects.push({ id: stackId, kind: 'imageStack', groupId: null, x: 80, y: 70, width: 200, height: 160, images });
  const projectFile = path.join(folder, 'project.json');
  await writeFile(projectFile, JSON.stringify(doc));
  const saved = async (): Promise<ProjectDocument> => JSON.parse(await readFile(projectFile, 'utf8'));
  let app: ElectronApplication | undefined;
  try {
    const env: Record<string, string> = { ...process.env, WORKBENCH_E2E_ROOT: root }; delete env.ELECTRON_RUN_AS_NODE;
    app = await _electron.launch({ executablePath: createRequire(import.meta.url)('electron'), args: [`--force-device-scale-factor=${scale}`, build], env });
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1200, 760));
    const page = await app.firstWindow(), errors: string[] = [];
    page.on('pageerror', e => errors.push(e.message));
    await page.emulateMedia({ reducedMotion: 'reduce' });
    if (theme === 'dark') await page.getByRole('button', { name: '切换到深色模式', exact: true }).click();
    await page.getByRole('button', { name: doc.name, exact: true }).click();
    const canvas = page.locator('.canvas'), surface = canvas.locator('canvas').first();
    await expect(surface).toBeVisible();
    const open = () => canvas.dblclick({ position: { x: 170, y: 150 } });
    const viewer = page.getByRole('dialog', { name: '叠图浏览' }), stage = viewer.locator('.jsc-stage');
    const region = viewer.getByRole('region', { name: '叠图' }), menu = viewer.getByRole('menu', { name: '图片操作' });
    const detach = menu.getByRole('menuitem', { name: '踢出叠图' }), remove = menu.getByRole('menuitem', { name: '直接删除' });
    const capture = async (name: string) => {
      await page.evaluate(async () => { await document.fonts.ready; await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))); });
      await page.screenshot({ path: testInfo.outputPath(name + '.png'), scale: 'device' });
    };
    await open(); await expect(viewer).toBeVisible();
    await expect.poll(() => stage.locator('.jsc-bg').first().evaluate(el => (el as HTMLImageElement).naturalWidth)).toBeGreaterThan(0);
    await stage.click({ button: 'right' });
    if (baseline) await expect(menu).toHaveCount(0);
    else await expect(detach).toBeFocused();
    await capture('主图右键');
    if (!baseline) {
      await page.keyboard.press('Escape'); await expect(region).toBeFocused();
      await page.keyboard.press('Shift+F10'); await expect(detach).toBeFocused();
      await page.keyboard.press('Enter');
      await expect(viewer.getByRole('textbox')).toHaveValue('构图');
      await expect(region).toBeFocused();
      await expect.poll(async () => (await saved()).objects.map(object => object.id)).toEqual([stackId, images[0].id]);
      await page.keyboard.press('Control+z'); await expect(viewer.locator('.jsc-position')).toHaveText('2 / 3');
      await page.keyboard.press('Home'); await expect(viewer.locator('.jsc-position')).toHaveText('1 / 3');
    }
    await viewer.getByRole('button', { name: '缩略图列表' }).click();
    const thumbs = viewer.locator('.jsc-grid button');
    await thumbs.nth(1).click({ button: 'right' });
    if (baseline) await expect(menu).toHaveCount(0);
    else await expect(remove).toBeEnabled();
    await capture('缩略图右键');
    if (baseline) return;
    // 菜单按稳定身份删除中间图，邻图得到焦点，撤销/重做同步恢复素材引用。
    await page.keyboard.press('ArrowDown'); await expect(remove).toBeFocused(); await page.keyboard.press('Enter');
    await expect(thumbs).toHaveCount(2); await expect(thumbs.nth(1)).toBeFocused();
    await expect.poll(async () => (await saved()).assets.map(asset => asset.id)).toEqual([images[0].assetId, images[2].assetId]);
    await page.keyboard.press('Control+z'); await expect(thumbs).toHaveCount(3);
    await page.keyboard.press('Control+y'); await expect(thumbs).toHaveCount(2);
    await thumbs.nth(1).focus(); await page.keyboard.press('ContextMenu'); await expect(detach).toBeFocused();
    await page.keyboard.press('Enter'); await expect(viewer).toHaveCount(0);
    await expect.poll(async () => (await saved()).objects.map(object => object.id)).toEqual([images[0].id, images[2].id]);
    await expect(canvas.locator('[tabindex]:has(> .konvajs-content)')).toBeFocused();
    await page.keyboard.press('Control+z'); await expect.poll(async () => (await saved()).objects[0].kind).toBe('imageStack');
    await canvas.click({ position: { x: 170, y: 150 }, button: 'right' });
    await page.getByRole('menuitem', { name: '锁定', exact: true }).click();
    await open(); await expect(viewer).toBeVisible();
    await stage.click({ button: 'right' });
    await expect(detach).toBeDisabled(); await expect(remove).toBeDisabled();
    await capture('锁定菜单');
    await page.keyboard.press('Escape'); await expect(menu).toHaveCount(0); await expect(viewer).toBeVisible();
    expect(errors).toEqual([]);
  } finally {
    try { await app?.close(); } finally { await rm(root, { recursive: true, force: true, maxRetries: 5 }); }
  }
});
