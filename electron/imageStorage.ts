// 用法：storeImage 原样导入；离线调用 optimizeProjectImages 仅保留体积更小且 RGBA 完全相同的候选。
import { constants } from 'node:fs';
import { copyFile, mkdir, open, readFile, readdir, realpath, rename, rm, stat, writeFile } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import path from 'node:path';
import crypto from 'node:crypto';
import { mediaToolPath } from './mediaTools';
import { createNumberedImage } from './assetFiles';
import { readProjectDocument } from '../src/core/document';
import { IMAGE_PREVIEW_EDGES } from '../src/core/imageResolution';
import { z } from 'zod';

const execute = promisify(execFile);
const journalName = '.image-optimization.json';
async function ffmpeg(args: string[]): Promise<string> {
  const { stdout } = await execute(mediaToolPath('ffmpeg'), ['-nostdin', '-v', 'error', '-threads', '1', ...args], { timeout: 120_000, maxBuffer: 256_000, windowsHide: true });
  return stdout.trim();
}
async function pixelDigest(file: string, format = 'rgba'): Promise<string> {
  // 强制 RGBA 后比较尺寸与全部像素；包括透明像素，避免悄悄丢失细节。
  const digest = await ffmpeg(['-i', file, '-frames:v', '1', '-pix_fmt', format, '-f', 'framemd5', '-']);
  // 容器的时间基准和像素宽高比标记可以不同，只比较像素尺寸、字节数与像素摘要。
  return digest.split(/\r?\n/).filter(line => line.startsWith('#dimensions') || line && !line.startsWith('#')).map(line => line.startsWith('#') ? line : line.split(',').slice(-2).map(value => value.trim()).join(',')).join('\n');
}
async function pngCanOptimize(source: string): Promise<boolean> {
  const file = await open(source, 'r');
  try {
    const header = Buffer.alloc(33);
    if ((await file.read(header, 0, 33, 0)).bytesRead !== 33 || header.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a') return false;
    // WebP 为每通道 8 位；高位深、动画、色彩配置及方向元数据保持原文件。
    if (header[24] > 8 || header.readUInt32BE(16) > 16383 || header.readUInt32BE(20) > 16383) return false;
    let position = 8;
    const size = (await file.stat()).size, chunk = Buffer.alloc(8);
    while (position + 12 <= size) {
      if ((await file.read(chunk, 0, 8, position)).bytesRead !== 8) return false;
      const kind = chunk.toString('ascii', 4, 8), length = chunk.readUInt32BE(0);
      if (['acTL', 'iCCP', 'eXIf', 'cICP', 'cHRM', 'cLLI', 'mDCV'].includes(kind)) return false;
      // 常见 sRGB gamma 可直接转换；其他传递曲线保留原格式，避免浏览器显示偏色。
      if (kind === 'gAMA') {
        const gamma = Buffer.alloc(4);
        if (length !== 4 || (await file.read(gamma, 0, 4, position + 8)).bytesRead !== 4 || gamma.readUInt32BE() !== 45455) return false;
      }
      if (kind === 'IEND') return true;
      position += length + 12;
    }
    return false;
  } finally { await file.close(); }
}

export async function imageDimensions(file: string, applyOrientation = false): Promise<{ width: number; height: number }> {
  // 读取元数据即可放置图片，避免批量导入为了取得比例而在渲染进程展开所有原图。
  const { stdout } = await execute(mediaToolPath('ffprobe'), ['-v', 'error', '-show_entries', 'stream=width,height:stream_side_data=rotation:stream_tags=rotate', '-of', 'json', file], { timeout: 30_000, maxBuffer: 64_000, windowsHide: true });
  const stream = JSON.parse(stdout).streams[0];
  const size = z.object({ width: z.number().int().positive(), height: z.number().int().positive() }).parse(stream);
  const rotation = Number(stream.side_data_list?.find((data: { rotation?: number }) => data.rotation !== undefined)?.rotation ?? stream.tags?.rotate ?? 0);
  return applyOrientation && Math.abs(Math.round(rotation)) % 180 === 90 ? { width: size.height, height: size.width } : size;
}
// 交互入口只复制原件；图片优化在显式离线整理时逐张进行。
export function storeImage(source: string, directory: string, originalName: string): Promise<string> {
  return createNumberedImage(directory, originalName, path.extname(source).toLowerCase(),
    destination => copyFile(source, destination, constants.COPYFILE_EXCL));
}

async function withOptimizedImage<T>(source: string, directory: string, consume: (file: string, optimized: boolean) => Promise<T>): Promise<T> {
  if (path.extname(source).toLowerCase() !== '.png' || !await pngCanOptimize(source)) return consume(source, false);
  const prefix = path.join(directory, `.image-${crypto.randomUUID()}`);
  const candidates = [
    { file: prefix + '.png', args: ['-c:v', 'png', '-compression_level', '9', '-pred', 'mixed'] },
    { file: prefix + '.webp', args: ['-c:v', 'libwebp', '-lossless', '1', '-quality', '75', '-pix_fmt', 'bgra'] },
    { file: prefix + '.high.webp', args: ['-c:v', 'libwebp', '-lossless', '1', '-quality', '100', '-compression_level', '6', '-pix_fmt', 'bgra'] }
  ];
  let chosen = source, smallest = (await stat(source)).size, originalDigest: string | undefined;
  try {
    for (const { file, args } of candidates) {
      try {
        await ffmpeg(['-i', source, '-frames:v', '1', ...args, '-y', file]);
        const size = (await stat(file)).size;
        if (size >= smallest) continue;
        originalDigest ??= await pixelDigest(source);
        if (await pixelDigest(file) === originalDigest) { chosen = file; smallest = size; }
      } catch { /* 单个候选不可用时仍可从其他无损结果中选择。 */ }
    }
    return await consume(chosen, chosen !== source);
  } finally { await Promise.all(candidates.map(({ file }) => rm(file, { force: true }))); }
}

const previews = new Map<string, Promise<string>>();
// 预览编码并发上限为 2；等待中的任务只持路径，不持解码后的像素。
let previewCount = 0;
const previewQueue: (() => void)[] = [];
async function limitPreview<T>(task: () => Promise<T>): Promise<T> {
  await new Promise<void>(resolve => { const start = () => { previewCount++; resolve(); }; if (previewCount < 2) start(); else previewQueue.push(start); });
  try { return await task(); } finally { previewCount--; previewQueue.shift()?.(); }
}

export async function imagePreview(folder: string, source: string, edge: number): Promise<string> {
  if (!IMAGE_PREVIEW_EDGES.includes(edge as typeof IMAGE_PREVIEW_EDGES[number])) throw Error('图片预览尺寸无效');
  const info = await stat(source);
  const key = crypto.createHash('sha256').update(`${source}:${info.size}:${info.mtimeMs}:${edge}`).digest('hex');
  const directory = path.join(folder, 'cache', 'image-previews'), output = path.join(directory, `${key}.webp`);
  await mkdir(directory, { recursive: true });
  const project = await realpath(folder), cache = await realpath(directory);
  if (!cache.startsWith(project + path.sep)) throw Error('预览目录无效');
  const cached = async () => {
    const real = await realpath(output).catch(() => null);
    if (real && path.dirname(real) !== cache) throw Error('预览文件路径无效');
    return real && (await stat(real)).isFile();
  };
  // 热缓存直接返回，不能排在尚未完成的其他图片编码后面；重开、缩放和返回视口应立即复用。
  if (await cached()) return output;
  const pending = previews.get(output);
  if (pending) return pending;
  const prepare = limitPreview(async () => {
    if (await cached()) return output;
    const temporary = path.join(directory, `.preview-${crypto.randomUUID()}.webp`);
    try {
      await ffmpeg(['-i', source, '-frames:v', '1', '-vf', `scale=w='min(${edge},iw)':h='min(${edge},ih)':force_original_aspect_ratio=decrease`, '-c:v', 'libwebp', '-lossless', '1', '-quality', '50', '-pix_fmt', 'bgra', '-y', temporary]);
      await rename(temporary, output);
      // 缓存可再生，限制总磁盘体积 128 MiB，同时限制 256 个档位文件。
      const files = await readdir(directory);
      const entries = await Promise.all(files.filter(name => /^[a-f0-9]{64}\.webp$/.test(name)).map(async name => { const file = path.join(directory, name); return { file, ...await stat(file).catch(() => ({ size: 0, mtimeMs: 0 })) }; }));
      entries.sort((a, b) => a.mtimeMs - b.mtimeMs);
      let bytes = entries.reduce((sum, entry) => sum + entry.size, 0), count = entries.length;
      for (const entry of entries) {
        if (bytes <= 128 * 1024 * 1024 && count <= 256) break;
        if (entry.file === output || previews.has(entry.file)) continue;
        await rm(entry.file, { force: true }); bytes -= entry.size; count--;
      }
      return output;
    } finally { await rm(temporary, { force: true }); }
  });
  previews.set(output, prepare);
  try { return await prepare; } finally { previews.delete(output); }
}

async function atomicJson(file: string, content: string): Promise<void> {
  const temporary = `${file}.${crypto.randomUUID()}.tmp`;
  const handle = await open(temporary, 'wx');
  try { await handle.writeFile(content); await handle.sync(); } finally { await handle.close(); }
  try { await rename(temporary, file); } finally { await rm(temporary, { force: true }); }
}
const journalSchema = z.object({ updates: z.array(z.object({ relative: z.string(), content: z.string() })), obsolete: z.array(z.string()), count: z.number().int().nonnegative(), before: z.number().nonnegative(), after: z.number().nonnegative() });
type ImageJournal = z.infer<typeof journalSchema>;

export async function finishImageOptimization(folder: string): Promise<ImageJournal | null> {
  const file = path.join(folder, journalName);
  const content = await readFile(file, 'utf8').catch((error: NodeJS.ErrnoException) => { if (error.code === 'ENOENT') return null; throw error; });
  if (content === null) return null;
  const journal = journalSchema.parse(JSON.parse(content));
  const root = await realpath(folder), assets = await realpath(path.join(folder, 'assets'));
  if (path.dirname(assets) !== root) throw Error('图片整理素材路径无效');
  const referenced = new Set<string>();
  // 恢复日志仅允许更新项目正文和恢复快照，删除的范围限定为项目 assets 内的普通文件。
  for (const update of journal.updates) {
    if (update.relative !== 'project.json' && !/^recovery\/[\w.-]+\.json$/.test(update.relative)) throw Error('图片整理日志路径无效');
    const parent = await realpath(path.dirname(path.join(folder, update.relative)));
    if (parent !== root && parent !== path.join(root, 'recovery')) throw Error('图片整理日志路径无效');
    // 完成所有预检后再写盘，历史快照也要保持有效引用。
    const { document } = readProjectDocument(JSON.parse(update.content));
    document.assets.forEach(asset => referenced.add(asset.path));
    for (const asset of document.assets) if (asset.kind === 'image' && asset.status !== 'missing') {
      const file = await realpath(path.resolve(folder, asset.path));
      if (path.dirname(file) !== assets) throw Error('图片整理素材路径无效');
    }
  }
  for (const relative of journal.obsolete) {
    if (!/^assets\/[^/\\]+$/.test(relative)) throw Error('图片整理素材路径无效');
    if (referenced.has(relative)) throw Error('图片整理不能移除仍被引用的素材');
    const source = path.join(folder, relative), real = await realpath(source).catch(() => null);
    if (real && path.dirname(real) !== assets) throw Error('图片整理素材路径无效');
  }
  for (const update of journal.updates) await atomicJson(path.join(folder, update.relative), update.content);
  for (const relative of journal.obsolete) await rm(path.join(folder, relative), { force: true });
  await rm(file);
  return journal;
}

export async function optimizeProjectImages(folder: string, progress: (done: number, total: number) => void = () => undefined): Promise<{ count: number; before: number; after: number }> {
  const resumed = await finishImageOptimization(folder);
  if (resumed) return resumed;
  const primary = await readFile(path.join(folder, 'project.json'), 'utf8');
  const { document } = readProjectDocument(JSON.parse(primary));
  const files = ['project.json', ...(await readdir(path.join(folder, 'recovery')).catch(() => [])).filter(name => name.endsWith('.json')).map(name => `recovery/${name}`)];
  const snapshots = await Promise.all(files.map(async relative => ({ relative, content: await readFile(path.join(folder, relative), 'utf8') })));
  const paths = new Set(document.assets.filter(asset => asset.kind === 'image').map(asset => asset.path));
  const replacements = new Map<string, string>(), created: string[] = [];
  let before = 0, after = 0, done = 0;
  const root = await realpath(folder), assets = await realpath(path.join(folder, 'assets'));
  if (path.dirname(assets) !== root) throw Error('素材目录无效');
  try {
    for (const relative of paths) {
      if (!/^assets\/[^/\\]+$/.test(relative)) throw Error('素材路径无效');
      const source = await realpath(path.join(folder, relative));
      if (path.dirname(source) !== assets) throw Error('素材路径无效');
      const size = (await stat(source)).size; before += size; after += size;
      await withOptimizedImage(source, assets, async (file, optimized) => {
        if (!optimized) return;
        const name = await createNumberedImage(assets, path.basename(source), path.extname(file), destination => copyFile(file, destination, constants.COPYFILE_EXCL));
        const replacement = `assets/${name}`; created.push(path.join(folder, replacement));
        replacements.set(relative, replacement); after += (await stat(file)).size - size;
      });
      progress(++done, paths.size);
    }
    // 先确认离线处理期间项目未被其他实例改写，再准备可以恢复的原子提交。
    for (const snapshot of snapshots) if (await readFile(path.join(folder, snapshot.relative), 'utf8') !== snapshot.content) throw Error('项目正在被修改，请关闭应用后重试');
    if (!replacements.size) return { count: 0, before, after };
    const updates = snapshots.flatMap(snapshot => {
      const data = JSON.parse(snapshot.content);
      let changed = false;
      for (const asset of data.assets ?? []) {
        const replacement = replacements.get(asset.path);
        if (replacement) { asset.path = replacement; asset.name = asset.name.replace(/\.[^.]+$/, path.extname(replacement)); changed = true; }
      }
      if (!changed) return [];
      // 修订号变化使首页缓存自动失效；保留历史快照的其他内容和格式。
      data.revision++;
      return [{ relative: snapshot.relative, content: JSON.stringify(data) }];
    }).sort((a, b) => Number(a.relative === 'project.json') - Number(b.relative === 'project.json'));
    const journal: ImageJournal = { updates, obsolete: [...replacements.keys()], count: replacements.size, before, after };
    await atomicJson(path.join(folder, journalName), JSON.stringify(journal));
    await finishImageOptimization(folder);
    return { count: journal.count, before, after };
  } catch (error) {
    // 提交前失败可移除本次新文件；日志建立后交给下一次打开/整理继续，旧素材暂留。
    if (!await stat(path.join(folder, journalName)).then(() => true).catch(() => false)) await Promise.all(created.map(file => rm(file, { force: true })));
    throw error;
  }
}

// 用法：关闭应用后调用 convertProjectAvifToPng(项目目录, 进度回调)；同步主文档和恢复快照。
export async function convertProjectAvifToPng(folder: string, progress: (done: number, total: number) => void = () => undefined): Promise<{ count: number; before: number; after: number }> {
  const resumed = await finishImageOptimization(folder);
  if (resumed) return resumed;
  const root = await realpath(folder), assets = await realpath(path.join(root, 'assets'));
  if (path.dirname(assets) !== root) throw Error('素材目录无效');
  const names = (await readdir(assets, { withFileTypes: true })).filter(entry => entry.isFile() && /\.avif$/i.test(entry.name)).map(entry => entry.name);
  const files = ['project.json', ...(await readdir(path.join(root, 'recovery')).catch(() => [])).filter(name => name.endsWith('.json')).map(name => `recovery/${name}`)];
  const snapshots = await Promise.all(files.map(async relative => ({ relative, content: await readFile(path.join(root, relative), 'utf8') })));
  const replacements = new Map<string, string>(), created: string[] = [];
  let before = 0, after = 0, done = 0;
  try {
    for (const name of names) {
      const source = await realpath(path.join(assets, name));
      if (path.dirname(source) !== assets) throw Error('AVIF 素材路径无效');
      const temporary = path.join(assets, `.avif-conversion-${crypto.randomUUID()}.png`);
      try {
        // 16 位 RGBA PNG 保留 10 位 AVIF 的解码精度及透明通道。
        await ffmpeg(['-i', source, '-frames:v', '1', '-pix_fmt', 'rgba64be', '-c:v', 'png', '-compression_level', '9', '-pred', 'mixed', '-y', temporary]);
        if (await pixelDigest(source, 'rgba64be') !== await pixelDigest(temporary, 'rgba64be')) throw Error(`图片像素校验失败：${name}`);
        let target = path.join(assets, path.parse(name).name + '.png');
        try { await copyFile(temporary, target, constants.COPYFILE_EXCL); }
        catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
          const numbered = await createNumberedImage(assets, name, '.png', destination => copyFile(temporary, destination, constants.COPYFILE_EXCL));
          target = path.join(assets, numbered);
        }
        created.push(target);
        const relative = `assets/${name}`, replacement = `assets/${path.basename(target)}`;
        replacements.set(relative, replacement);
        before += (await stat(source)).size;
        after += (await stat(target)).size;
        progress(++done, names.length);
      } finally { await rm(temporary, { force: true }); }
    }
    // 全部文件校验完成后再更新项目引用；期间若应用写入，拒绝提交。
    for (const snapshot of snapshots) if (await readFile(path.join(root, snapshot.relative), 'utf8') !== snapshot.content) throw Error('项目正在被修改，请关闭应用后重试');
    if (!replacements.size) return { count: 0, before, after };
    const updates = snapshots.flatMap(snapshot => {
      const data = JSON.parse(snapshot.content);
      let changed = false;
      for (const asset of data.assets ?? []) {
        const replacement = replacements.get(asset.path);
        if (replacement) { asset.path = replacement; asset.name = asset.name.replace(/\.[^.]+$/, '.png'); changed = true; }
      }
      if (!changed) return [];
      data.revision++;
      return [{ relative: snapshot.relative, content: JSON.stringify(data) }];
    }).sort((a, b) => Number(a.relative === 'project.json') - Number(b.relative === 'project.json'));
    const journal: ImageJournal = { updates, obsolete: [...replacements.keys()], count: replacements.size, before, after };
    await atomicJson(path.join(root, journalName), JSON.stringify(journal));
    await finishImageOptimization(root);
    return { count: journal.count, before, after };
  } catch (error) {
    if (!await stat(path.join(root, journalName)).then(() => true).catch(() => false)) await Promise.all(created.map(file => rm(file, { force: true })));
    throw error;
  }
}
