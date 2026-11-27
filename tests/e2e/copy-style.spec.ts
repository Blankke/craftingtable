// 用法：npm.cmd run test:e2e -- tests/e2e/copy-style.spec.ts。实际点击画布并核对项目保存后的样式、内容及撤销。
import { _electron, expect, test } from '@playwright/test';
import { createRequire } from 'node:module';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { styleOf } from '../../src/core/appearance';
import { canvasTextFromPlainText } from '../../src/core/canvasText';
import { newDocument, type CanvasObject, type ProjectDocument } from '../../src/core/document';

test('复制样式支持菜单、键盘、多选与撤销，保留锁定对象和连线语义', async () => {
  test.setTimeout(60_000);
  const root = await mkdtemp(path.join(os.tmpdir(), 'workbench-copy-style-'));
  const folder = path.join(root, 'projects', '片段审阅');
  await mkdir(path.join(folder, 'assets'), { recursive: true });
  const doc = newDocument('片段审阅');
  for (const [i, label] of ['来源', '内容一', '内容二', '已定稿'].entries()) {
    const shape: CanvasObject = { id: crypto.randomUUID(), kind: 'rectangle', groupId: null, name: label, text: canvasTextFromPlainText(label),
      x: 45 + i * 165, y: 85, width: 135, height: 85, fill: i === 0 ? '#f5bbc0' : '#dfe8fd', stroke: i === 0 ? '#994453' : '#446699', locked: i === 3 };
    shape.style = { ...styleOf(shape), fillEnabled: true, strokeWidth: i === 0 ? 5 : 2, fontFamily: i === 0 ? 'Georgia' : 'Arial', bold: i === 0 };
    doc.objects.push(shape);
  }
  const line = (y: number, label: string, color: string, width: number): ProjectDocument['connections'][number] => ({
    id: crypto.randomUUID(), from: { kind: 'free', point: { x: 65, y } }, to: { kind: 'free', point: { x: 475, y } }, routing: 'straight',
    style: { label, color, strokeWidth: width, dash: 'solid', endHead: 'arrow' }
  });
  doc.connections.push(line(245, '素材供给', '#8a2559', 7), line(335, '需要复核', '#22578a', 2));
  const projectFile = path.join(folder, 'project.json');
  await writeFile(projectFile, JSON.stringify(doc));
  const saved = async (): Promise<ProjectDocument> => JSON.parse(await readFile(projectFile, 'utf8'));
  const env: Record<string, string> = { ...process.env, WORKBENCH_E2E_ROOT: root }; delete env.ELECTRON_RUN_AS_NODE;
  const app = await _electron.launch({ executablePath: createRequire(import.meta.url)('electron'), args: ['.'], env });
  try {
    const page = await app.firstWindow();
    await page.getByRole('button', { name: doc.name, exact: true }).click();
    const canvas = page.locator('.canvas'), menu = (id: string) => page.locator('.context-menu [data-id="' + id + '"]');
    await canvas.locator('canvas').first().waitFor();
    const point = (x: number, y: number) => ({ x, y });
    await canvas.click({ position: point(75, 109), button: 'right' });
    await menu('copy-style').click();
    // 框选连续三个目标，包含锁定对象；全体目标作为一次撤销提交。
    const bounds = (await canvas.boundingBox())!;
    await page.mouse.move(bounds.x + 191, bounds.y + 60); await page.mouse.down();
    await page.mouse.move(bounds.x + 696, bounds.y + 196, { steps: 8 }); await page.mouse.up();
    await page.keyboard.press('Control+Alt+v');
    await expect.poll(async () => (await saved()).objects.slice(1).map(item => styleOf(item).strokeWidth)).toEqual([5, 5, 2]);
    const after = (await saved()).objects;
    for (const i of [1, 2]) {
      expect(styleOf(after[i])).toMatchObject({ fill: '#f5bbc0', stroke: '#994453', fontFamily: 'Georgia', bold: true });
      expect(after[i]).toMatchObject({ id: doc.objects[i].id, name: doc.objects[i].name, x: doc.objects[i].x, y: doc.objects[i].y });
      expect('text' in after[i] && after[i].text).toEqual('text' in doc.objects[i] && doc.objects[i].text);
    }
    expect(after[3]).toEqual(doc.objects[3]);
    await page.keyboard.press('Control+z');
    await expect.poll(async () => (await saved()).objects).toEqual(doc.objects);
    // 点击连线内部靠左的位置，避让标签与端点拖柄。
    await canvas.click({ position: point(130, 245) });
    await page.keyboard.press('Control+Alt+c');
    await canvas.click({ position: point(130, 335), button: 'right' });
    await menu('paste-style').click();
    await expect.poll(async () => (await saved()).connections[1].style?.strokeWidth).toBe(7);
    const target = (await saved()).connections[1];
    expect(target).toMatchObject({ id: doc.connections[1].id, from: doc.connections[1].from, to: doc.connections[1].to,
      style: { label: '需要复核', color: '#8a2559' } });
    await page.keyboard.press('Control+z');
    await expect.poll(async () => (await saved()).connections).toEqual(doc.connections);
  } finally { await app.close(); await rm(root, { recursive: true, force: true }); }
});
