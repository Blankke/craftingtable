// 用法：npm.cmd run test:e2e -- tests/e2e/canvas-grid.spec.ts；须沙箱外运行，截图写入 test-results。
// 覆盖实际鼠标拖动、键盘开关、Alt 绕过、撤销/取消、主题间距及持久化。
import { _electron, expect, test } from '@playwright/test';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { newDocument, type ProjectDocument } from '../../src/core/document';

for (const dpi of [1, 1.5]) for (const mode of ['light', 'dark']) test(`网格吸附与取消 ${mode} ${dpi * 100}%`, async ({}, info) => {
  test.setTimeout(120_000);
  const root = await mkdtemp(path.join(os.tmpdir(), 'workbench-grid-')), folder = path.join(root, 'projects', 'grid');
  await mkdir(folder, { recursive: true });
  const doc = newDocument('网格吸附验收'); doc.camera = { x: 160, y: 40, scale: .75 };
  const shape = { id: crypto.randomUUID(), kind: 'rectangle' as const, x: 85, y: 65, width: 144, height: 96, groupId: null, fill: '#e0e7ef', stroke: '#345675' };
  const groupId = crypto.randomUUID(); doc.groups.push({ id: groupId, parentId: null });
  const first = { ...shape, id: crypto.randomUUID(), groupId, x: -37, y: 290 }, second = { ...first, id: crypto.randomUUID(), x: 208, y: 334 };
  doc.objects.push(shape, first, second);
  doc.connections.push({ id: crypto.randomUUID(), routing: 'straight', from: { kind: 'free', point: { x: 50, y: 550 } }, to: { kind: 'free', point: { x: 450, y: 550 } } });
  await writeFile(path.join(folder, 'project.json'), JSON.stringify(doc));
  const saved = async (): Promise<ProjectDocument> => JSON.parse(await readFile(path.join(folder, 'project.json'), 'utf8'));
  const env: Record<string, string | undefined> = { ...process.env, WORKBENCH_E2E_ROOT: root }; delete env.ELECTRON_RUN_AS_NODE;
  let app = await _electron.launch({ executablePath: createRequire(import.meta.url)('electron'), args: ['.', `--force-device-scale-factor=${dpi}`], env });
  try {
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1440, 900));
    let page = await app.firstWindow();
    if (mode === 'dark') await page.getByRole('button', { name: '切换到深色模式', exact: true }).click();
    await page.getByRole('button', { name: doc.name, exact: true }).click();
    const canvas = (await page.locator('.canvas').boundingBox())!;
    const point = (x: number, y: number) => ({ x: canvas.x + 160 + x * .75, y: canvas.y + 40 + y * .75 });
    const move = async (x: number, y: number) => { const p = point(x, y); await page.mouse.move(p.x, p.y, { steps: 8 }); };
    const click = async (x: number, y: number) => { const p = point(x, y); await page.mouse.click(p.x, p.y); };
    const drag = async (x: number, y: number, toX: number, toY: number) => { await move(x, y); await page.mouse.down(); await move(toX, toY); await page.mouse.up(); };
    const undo = async () => { await page.keyboard.press('Control+z'); await expect.poll(async () => (await saved()).objects).toEqual(expect.arrayContaining([expect.objectContaining(shape), expect.objectContaining(first), expect.objectContaining(second)])); };
    const capture = async (name: string) => { await page.evaluate(() => document.fonts.ready); await page.screenshot({ path: info.outputPath(name), animations: 'disabled' }); };
    const toggle = page.getByRole('checkbox', { name: '吸附网格', exact: true });
    await expect(toggle).not.toBeChecked();
    await drag(150, 110, 169, 123);
    await expect.poll(async () => (await saved()).objects[0].x).toBeCloseTo(104, 0); await undo();
    await toggle.focus(); await page.keyboard.press('Space'); await expect(toggle).toBeChecked();
    await move(150, 110); await page.mouse.down(); await move(169, 123);
    await capture('snap-preview.png'); await page.mouse.up();
    await expect.poll(async () => (await saved()).objects[0]).toMatchObject({ x: 96, y: 72 });
    await capture('snap-committed.png'); await undo();
    await page.keyboard.down('Alt'); await drag(150, 110, 169, 123); await page.keyboard.up('Alt');
    await expect.poll(async () => (await saved()).objects[0].x).toBeCloseTo(104, 0); await undo();
    // Esc 撤销预览且不新增历史；组合保持相对距离，负世界坐标也能吸附。
    await move(150, 110); await page.mouse.down(); await move(182, 142); await page.keyboard.press('Escape'); await page.mouse.up();
    expect((await saved()).objects[0]).toMatchObject(shape);
    await drag(20, 330, 38, 343);
    await expect.poll(async () => (await saved()).objects[1]).toMatchObject({ x: -24, y: 312 });
    const grouped = (await saved()).objects;
    expect(grouped[2].x - grouped[1].x).toBe(245); expect(grouped[2].y - grouped[1].y).toBe(44); await undo();
    await click(150, 110); await drag(229, 161, 253, 179);
    await expect.poll(async () => (await saved()).objects[0]).toMatchObject({ x: 85, y: 65, width: 179, height: 103 }); await undo();
    await click(250, 550); await drag(50, 550, 31, 581);
    await expect.poll(async () => (await saved()).connections[0].from).toEqual({ kind: 'free', point: { x: 24, y: 576 } });
    await page.keyboard.press('Control+z'); await expect.poll(async () => (await saved()).connections).toEqual(doc.connections);
    await click(250, 550); await drag(50, 550, 85, 113);
    await expect.poll(async () => (await saved()).connections[0].from).toMatchObject({ kind: 'object', objectId: shape.id });
    await page.keyboard.press('Control+z'); await expect.poll(async () => (await saved()).connections).toEqual(doc.connections);
    // 切换点阵后立即采用 28 世界像素，平移与相机缩放不会改变实际吸附间距。
    await page.getByRole('button', { name: '主题', exact: true }).click();
    await page.getByRole('button', { name: '柔彩', exact: true }).click(); await page.keyboard.press('Escape');
    await expect(page.locator('.canvas')).toHaveCSS('background-position', '149.5px 29.5px');
    await drag(150, 110, 169, 123);
    await expect.poll(async () => (await saved()).objects[0]).toMatchObject({ x: 112, y: 84 }); await undo();
    await page.getByRole('button', { name: '矩形', exact: true }).click();
    await drag(501, 121, 641, 199);
    await expect.poll(async () => (await saved()).objects[3]).toMatchObject({ kind: 'rectangle', x: 504, y: 112, width: 140, height: 84 });
    await page.keyboard.press('Control+z'); await expect.poll(async () => (await saved()).objects.length).toBe(3);
    // 从图库拖入同样使用点阵网格，预览位置和落点一致。
    const tile = (await page.getByRole('button', { name: '矩形', exact: true }).boundingBox())!;
    await page.mouse.move(tile.x + tile.width / 2, tile.y + tile.height / 2); await page.mouse.down(); await move(501, 121);
    await expect(page.locator('.canvas')).toHaveAttribute('data-placement-preview', 'rectangle');
    await capture('placement-preview.png'); await page.mouse.up();
    await expect.poll(async () => (await saved()).objects[3]).toMatchObject({ kind: 'rectangle', x: 504, y: 112 });
    await page.keyboard.press('Control+z'); await expect.poll(async () => (await saved()).objects.length).toBe(3);
    // 重启进程而非仅重载页面，验证偏好写入本机存储。
    await app.close();
    app = await _electron.launch({ executablePath: createRequire(import.meta.url)('electron'), args: ['.', `--force-device-scale-factor=${dpi}`], env });
    page = await app.firstWindow(); await page.getByRole('button', { name: doc.name, exact: true }).click();
    await expect(page.getByRole('checkbox', { name: '吸附网格', exact: true })).toBeChecked();
    await expect(page.locator('html')).toHaveAttribute('data-theme-grid', 'dots');
    await page.getByRole('checkbox', { name: '吸附网格', exact: true }).uncheck();
    await page.reload(); await page.getByRole('button', { name: doc.name, exact: true }).click();
    await expect(page.getByRole('checkbox', { name: '吸附网格', exact: true })).not.toBeChecked();
  } finally { await app.close(); }
});
