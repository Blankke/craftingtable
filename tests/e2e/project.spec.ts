// 使用示例：npm run test:e2e。验证项目从首页创建、编辑、保存和重开。
import { _electron, expect, test, type ElectronApplication } from '@playwright/test';
import { copyFile, mkdtemp, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { newDocument, type ProjectDocument } from '../../src/core/document';
import { newNote } from '../../src/core/note';

const electronExecutable = createRequire(import.meta.url)('electron') as string;

test('素材库和画布双向删除照片，撤销重做和重开保护共享及笔记引用', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'workbench-photo-remove-'));
  const folder = path.join(root, 'projects', '照片整理'), file = path.join(folder, 'project.json');
  const doc = newDocument('照片整理');
  let application: ElectronApplication | undefined;
  try {
    await mkdir(path.join(folder, 'assets'), { recursive: true });
    for (const [index, name] of ['街景.png', '笔记插图.png'].entries()) {
      await copyFile('tests/fixtures/sample.png', path.join(folder, 'assets', name));
      const assetId = crypto.randomUUID();
      doc.assets.push({ id: assetId, name, path: 'assets/' + name, kind: 'image', status: 'ready' });
      doc.objects.push({ id: crypto.randomUUID(), kind: 'image', assetId, x: 60 + index * 180, y: 70, width: 100, height: 80, groupId: null });
    }
    const note = newNote('采集笔记');
    note.document.content = [{ type: 'paragraph', content: [{ type: 'text', text: '![[笔记插图.png]]' }] }];
    doc.notes.push(note);
    doc.objects.push({ ...doc.objects[0], id: crypto.randomUUID(), y: 230 });
    await writeFile(file, JSON.stringify(doc));
    const saved = async (): Promise<ProjectDocument> => JSON.parse(await readFile(file, 'utf8'));
    const env: Record<string, string> = { ...process.env, WORKBENCH_E2E_ROOT: root }; delete env.ELECTRON_RUN_AS_NODE;
    application = await _electron.launch({ executablePath: electronExecutable, args: ['.'], env });
    const page = await application.firstWindow();
    const open = () => page.getByRole('button', { name: doc.name, exact: true }).click();
    await open();
    const canvas = page.locator('.canvas');
    await expect(canvas.locator('canvas').first()).toBeVisible();
    const remove = page.getByRole('button', { name: '移除 街景.png', exact: true });
    const protectedImage = page.getByRole('button', { name: '移除 笔记插图.png', exact: true });
    await expect(protectedImage).toBeDisabled();
    await expect(protectedImage).toHaveAttribute('title', '笔记正在使用');
    await remove.click();
    await expect(remove).toHaveCount(0);
    await expect.poll(async () => (await saved()).objects.map(item => item.id)).toEqual([doc.objects[1].id]);
    await page.keyboard.press('Control+z'); await expect(remove).toBeEnabled();
    await canvas.click({ position: { x: 100, y: 100 } }); await page.keyboard.press('Delete');
    await expect.poll(async () => (await saved()).objects.length).toBe(2);
    await expect(remove).toBeEnabled();
    await canvas.click({ position: { x: 100, y: 260 } }); await page.keyboard.press('Delete');
    await expect(remove).toHaveCount(0);
    await page.keyboard.press('Control+z'); await expect(remove).toBeEnabled();
    await page.keyboard.press('Control+y'); await expect(remove).toHaveCount(0);
    await expect.poll(async () => (await saved()).assets.map(asset => asset.name)).toEqual(['笔记插图.png']);
    // 当前会话的撤销栈仍可能取回原图。
    expect((await readFile(path.join(folder, 'assets', '街景.png'))).length).toBeGreaterThan(0);
    await page.getByRole('button', { name: '‹ 项目', exact: true }).click(); await open();
    await expect(remove).toHaveCount(0); await expect(protectedImage).toBeDisabled();
    // 再产生一次保存，让恢复快照也越过本次删除。旧桌面进程退出后才允许回收。
    const revision = (await saved()).revision;
    await canvas.hover({position:{ x: 85, y: 285 }}); await page.mouse.wheel(0, 25);
    await expect.poll(async () => (await saved()).revision).toBeGreaterThan(revision);
    await application.close();
    application = await _electron.launch({ executablePath: electronExecutable, args: ['.'], env });
    // 只在隔离的测试进程模拟剪贴板没有引用，避免修改系统剪贴板。
    await application.evaluate(({clipboard}) => { clipboard.read = async () => []; });
    const fresh = await application.firstWindow();
    await fresh.getByRole('button', { name: doc.name, exact: true }).click();
    await expect(fresh.locator('.konvajs-content')).toBeVisible();
    expect(await readdir(path.join(folder, 'assets'))).toEqual(['笔记插图.png']);
  } finally {
    try { await application?.close(); } finally { await rm(root, { recursive: true, force: true, maxRetries: 5 }); }
  }
});

test('项目创建后画布对象能保存并重开', async () => {
  const testRoot = await mkdtemp(path.join(os.tmpdir(), 'workbench-e2e-'));
  let application: ElectronApplication | undefined;
  try {
    const environment: Record<string, string> = { ...process.env, WORKBENCH_E2E_ROOT: testRoot };
    delete environment.ELECTRON_RUN_AS_NODE;
    application = await _electron.launch({ executablePath: electronExecutable, args: ['.'], env: environment });
    const page = await application.firstWindow();
    await expect(page.locator('.home')).toBeVisible();
    const chosenRoot = path.join(testRoot, 'chosen-projects');
    await mkdir(chosenRoot);
    await application.evaluate(({ dialog }, folder) => { Object.defineProperty(dialog, 'showOpenDialog', { value: async () => ({ canceled: false, filePaths: [folder] }) }); }, chosenRoot);
    await page.getByRole('button', { name: '设置', exact: true }).click();
    await page.getByLabel('强制播放动画').check();
    await expect.poll(() => page.evaluate(() => document.documentElement.dataset.forceMotion)).toBe('true');
    await page.getByLabel('强制播放动画').uncheck();
    await expect.poll(() => page.evaluate(() => document.documentElement.dataset.forceMotion)).toBe('false');
    await page.getByRole('button', { name: '选择文件夹' }).click();
    await expect(page.locator('.settings-path')).toHaveText(chosenRoot);
    await page.getByRole('button', { name: '设置', exact: true }).click();
    await page.getByRole('button', { name: '新建项目' }).click();
    await page.getByLabel('项目名称').fill('端到端项目');
    await page.getByRole('button', { name: '创建项目' }).click();
    await expect(page.locator('.canvas')).toBeVisible();
    await page.getByRole('button', { name: '矩形', exact: true }).dblclick();
    // 中键平移后，网格与画布对象使用同一相机偏移，并一同写入项目。
    const expectGrid = async (property: 'background-position' | 'background-size', value: string) => {
      // 网格主题可以是一层点阵或两层线条；核对所有图层随相机移动与缩放。
      await expect.poll(() => page.locator('.canvas').evaluate((el, property) => [...new Set(getComputedStyle(el).getPropertyValue(property).split(',').map(value => value.trim()))], property)).toEqual([value]);
    };
    await expectGrid('background-position', '0px 0px');
    await page.locator('.canvas').evaluate(element => {
      const events: { type: string; x: number; y: number; buttons: number; button: number }[] = [];
      (window as Window & { panEvents?: typeof events }).panEvents = events;
      for (const type of ['mousedown', 'mousemove', 'mouseup']) element.addEventListener(type, event => {
        const mouse = event as MouseEvent;
        if (type !== 'mousemove' || mouse.buttons === 4) events.push({ type, x: mouse.clientX, y: mouse.clientY, buttons: mouse.buttons, button: mouse.button });
      }, true);
    });
    await page.mouse.move(700, 450);
    await page.waitForTimeout(80);
    await page.mouse.down({ button: 'middle' });
    await page.mouse.move(750, 470, { steps: 5 });
    await page.mouse.up({ button: 'middle' });
    const panEvents = await page.evaluate(() => (window as Window & { panEvents?: { type: string; x: number; y: number; buttons: number; button: number }[] }).panEvents ?? []);
    expect(panEvents.find(event => event.type === 'mousedown' && event.button === 1), JSON.stringify(panEvents)).toMatchObject({ x: 700, y: 450 });
    await expectGrid('background-position', '50px 20px');
    // Ctrl + 滚轮改变相机比例时，背景网格和对象保持同一缩放尺度。
    await page.keyboard.down('Control');
    await page.mouse.wheel(0, -100);
    await page.keyboard.up('Control');
    await expectGrid('background-size', '26.4px 26.4px');
    await page.getByRole('button', { name: '箭头', exact: true }).click();
    await page.locator('header button').first().click();
    await expect(page.locator('.home')).toBeVisible();

    const folders = await readdir(chosenRoot);
    expect(folders).toHaveLength(1);
    const saved = JSON.parse(await readFile(path.join(chosenRoot, folders[0], 'project.json'), 'utf8')) as { objects: { kind: string }[]; camera: { x: number; y: number; scale: number } };
    expect(saved.objects.map(item => item.kind)).toEqual(['rectangle']);
    expect(saved.camera.scale).toBeCloseTo(1.1);

    await page.getByRole('button', { name: '端到端项目' }).click();
    await expect(page.locator('.canvas')).toBeVisible();
    await expect(page.locator('header strong')).toHaveText('端到端项目');
    await expectGrid('background-size', '26.4px 26.4px');
    await expect(page.locator('.canvas')).toHaveAttribute('data-selected', '');
    await expect(page.getByRole('button', { name: '选择' })).toHaveAttribute('aria-pressed', 'true');
    await page.getByRole('button', { name: '矩形', exact: true }).dblclick();
    // 直接关闭窗口时，主进程必须等待渲染端提交最后一次编辑。
    await application.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0].close(); });
    await expect.poll(async () => {
      const closed = JSON.parse(await readFile(path.join(chosenRoot, folders[0], 'project.json'), 'utf8')) as { objects: unknown[] };
      return closed.objects.length;
    }).toBe(2);
  } finally {
    await application?.close().catch(() => undefined);
    // 仅清理本测试创建的临时目录。
    await rm(testRoot, { recursive: true, force: true }).catch(() => undefined);
  }
});

test('素材库移除会同步删除项目素材文件', async () => {
  const testRoot = await mkdtemp(path.join(os.tmpdir(), 'workbench-asset-remove-'));
  let application: ElectronApplication | undefined;
  try {
    const environment: Record<string, string> = { ...process.env, WORKBENCH_E2E_ROOT: testRoot };
    delete environment.ELECTRON_RUN_AS_NODE;
    application = await _electron.launch({ executablePath: electronExecutable, args: ['.'], env: environment });
    const page = await application.firstWindow();
    const chosenRoot = path.join(testRoot, 'chosen-projects');
    await mkdir(chosenRoot);
    await application.evaluate(({ dialog }, folder) => { Object.defineProperty(dialog, 'showOpenDialog', { value: async () => ({ canceled: false, filePaths: [folder] }) }); }, chosenRoot);
    await page.getByRole('button', { name: '设置', exact: true }).click();
    await page.getByRole('button', { name: '选择文件夹' }).click();
    await page.getByRole('button', { name: '设置', exact: true }).click();
    await page.getByRole('button', { name: '新建项目' }).click();
    await page.getByLabel('项目名称').fill('素材清理');
    await page.getByRole('button', { name: '创建项目' }).click();
    await expect(page.locator('.canvas')).toBeVisible();
    const fixture = path.resolve('tests/fixtures/sample.txt');
    await application.evaluate(({ dialog }, source) => { Object.defineProperty(dialog, 'showOpenDialog', { value: async () => ({ canceled: false, filePaths: [source] }) }); }, fixture);
    await page.getByRole('button', { name: /导入素材/ }).click();
    await expect(page.locator('.asset-row')).toContainText('sample.txt');
    const assetPath = await page.locator('.asset-row').first().evaluate(row => row.querySelector('.asset-details b')?.textContent);
    expect(assetPath).toBe('sample.txt');
    await page.getByRole('button', { name: '移除 sample.txt' }).click();
    await expect(page.locator('.asset-row')).toHaveCount(0);
    const folders = await readdir(chosenRoot);
    const projectFolder = path.join(chosenRoot, folders[0]);
    const assets = await readdir(path.join(projectFolder, 'assets'));
    expect(assets).toHaveLength(0);
  } finally {
    await application?.close().catch(() => undefined);
    await rm(testRoot, { recursive: true, force: true }).catch(() => undefined);
  }
});
