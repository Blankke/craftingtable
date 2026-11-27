// 使用示例：listHomeProjects(root, writeCache, encodeThumbnail) 读取首页摘要，缓存可由项目原件重建。
import { mkdir, readFile, readdir, realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import { objectAssetIds, readProjectDocument } from '../src/core/document';
import { buildProjectPreview, type HomeProject } from '../src/core/projectPreview';

const mediaInput = z.object({ id: z.string().uuid(), kind: z.enum(['image', 'video']), path: z.string(), stamp: z.string().nullable(), thumbnail: z.string().nullable() });
const indexSchema = z.object({
  previewFormat: z.literal(2), source: z.string(), name: z.string(), revision: z.number(), summary: z.object({ objects: z.number(), notes: z.number(), assets: z.number() }),
  preview: z.object({ canvas: z.string().optional(), note: z.string().optional(), media: z.string().optional() }), media: z.array(mediaInput).max(8)
});
type HomeIndex = z.infer<typeof indexSchema>;
type EncodeThumbnail = (source: string, kind: 'image' | 'video') => Promise<string | null>;

function within(root: string, file: string) {
  const relative = path.relative(root, file);
  return Boolean(relative) && !path.isAbsolute(relative) && relative !== '..' && !relative.startsWith('..' + path.sep);
}

async function fileInfo(file: string) {
  const info = await stat(file, { bigint: true });
  if (!info.isFile()) throw Error('项目条目不是文件');
  return { stamp: [info.dev, info.ino, info.size, info.mtimeNs, info.ctimeNs].join('/'), updatedAt: Number(info.mtimeMs) };
}

async function mediaSource(folder: string, relative: string) {
  const assets = path.resolve(folder, 'assets'), file = path.resolve(folder, relative);
  if (!within(assets, file)) return null;
  try {
    const [root, realAssets, source] = await Promise.all([realpath(folder), realpath(assets), realpath(file)]);
    if (!within(root, realAssets) || !within(realAssets, source)) return null;
    return { source, stamp: (await fileInfo(source)).stamp };
  } catch { return null; }
}

async function projectRow(folder: string, writeCache: (file: string, value: string) => Promise<void>, thumbnail: EncodeThumbnail): Promise<HomeProject> {
  const cache = path.join(folder, 'cache', 'home-preview.json');
  let previous: HomeIndex | undefined;
  try { previous = indexSchema.parse(JSON.parse(await readFile(cache, 'utf8'))); } catch { /* 首次或缓存不可用时从原件重建。 */ }
  for (const [file, status] of [['project.json', 'ready'], [path.join('recovery', 'latest.json'), 'recovery']] as const) {
    try {
      const full = path.join(folder, file), info = await fileInfo(full), source = file + ':' + info.stamp;
      const row = ({ name, revision, summary, preview }: HomeIndex) => ({ folder, name, revision, status, updatedAt: info.updatedAt, summary, preview });
      if (previous?.source === source) {
        const media = await Promise.all(previous.media.map(item => mediaSource(folder, item.path)));
        if (media.every((item, i) => (item?.stamp ?? null) === previous!.media[i].stamp && (!item || previous!.media[i].thumbnail !== null))) return row(previous);
      }
      const { document } = readProjectDocument(JSON.parse(await readFile(full, 'utf8')));
      const used = new Set(document.objects.flatMap(objectAssetIds));
      const candidates = [...document.assets.filter(asset => used.has(asset.id)), ...document.assets.filter(asset => !used.has(asset.id))]
        .filter(asset => asset.kind === 'image' || asset.kind === 'video').slice(0, 8);
      const media = await Promise.all(candidates.map(async asset => {
        const kind = asset.kind as 'image' | 'video', input = await mediaSource(folder, asset.path);
        const retained = previous?.media.find(item => item.id === asset.id && item.kind === kind && item.path === asset.path && item.stamp === input?.stamp);
        return { id: asset.id, kind, path: asset.path, stamp: input?.stamp ?? null, thumbnail: input ? retained?.thumbnail ?? await thumbnail(input.source, kind).catch(() => null) : null };
      }));
      const images = new Map(media.flatMap(item => item.thumbnail ? [[item.id, item.thumbnail] as const] : []));
      const index: HomeIndex = { previewFormat: 2, name: document.name, source, revision: document.revision, media, preview: buildProjectPreview(document, images),
        summary: { objects: document.objects.length, assets: document.assets.length, notes: document.notes.length } };
      try {
        await mkdir(path.dirname(cache), { recursive: true });
        if (within(await realpath(folder), await realpath(path.dirname(cache)))) await writeCache(cache, JSON.stringify(index));
      } catch { /* 只读项目仍可正常显示。 */ }
      return row(index);
    } catch { /* 主文件失效时使用最近有效快照。 */ }
  }
  return { name: path.basename(folder), folder, updatedAt: null, status: 'invalid' as const, summary: { objects: 0, assets: 0, notes: 0 }, preview: {} };
}

export async function listHomeProjects(root: string, writeCache: (file: string, content: string) => Promise<void>, thumbnail: EncodeThumbnail) {
  await mkdir(root, { recursive: true });
  const folders = (await readdir(root, { withFileTypes: true })).filter(entry => entry.isDirectory()).map(entry => path.join(root, entry.name));
  const rows = new Array<Awaited<ReturnType<typeof projectRow>>>(folders.length);
  // 最多四个项目同时读取索引，避免大量目录在首次进入时挤满磁盘队列。
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(4, folders.length) }, async () => {
    while (next < folders.length) { const i = next++; rows[i] = await projectRow(folders[i], writeCache, thumbnail); }
  }));
  return rows;
}
