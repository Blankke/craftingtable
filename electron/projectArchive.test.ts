// 运行范例：npx vitest run electron/projectArchive.test.ts。验证离线笔记包和图片完整性。
import { expect, it } from 'vitest';
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { newNote } from '../src/core/note';
import { canvasTextFromPlainText } from '../src/core/canvasText';
import { portableNoteMarkdown } from '../src/core/noteMarkdown';
import { writeProjectArchive } from './projectArchive';

it('导出的 ZIP 在项目外独立解包，非法素材路径不影响已有文件', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'workbench-note-archive-'));
  try {
    const project = path.join(root, 'source'), zip = path.join(root, 'export.zip'), extracted = path.join(root, 'unpacked');
    await mkdir(path.join(project, 'assets'), { recursive: true });
    const asset = { id: crypto.randomUUID(), path: 'assets/图 A.png', kind: 'image' as const, name: '照片', status: 'ready' as const };
    const bytes = await readFile('tests/fixtures/sample.png');
    await writeFile(path.join(project, asset.path), bytes);
    const note = newNote('采访'), entry = '采访.md';
    note.document = canvasTextFromPlainText('![[照片]]');
    const portable = portableNoteMarkdown(note, [asset]);
    await writeProjectArchive(project, zip, [{ name: entry, content: portable.markdown }], portable.assetPaths);
    const original = await readFile(zip);
    await expect(writeProjectArchive(project, zip, [], ['assets/../secret'])).rejects.toThrow();
    expect(await readFile(zip)).toEqual(original);
    await rm(project, { recursive: true });
    if (process.platform === 'win32') {
      // 路径以环境变量传入，避免 PowerShell 将文件名当成命令。
      execFileSync('powershell.exe', ['-NoProfile', '-Command', 'Expand-Archive -LiteralPath $env:NOTE_ZIP -DestinationPath $env:NOTE_OUT'], { env: { ...process.env, NOTE_ZIP: zip, NOTE_OUT: extracted } });
    } else execFileSync('unzip', ['-q', zip, '-d', extracted]);
    expect(await readFile(path.join(extracted, entry), 'utf8')).toBe(portable.markdown);
    expect(await readFile(path.join(extracted, asset.path))).toEqual(bytes);
    expect((await readdir(root)).sort()).toEqual(['export.zip', 'unpacked']);
  } finally { await rm(root, { force: true, recursive: true }); }
}, 20000);
