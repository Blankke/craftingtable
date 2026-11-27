// 用法：await writeProjectArchive(projectFolder, targetZip, [{ name: '笔记.md', content: markdown }], paths)。
// 项目文件只允许从真实素材目录读取；临时包完整关闭后再替换用户选择的目标。
import { createWriteStream } from 'node:fs';
import { realpath, rename, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { pipeline } from 'node:stream/promises';
import { ZipFile } from 'yazl';

export async function verifiedAssetFile(projectFolder: string, relative: string): Promise<string> {
  if (!/^assets\/[^/\\]+$/.test(relative) || /[:\x00-\x1f]/.test(relative)) throw Error('无效的素材路径');
  const project = await realpath(projectFolder), assets = await realpath(path.join(project, 'assets'));
  const source = await realpath(path.join(project, relative));
  if (path.dirname(assets) !== project || path.dirname(source) !== assets || !(await stat(source)).isFile()) throw Error('素材不在项目内');
  return source;
}

export async function writeProjectArchive(project: string, target: string, documents: { name: string; content: string }[], assetPaths: string[]) {
  const temporary = path.join(path.dirname(target), '.' + randomUUID() + '.tmp');
  const archive = new ZipFile();
  // 图片、音视频已经压缩，顺序流式写入避免大型素材占满内存。
  const files: { source: string; entry: string }[] = [];
  for (const entry of new Set(assetPaths)) files.push({ source: await verifiedAssetFile(project, entry), entry });
  const destination = createWriteStream(temporary, { flags: 'wx' });
  archive.on('error', error => destination.destroy(error));
  const written = pipeline(archive.outputStream, destination);
  try {
    for (const document of documents) archive.addBuffer(Buffer.from(document.content), document.name);
    for (const file of files) archive.addFile(file.source, file.entry, { compress: false });
    archive.end();
    await written;
    await rename(temporary, target);
  } catch (error) {
    destination.destroy();
    await written.catch(() => undefined);
    throw error;
  } finally {
    await rm(temporary, { force: true });
  }
}
