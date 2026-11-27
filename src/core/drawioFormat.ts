// 用法：readDrawioPages(xml) 读取页签；readDrawioModel(page) 展开标准或压缩的 mxGraphModel。
// 与 diagrams.net 交换单页图时保留基本图形；进阶样式只在用户确认后简化。
import type { shapeKinds } from './document';

export type ShapeKind = typeof shapeKinds[number] | 'text';
export const drawioShapes: Partial<Record<ShapeKind, string>> = {
  rectangle: 'shape=rectangle', roundedRectangle: 'rounded=1', text: 'text', ellipse: 'ellipse', diamond: 'rhombus',
  triangle: 'triangle', hexagon: 'hexagon', parallelogram: 'shape=parallelogram', trapezoid: 'shape=trapezoid',
  cylinder: 'shape=cylinder', document: 'shape=document', cloud: 'ellipse;shape=cloud', star: 'shape=mxgraph.basic.star',
  actor: 'shape=umlActor', process: 'shape=process', terminator: 'shape=terminator', cube: 'shape=cube',
  folder: 'shape=folder', callout: 'shape=callout'
};
export function readShape(style: Map<string, string>): ShapeKind | undefined {
  if (style.has('text')) return 'text';
  const named = style.get('shape') || style.get('$base');
  if (!named || named === 'rectangle') return style.get('rounded') === '1' ? 'roundedRectangle' : 'rectangle';
  if (named === 'rhombus') return 'diamond';
  if (named === 'umlActor') return 'actor';
  if (named === 'mxgraph.basic.star') return 'star';
  if (named === 'text') return 'text';
  return Object.hasOwn(drawioShapes, named) ? named as ShapeKind : undefined;
}

export const MAX_DRAWIO_BYTES = 16 * 1024 * 1024;
export function parseXml(xml: string) {
  if (xml.length > MAX_DRAWIO_BYTES || /<!DOCTYPE|<!ENTITY/i.test(xml)) throw Error('图表过大或包含不可处理的 XML 声明');
  const document = new DOMParser().parseFromString(xml, 'application/xml');
  if (document.getElementsByTagName('parsererror').length) throw Error('图表 XML 无法解析');
  return document.documentElement;
}
export function readDrawioPages(xml: string): { name: string; element: Element }[] {
  const root = parseXml(xml);
  if (root.tagName === 'mxGraphModel') return [{ name: '1', element: root }];
  if (root.tagName !== 'mxfile') throw Error('请选择 diagrams.net 的 .drawio 或图表 XML 文件');
  const pages = Array.from(root.children).filter(element => element.tagName === 'diagram');
  if (!pages.length) throw Error('文件中没有图表页');
  return pages.map((element, i) => ({ name: element.getAttribute('name') || String(i + 1), element }));
}
export async function readDrawioModel(page: Element) {
  if (page.tagName === 'mxGraphModel') return page;
  const raw = page.querySelector(':scope > mxGraphModel');
  if (raw) return raw;
  const data = (page.textContent ?? '').trim();
  if (data.startsWith('<')) return parseXml(data);
  // diagrams.net 依次使用 encodeURIComponent、raw DEFLATE 和 base64。限制展开后的字节数。
  const bytes = Uint8Array.from(atob(data), c => c.charCodeAt(0));
  const reader = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate-raw')).getReader();
  const decoder = new TextDecoder();
  let size = 0, expanded = '';
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_DRAWIO_BYTES) { await reader.cancel(); throw Error('图表展开后超过 16 MiB'); }
      expanded += decoder.decode(value, { stream: true });
    }
    return parseXml(decodeURIComponent(expanded + decoder.decode()));
  } finally { reader.releaseLock(); }
}

export function readCellStyle(source: string) {
  const style = new Map<string, string>();
  for (const field of source.split(';').filter(Boolean)) {
    const i = field.indexOf('=');
    if (i < 0 && !style.has('$base')) style.set('$base', field);
    style.set(i < 0 ? field : field.slice(0, i), i < 0 ? '1' : field.slice(i + 1));
  }
  return style;
}
export function drawioNumber(value: string | null | undefined, fallback = 0) {
  const num = value ? Number(value) : NaN;
  return Number.isFinite(num) ? num : fallback;
}
