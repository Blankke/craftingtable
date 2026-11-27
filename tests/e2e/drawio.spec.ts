// 用法：npm.cmd run test:e2e -- tests/e2e/drawio.spec.ts；在临时项目中验证压缩页与可编辑图表的往返。
import { test, expect, _electron } from '@playwright/test';
import { createRequire } from 'node:module';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { deflateRawSync } from 'node:zlib';
import os from 'node:os';
import path from 'node:path';
import type { ProjectDocument } from '../../src/core/document';

test('压缩多页 draw.io 保留分组坐标、中文和连线，可以导出并重新导入', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'workbench-drawio-'));
  const env: Record<string, string> = { ...process.env, WORKBENCH_E2E_ROOT: root }; delete env.ELECTRON_RUN_AS_NODE;
  const app = await _electron.launch({ executablePath: createRequire(import.meta.url)('electron'), args: ['.'], env });
  try {
    const page = await app.firstWindow();
    await page.getByRole('button', { name: '新建项目', exact: true }).click();
    await page.getByLabel('项目名称').fill('图表交换');
    await page.getByRole('button', { name: '创建项目', exact: true }).click();
    const canvas = page.locator('.canvas');
    await expect(canvas).toBeVisible();
    const folder = path.join(root, 'projects', (await readdir(path.join(root, 'projects')))[0]);
    const read = async () => JSON.parse(await readFile(path.join(folder, 'project.json'), 'utf8')) as ProjectDocument;
    const model = '<mxGraphModel><root><mxCell id="0"/><mxCell id="layer" parent="0"/><mxCell id="g" vertex="1" parent="layer" style="group;"><mxGeometry x="80" y="100" width="280" height="100" as="geometry"/></mxCell><mxCell id="a" parent="g" vertex="1" value="甲" style="rounded=1;fillColor=#aabbcc;"><mxGeometry x="10" y="20" width="80" height="44" as="geometry"/></mxCell><mxCell id="b" parent="g" vertex="1" value="乙" style="text;"><mxGeometry x="160" y="20" width="80" height="44" as="geometry"/></mxCell><mxCell id="e" parent="layer" edge="1" source="a" target="b" value="下一步" style="edgeStyle=orthogonalEdgeStyle;exitX=1;exitY=0.5;entryX=0;entryY=0.5;"><mxGeometry relative="1" as="geometry"><Array as="points"><mxPoint x="180" y="135"/></Array></mxGeometry></mxCell></root></mxGraphModel>';
    const compressed = deflateRawSync(Buffer.from(encodeURIComponent(model))).toString('base64');
    const file = '<mxfile><diagram name="草稿"><mxGraphModel><root/></mxGraphModel></diagram><diagram name="流程">' + compressed + '</diagram></mxfile>';
    const input = page.locator('input[accept=".drawio,.xml"]');
    await canvas.click({ button: 'right', position: { x: 15, y: 15 } });
    const fileChooser = page.waitForEvent('filechooser');
    await page.getByRole('menuitem', { name: '导入 draw.io 图表…' }).click();
    await (await fileChooser).setFiles({ name: '中文.drawio', mimeType: 'application/xml', buffer: Buffer.from(file) });
    await page.getByLabel('页面', { exact: true }).selectOption({ label: '流程' });
    await page.getByRole('button', { name: '应用', exact: true }).click();
    await expect.poll(async () => (await read()).objects.length).toBe(2);
    const saved = await read();
    expect(saved.objects[0]).toMatchObject({ kind: 'roundedRectangle', x: 90, y: 120, fill: '#aabbcc', groupId: saved.groups[0].id });
    expect(saved.connections[0]).toMatchObject({ routing: 'elbow', from: { objectId: saved.objects[0].id, port: 'e' }, to: { objectId: saved.objects[1].id, port: 'w' }, style: { label: '下一步' }, waypoints: [{ x: 180, y: 135 }] });
    const target = path.join(root, '导出.drawio');
    await app.evaluate(({ dialog }, filePath) => { Object.defineProperty(dialog, 'showSaveDialog', { value: async () => ({ canceled: false, filePath }) }); }, target);
    await canvas.click({ button: 'right', position: { x: 15, y: 15 } });
    await page.getByRole('menuitem', { name: '导出 draw.io 图表…' }).click();
    await expect.poll(() => readFile(target, 'utf8').catch(() => '')).toContain('mxGraphModel');
    await page.getByRole('button', { name: '撤销', exact: true }).click();
    await expect.poll(async () => (await read()).objects.length).toBe(0);
    await input.setInputFiles(target);
    await expect.poll(async () => (await read()).objects.length).toBe(2);
    const result = await read();
    expect(result.objects.map(o => [o.kind, o.x, o.y, o.width, o.height])).toEqual(saved.objects.map(o => [o.kind, o.x, o.y, o.width, o.height]));
    expect(result.connections[0].style?.label).toBe('下一步');
  } finally { await app.close(); await rm(root, { recursive: true, force: true }); }
});
