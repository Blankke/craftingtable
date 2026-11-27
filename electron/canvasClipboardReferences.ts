// 用法：项目打开且存在回收候选时 await readCanvasClipboardImages()；'unknown' 表示暂缓磁盘回收。
import { clipboard } from 'electron';
import { CANVAS_CLIPBOARD_MIME, clipboardImagesFromHtml, type CanvasClipboardProtection } from '../src/core/canvasClipboardManifest';

export async function readCanvasClipboardImages(source: Pick<Electron.Clipboard, 'read'> = clipboard): Promise<CanvasClipboardProtection> {
  try {
    const items = await source.read();
    let customData = false;
    for (const item of items) {
      if (item.types.includes('text/html')) {
        const html = await item.getType('text/html');
        if (html.size > 8 * 1024 * 1024) return 'unknown';
        const result = clipboardImagesFromHtml(await html.text());
        if (result !== null) return result;
      }
      // 旧会话或只保留 Chromium 自定义格式的剪贴板管理器缺少 HTML 标记。
      if (item.types.some(type => type.includes(CANVAS_CLIPBOARD_MIME) || /web custom mime data format|web-custom-data|web-custom-pasteboard-data/i.test(type))) customData = true;
    }
    return customData ? 'unknown' : null;
  } catch { return 'unknown'; }
}
