// 用法：npm run test:unit；使用本项目离线 FFmpeg 验证无损、预览与项目整理事务。
import { afterEach, expect, it, vi } from 'vitest';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { copyFile, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { newDocument } from '../src/core/document';
import { convertProjectAvifToPng, finishImageOptimization, imagePreview, optimizeProjectImages, storeImage } from './imageStorage';
vi.mock('./mediaTools', () => ({ mediaToolPath: (name: string) => path.resolve('vendor', `${process.platform === 'win32' ? 'win' : process.platform}-${process.arch}`, name + (process.platform === 'win32' ? '.exe' : '')) }));
const execute = promisify(execFile), roots: string[] = [];
const ffmpeg = path.resolve('vendor', `${process.platform === 'win32' ? 'win' : process.platform}-${process.arch}`, 'ffmpeg' + (process.platform === 'win32' ? '.exe' : ''));
afterEach(async () => { await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))); });
async function fixture() {
  const root = await mkdtemp(path.join(os.tmpdir(), 'workbench-image-unit-')); roots.push(root);
  const assets = path.join(root, 'assets'); await mkdir(assets); await mkdir(path.join(root, 'recovery'));
  const source = path.join(root, 'source.png');
  await execute(ffmpeg, ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc=size=1024x768,format=rgba', '-frames:v', '1', '-y', source], { windowsHide: true });
  return { root, assets, source };
}
it('原始 PNG 直接入库，多次并发导入独立编号，并逐字节保留透明图', async () => {
  const { root, assets, source } = await fixture();
  const input = path.join(root, 'transparent.png');
  await execute(ffmpeg, ['-v', 'error', '-i', source, '-vf', 'colorchannelmixer=aa=0.5', '-frames:v', '1', '-y', input], { windowsHide: true });
  const names = await Promise.all([storeImage(input, assets, 'image.png'), storeImage(input, assets, 'image.png')]);
  expect(names.sort()).toEqual(['图片-001.png', '图片-002.png']);
  const original = await readFile(input);
  for (const name of names) expect((await readFile(path.join(assets, name))).equals(original)).toBe(true);
});
it('预览按档位缩小，不放大小图，同一请求复用文件且拒绝任意档位', async () => {
  const { root, source } = await fixture();
  const [a, b] = await Promise.all([imagePreview(root, source, 128), imagePreview(root, source, 128)]);
  expect(a).toBe(b);
  const probe = ffmpeg.replace(/ffmpeg(\.exe)?$/, 'ffprobe$1');
  const dimensions = async (file: string) => JSON.parse((await execute(probe, ['-v', 'error', '-show_entries', 'stream=width,height', '-of', 'json', file])).stdout).streams[0];
  expect(await dimensions(a)).toEqual({ width: 128, height: 96 });
  expect(await dimensions(await imagePreview(root, source, 2048))).toEqual({ width: 1024, height: 768 });
  await expect(imagePreview(root, source, 777)).rejects.toThrow('尺寸无效');
});
it('已压缩 JPEG、动画 PNG 和色彩配置图片不重编码，损坏 PNG 可按原样保存', async () => {
  const { root, source, assets } = await fixture();
  await copyFile('tests/fixtures/sample.jpg', path.join(root, 'source.jpg'));
  const jpg = await storeImage(path.join(root, 'source.jpg'), assets, '照片.jpg');
  expect(await readFile(path.join(assets, jpg))).toEqual(await readFile(path.join(root, 'source.jpg')));
  const png = await readFile(source);
  for (const type of ['acTL', 'iCCP']) {
    const chunk = Buffer.alloc(12); chunk.write(type, 4);
    const file = path.join(root, `${type}.png`); await writeFile(file, Buffer.concat([png.subarray(0, 33), chunk, png.subarray(33)]));
    const name = await storeImage(file, assets, `${type}.png`);
    expect(name.endsWith('.png')).toBe(true);
    expect(await readFile(path.join(assets, name))).toEqual(await readFile(file));
  }
  await writeFile(path.join(root, 'bad.png'), 'bad');
  expect(await storeImage(path.join(root, 'bad.png'), assets, 'bad.png')).toBe('bad-001.png');
});
it('整理同步主文档与全部恢复引用，移除替换的原件，重复执行保持稳定', async () => {
  const { root, source, assets } = await fixture();
  await copyFile(source, path.join(assets, 'source.png'));
  const doc = newDocument('整理测试'), assetId = crypto.randomUUID();
  doc.assets.push({ id: assetId, name: 'source.png', path: 'assets/source.png', kind: 'image', status: 'ready' });
  doc.objects.push({ id: crypto.randomUUID(), kind: 'image', assetId, x: 1, y: 2, width: 200, height: 150, groupId: null, crop: { x: .1, y: .2, width: .7, height: .6 } });
  for (const relative of ['project.json', 'recovery/latest.json']) await writeFile(path.join(root, relative), JSON.stringify(doc));
  const digest = async (file: string) => (await execute(ffmpeg, ['-v', 'error', '-i', file, '-pix_fmt', 'rgba', '-f', 'md5', '-'])).stdout;
  const originalDigest = await digest(source);
  const result = await optimizeProjectImages(root);
  expect(result.count).toBe(1); expect(result.after).toBeLessThan(result.before);
  const current = JSON.parse(await readFile(path.join(root, 'project.json'), 'utf8'));
  expect(current.objects).toEqual(doc.objects); expect(current.assets[0].id).toBe(assetId);
  expect(current.assets[0].path).toBe('assets/source-001.webp');
  expect(JSON.parse(await readFile(path.join(root, 'recovery/latest.json'), 'utf8')).assets).toEqual(current.assets);
  expect(await readdir(assets)).toEqual(['source-001.webp']);
  expect(await digest(path.join(assets, 'source-001.webp'))).toBe(originalDigest);
  expect((await optimizeProjectImages(root)).count).toBe(0);
  expect(await finishImageOptimization(root)).toBeNull();
});
it('离线整理保留历史 AVIF 与 JPEG 的文件、路径和恢复引用', async () => {
  const {root, assets, source} = await fixture(), doc = newDocument('历史照片');
  const jpg = path.join(assets, 'old.jpg'), avif = path.join(assets, 'old.avif');
  await copyFile('tests/fixtures/sample.jpg', jpg);
  await execute(ffmpeg, ['-v','error','-i',source,'-vf','scale=96:72','-frames:v','1','-c:v','libaom-av1','-cpu-used','8','-y',avif], {windowsHide:true});
  const originals = [await readFile(jpg), await readFile(avif)];
  for (const name of ['old.jpg','old.avif']) doc.assets.push({id:crypto.randomUUID(),name,path:'assets/'+name,kind:'image',status:'ready'});
  for (const name of ['project.json','recovery/latest.json']) await writeFile(path.join(root,name), JSON.stringify(doc));
  expect((await optimizeProjectImages(root)).count).toBe(0);
  expect((await readFile(jpg)).equals(originals[0])).toBe(true);
  expect((await readFile(avif)).equals(originals[1])).toBe(true);
  expect(JSON.parse(await readFile(path.join(root,'project.json'),'utf8'))).toEqual(doc);
  expect(JSON.parse(await readFile(path.join(root,'recovery/latest.json'),'utf8'))).toEqual(doc);
});
it('AVIF 转 PNG 保留 16 位解码像素并同步当前项目与历史快照', async () => {
  const { root, assets, source } = await fixture();
  const avif = path.join(assets, 'photo.avif');
  await execute(ffmpeg, ['-v', 'error', '-i', source, '-vf', 'scale=96:72', '-pix_fmt', 'yuv444p10le', '-c:v', 'libaom-av1', '-cpu-used', '8', '-frames:v', '1', '-y', avif], { windowsHide: true });
  const doc = newDocument('格式转换'), assetId = crypto.randomUUID();
  doc.assets.push({ id: assetId, name: 'photo.avif', path: 'assets/photo.avif', kind: 'image', status: 'ready' });
  for (const relative of ['project.json', 'recovery/latest.json']) await writeFile(path.join(root, relative), JSON.stringify(doc));
  const digest = async (file: string) => (await execute(ffmpeg, ['-v', 'error', '-i', file, '-frames:v', '1', '-pix_fmt', 'rgba64be', '-f', 'framemd5', '-'])).stdout.split('\n').find(line => line && !line.startsWith('#'))?.split(',').at(-1)?.trim();
  const original = await digest(avif);
  expect((await convertProjectAvifToPng(root)).count).toBe(1);
  const png = path.join(assets, 'photo.png');
  expect(await digest(png)).toBe(original);
  for (const relative of ['project.json', 'recovery/latest.json']) {
    const updated = JSON.parse(await readFile(path.join(root, relative), 'utf8'));
    expect(updated.assets[0]).toMatchObject({ id: assetId, name: 'photo.png', path: 'assets/photo.png' });
    expect(updated.revision).toBe(doc.revision + 1);
  }
  expect(await readdir(assets)).toEqual(['photo.png']);
  expect((await convertProjectAvifToPng(root)).count).toBe(0);
});
it('事务日志可重复恢复，并在写盘前拒绝越界路径', async () => {
  const { root } = await fixture(), doc = newDocument('恢复测试');
  const journal = { updates: [{ relative: 'project.json', content: JSON.stringify(doc) }], obsolete: [], count: 0, before: 0, after: 0 };
  await writeFile(path.join(root, '.image-optimization.json'), JSON.stringify(journal));
  await finishImageOptimization(root);
  expect(JSON.parse(await readFile(path.join(root, 'project.json'), 'utf8')).id).toBe(doc.id);
  journal.updates.push({ relative: '../escape.json', content: '{}' });
  await writeFile(path.join(root, '.image-optimization.json'), JSON.stringify(journal));
  await expect(finishImageOptimization(root)).rejects.toThrow('日志路径无效');
  expect(JSON.parse(await readFile(path.join(root, 'project.json'), 'utf8')).id).toBe(doc.id);
});
