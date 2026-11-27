// 使用示例：npx vitest run electron/homeProjects.test.ts；以临时项目检验首页缓存和恢复。
import { it, expect } from 'vitest';
import { copyFile, mkdir, mkdtemp, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { newDocument } from '../src/core/document';
import { listHomeProjects } from './homeProjects';

it('只改笔记时复用缩略图，文件替换时更新，主文件损坏时回退有效快照', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'home-index-')), folder = path.join(root, 'project');
  const file = path.join(folder, 'project.json'), asset = path.join(folder, 'assets', 'a.png');
  let encodes = 0;
  const list = () => listHomeProjects(root, writeFile, async () => 'data:image/jpeg;base64,' + ++encodes);
  try {
    await mkdir(path.dirname(asset), { recursive: true });
    const doc = newDocument('首页样本');
    doc.assets.push({ id: crypto.randomUUID(), path: 'assets/a.png', name: 'a', status: 'ready', kind: 'image' });
    await writeFile(file, JSON.stringify(doc)); await writeFile(asset, '样本');
    expect((await list())[0].preview.media).toContain(',1');
    expect((await list())[0].updatedAt).toBe(Number((await stat(file, { bigint: true })).mtimeMs));
    doc.revision++; doc.name = '编辑后'; await writeFile(file, JSON.stringify(doc));
    expect((await list())[0].name).toBe('编辑后'); expect(encodes).toBe(1);
    await writeFile(asset, '替换的图像');
    expect((await list())[0].preview.media).toContain(',2');
    await mkdir(path.join(folder, 'recovery'));
    await copyFile(file, path.join(folder, 'recovery', 'latest.json'));
    await writeFile(file, '{');
    expect((await list())[0].status).toBe('recovery');
  } finally { await rm(root, { recursive: true, force: true }); }
});
