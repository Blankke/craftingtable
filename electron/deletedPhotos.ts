// 用法：项目保存后登记失去引用的照片，在新会话打开项目时核对快照后回收。
import path from 'node:path';
import { lstat, mkdir, readFile, readdir, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { z } from 'zod';
import { readProjectDocument, type ProjectDocument } from '../src/core/document';
import type { CanvasClipboardProtection } from '../src/core/canvasClipboardManifest';

export const removedPhotoIndex = 'cache/deleted-photos.json';
const relativePhoto = /^assets\/[^/\\:]+\.(?:avif|bmp|gif|jpe?g|png|webp)$/i;
const indexSchema = z.array(z.object({ file: z.string().regex(relativePhoto), identity: z.string() }));
type Entry = z.infer<typeof indexSchema>[number];
const missing = (error: unknown) => (error as NodeJS.ErrnoException).code === 'ENOENT';
function key(file: string) {
  const normalized = path.posix.normalize(file.replaceAll('\\', '/'));
  return process.platform === 'win32' ? normalized.toLowerCase() : normalized;
}

async function indexLocation(folder: string) {
  const root = await realpath(folder);
  const cache = path.join(root, 'cache'), assets = path.join(root, 'assets');
  await mkdir(cache, { recursive: true });
  if (key(await realpath(cache)) !== key(cache) || key(await realpath(assets)) !== key(assets)) throw Error('回收目录指向项目外部');
  return path.join(root, removedPhotoIndex);
}

async function readIndex(file: string): Promise<Entry[]> {
  try {
    if (!(await lstat(file)).isFile()) throw Error('照片回收记录不是普通文件');
    return indexSchema.parse(JSON.parse(await readFile(file, 'utf8')));
  } catch (error) { if (missing(error)) return []; throw error; }
}

async function saveIndex(file: string, entries: Entry[]) {
  if (!entries.length) { await rm(file, { force: true }); return; }
  const temporary = file + '.' + crypto.randomUUID() + '.tmp';
  try { await writeFile(temporary, JSON.stringify(entries), {flag:'wx'}); await rename(temporary, file); }
  finally { await rm(temporary, {force:true}); }
}

async function fileIdentity(file: string) {
  try {
    const stat = await lstat(file, { bigint: true });
    return stat.isFile() ? [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.birthtimeNs].join('/') : null;
  } catch (error) { if (missing(error)) return null; throw error; }
}

export async function recordRemovedPhotos(folder: string, removed: string[]) {
  const candidates = [...new Set(removed)].filter(file => relativePhoto.test(file));
  if (!candidates.length) return;
  const index = await indexLocation(folder);
  const entries = new Map((await readIndex(index)).map(entry => [key(entry.file), entry]));
  for (const file of candidates) {
    const identity = await fileIdentity(path.join(folder, file));
    if (identity) entries.set(key(file), {file, identity});
  }
  await saveIndex(index, [...entries.values()]);
}

export async function collectRemovedPhotos(folder: string, doc: ProjectDocument, clipboard: CanvasClipboardProtection) {
  if (clipboard === 'unknown') return;
  const index = await indexLocation(folder), entries = await readIndex(index);
  if (!entries.length) return;
  const live = new Set(doc.assets.map(asset => key(asset.path)));
  if (clipboard?.projectId === doc.id) for (const file of clipboard.paths) live.add(key(file));
  // latest 与迁移前的原件都可能被用户恢复。任何快照无法核对时，保留待处理文件。
  const recovery = path.join(folder, 'recovery');
  const snapshots = await readdir(recovery, { withFileTypes: true }).catch(error => { if (missing(error)) return []; throw error; });
  for (const snapshot of snapshots.filter(item => item.name.endsWith('.json'))) {
    if (!snapshot.isFile()) return;
    const { document } = readProjectDocument(JSON.parse(await readFile(path.join(recovery, snapshot.name), 'utf8')));
    for (const asset of document.assets) live.add(key(asset.path));
  }
  const retained: Entry[] = [];
  for (const entry of entries) {
    if (live.has(key(entry.file))) { retained.push(entry); continue; }
    const file = path.join(folder, entry.file);
    // 编号可能被复用，用户也可能从文件管理器替换原图。
    if (await fileIdentity(file) === entry.identity) await rm(file);
  }
  await saveIndex(index, retained);
}
