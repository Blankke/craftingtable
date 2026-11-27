// 用法：npx.cmd vitest run electron/canvasClipboardReferences.test.ts。验证系统剪贴板跨会话保护图片文件。
import { describe, expect, it, vi } from 'vitest';
import { newDocument } from '../src/core/document';
import { canvasClipboardHtml, CANVAS_CLIPBOARD_MIME } from '../src/core/canvasClipboardManifest';
import { readCanvasClipboardImages } from './canvasClipboardReferences';

vi.mock('electron', () => ({ clipboard: {} }));
const item = (entries: Record<string, string>) => ({ types: Object.keys(entries), getType: async (type: string) => new Blob([entries[type]]) }) as Electron.ClipboardItem;
const read = (...items: Electron.ClipboardItem[]) => readCanvasClipboardImages({ read: async () => items });

describe('画布系统剪贴板的图片引用', () => {
  it('提取来源项目及精确路径，文字与特殊字符往返无损', async () => {
    const doc = newDocument('摄影');
    const relative = 'assets/夜色 " & 茶.jpg';
    doc.assets.push({ id: crypto.randomUUID(), kind: 'image', name: '夜色', status: 'ready', path: relative });
    const html = canvasClipboardHtml(doc, '<随记>\n构图 & 光影');
    expect(html).toContain('&lt;随记&gt;<br>构图 &amp; 光影');
    expect(await read(item({ 'text/html': html, [CANVAS_CLIPBOARD_MIME]: '{}' }))).toEqual({ projectId: doc.id, paths: [relative] });
  });
  it('普通 HTML 和文字释放引用，未知内部快照或读取失败暂缓清理', async () => {
    expect(await read(item({ 'text/plain': '普通文字', 'text/html': '<b>普通文字</b>' }))).toBeNull();
    expect(await read(item({ [CANVAS_CLIPBOARD_MIME]: '完整快照' }))).toBe('unknown');
    expect(await read(item({ 'electron application/osclipboard;format="Chromium Web Custom MIME Data Format"': '旧快照' }))).toBe('unknown');
    expect(await read(item({ 'text/html': '<span data-craftingtable-images="broken">' }))).toBe('unknown');
    expect(await readCanvasClipboardImages({ read: async () => { throw Error('剪贴板被占用'); } })).toBe('unknown');
  });
});
