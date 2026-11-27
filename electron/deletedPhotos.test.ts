// 用法：npx.cmd vitest run electron/deletedPhotos.test.ts；所有文件均为临时项目内的测试数据。
import { afterEach, beforeEach, expect, it } from 'vitest';
import os from 'node:os';
import path from 'node:path';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { newDocument } from '../src/core/document';
import { collectRemovedPhotos, recordRemovedPhotos } from './deletedPhotos';

let folder: string;
const photo = 'assets/photo.png';
beforeEach(async () => {
  folder = await mkdtemp(path.join(os.tmpdir(), 'workbench-photo-gc-'));
  await mkdir(path.join(folder, 'assets')); await mkdir(path.join(folder, 'recovery'));
  await writeFile(path.join(folder, photo), 'original');
});
afterEach(async () => { await rm(folder, { recursive: true, force: true }); });

it('依次保护主文件、恢复快照和剪贴板，最后只回收已登记的照片', async () => {
  await writeFile(path.join(folder, 'assets/user.png'), 'untouched');
  const doc = newDocument('删除照片');
  doc.assets.push({ id: crypto.randomUUID(), name: '照片', path: photo, kind: 'image', status: 'ready' });
  await recordRemovedPhotos(folder, [photo]);
  await collectRemovedPhotos(folder, doc, null);
  const latest = path.join(folder, 'recovery/latest.json');
  await writeFile(latest, JSON.stringify(doc));
  doc.assets = [];
  await collectRemovedPhotos(folder, doc, null);
  await writeFile(latest, JSON.stringify(doc));
  await collectRemovedPhotos(folder, doc, 'unknown');
  await collectRemovedPhotos(folder, doc, { projectId: doc.id, paths: [photo] });
  expect(await readFile(path.join(folder, photo), 'utf8')).toBe('original');
  await collectRemovedPhotos(folder, doc, null);
  await expect(readFile(path.join(folder, photo))).rejects.toMatchObject({ code: 'ENOENT' });
  expect(await readFile(path.join(folder, 'assets/user.png'), 'utf8')).toBe('untouched');
});

it('用户用同名文件替换原图后保留新文件', async () => {
  await recordRemovedPhotos(folder, [photo, '../unmanaged.jpg']);
  await writeFile(path.join(folder, photo), 'user replacement');
  await collectRemovedPhotos(folder, newDocument('替换照片'), null);
  expect(await readFile(path.join(folder, photo), 'utf8')).toBe('user replacement');
});

it('无法解读恢复快照时保留照片和登记记录', async () => {
  await recordRemovedPhotos(folder, [photo]);
  await writeFile(path.join(folder, 'recovery/latest.json'), '{');
  await expect(collectRemovedPhotos(folder, newDocument('恢复'), null)).rejects.toThrow();
  expect(await readFile(path.join(folder, photo), 'utf8')).toBe('original');
});
