// 用法：canvasClipboardHtml(snapshot, plainText) 将画布快照的图片引用写入剪贴板，供应用重开后核对。
import type { ProjectDocument } from './document';

export const CANVAS_CLIPBOARD_MIME = 'application/x-craftingtable-objects';
export type CanvasClipboardImages = { projectId: string; paths: string[] };
export type CanvasClipboardProtection = CanvasClipboardImages | 'unknown' | null;

export function canvasClipboardHtml(snapshot: ProjectDocument, plainText: string): string {
  const images: CanvasClipboardImages = { projectId: snapshot.id, paths: [...new Set(snapshot.assets.filter(asset => asset.kind === 'image').map(asset => asset.path))] };
  const marker = encodeURIComponent(JSON.stringify(images));
  // HTML 粘贴目标仍显示与纯文本相同的内容，标记不会产生可见文字。
  const text = plainText.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('\n', '<br>');
  return `<span data-craftingtable-images="${marker}">${text}</span>`;
}

export function clipboardImagesFromHtml(html: string): CanvasClipboardProtection {
  const marker = /\bdata-craftingtable-images\s*=\s*"([^"]*)"/i.exec(html);
  if (!marker) return null;
  try {
    const data: unknown = JSON.parse(decodeURIComponent(marker[1]));
    if (!data || typeof data !== 'object' || !('projectId' in data) || typeof data.projectId !== 'string' ||
        !('paths' in data) || !Array.isArray(data.paths) || !data.paths.every(path => typeof path === 'string')) return 'unknown';
    return { projectId: data.projectId, paths: data.paths };
  } catch { return 'unknown'; }
}
