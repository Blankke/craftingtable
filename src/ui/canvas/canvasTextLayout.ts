import { BoundedCache } from '../../core/boundedCache';
// 用法：canvasTextLayout(object) 返回横排或竖排的实际尺寸与偏移；fitCanvasText 作为编辑器的几何归一化入口。
// 文字以浏览器原生排版测量并绘入 Konva，编辑态复用相同 HTML/CSS，保留画布对象的叠放顺序。
import type { CSSProperties } from 'react';
import type { CanvasObject } from '../../core/document';
import { styleOf } from '../../core/appearance';
import { canvasTextHtml, escapeTextHtml, isCanvasTextEmpty } from '../../core/canvasText';
import css from '../styles/canvasText.css?inline';
import '../styles/canvasText.css';

export type TextObject = Extract<CanvasObject, { kind: 'text' | typeof import('../../core/document').shapeKinds[number] }>;
export const isTextObject = (object: CanvasObject): object is TextObject => object.kind === 'text' || 'fill' in object;
export function canvasTextStyle(object: TextObject): CSSProperties {
  const style = styleOf(object);
  return { fontFamily: style.fontFamily, fontSize: object.fontSize ?? 18, fontWeight: style.bold ? 'bold' : 'normal', fontStyle: style.italic ? 'italic' : 'normal', textDecoration: style.underline ? 'underline' : 'none', textAlign: object.align ?? 'center', color: object.color ?? '#172033', writingMode: object.writingMode ?? 'horizontal-tb', textOrientation: 'mixed' };
}
const extentCache = new BoundedCache<string, number>(300, 2 * 1024 * 1024);
// 同一不可变正文在移动、播放和选区更新中复用 HTML；WeakMap 随文档释放。
const textCache = new WeakMap<object, { html: string; heights: BoundedCache<string, number> }>();
const emptyTextKey = {};
function textEntry(object: TextObject) {
  const key = object.text ?? emptyTextKey;
  let entry = textCache.get(key);
  if (!entry) { entry = { html: canvasTextHtml(object.text), heights: new BoundedCache(8) }; textCache.set(key, entry); }
  return entry;
}
function textMetric(object: TextObject) {
  const style = canvasTextStyle(object), entry = textEntry(object), html = entry.html;
  const vertical = object.writingMode === 'vertical-rl';
  const metricStyle = `font-family:${style.fontFamily};font-size:${style.fontSize}px;font-weight:${style.fontWeight};font-style:${style.fontStyle};text-decoration:${style.textDecoration};text-align:${style.textAlign};writing-mode:${style.writingMode};text-orientation:mixed`;
  const styleText = metricStyle + ';color:' + style.color;
  // 横排限制宽度并增高；竖排限制高度、从右向左增加列，两者共用同一测量缓存。
  const constraint = vertical ? object.height : object.width;
  // 显示色随主题派生，保留在 SVG 样式中，但不改变换行和文字高度。
  const metricKey = JSON.stringify([constraint, metricStyle]);
  let extent = entry.heights.get(metricKey);
  const key = extent === undefined ? JSON.stringify([constraint, metricStyle, html]) : '';
  if (extent === undefined) {
    extent = extentCache.get(key);
    if (extent !== undefined) entry.heights.set(metricKey, extent);
  }
  return { entry, html, vertical, constraint, styleText, metricKey, key, extent };
}
type Metric = ReturnType<typeof textMetric>;
function measure(metrics: Metric[]) {
  const host = document.createElement('div');
  host.style.cssText = 'position:fixed;left:-100000px;top:0;visibility:hidden;pointer-events:none';
  // 批量挂载后统一读取；在首屏逐对象交替写 DOM/读尺寸，会迫使 Chromium 同步布局数百次。
  for (const metric of metrics) {
    const child = document.createElement('div');
    const size = metric.vertical ? `height:${metric.constraint}px;width:max-content` : `width:${metric.constraint}px`;
    child.className = 'canvas-rich-text'; child.style.cssText = metric.styleText + ';' + size;
    child.innerHTML = metric.html; host.append(child);
  }
  document.body.append(host);
  try {
    for (let i = 0; i < metrics.length; i++) {
      const metric = metrics[i], box = host.children[i].getBoundingClientRect();
      const extent = Math.ceil(metric.vertical ? box.width : box.height);
      metric.extent = extent;
      metric.entry.heights.set(metric.metricKey, extent);
      extentCache.set(metric.key, extent, metric.key.length * 2);
    }
  } finally { host.remove(); }
}
export function fitInitialCanvasText(objects: CanvasObject[]) {
  const pending: Metric[] = [];
  for (const object of objects) {
    if (!isTextObject(object) || (object.kind !== 'text' && isCanvasTextEmpty(object.text))) continue;
    const metric = textMetric(object);
    if (metric.extent === undefined) pending.push(metric);
    else metric.entry.heights.set(metric.metricKey, metric.extent);
    if (pending.length === 128) { measure(pending); pending.length = 0; }
  }
  if (pending.length) measure(pending);
  objects.forEach(fitCanvasText);
}
export function canvasTextLayout(object: TextObject) {
  const metric = textMetric(object);
  if (metric.extent === undefined) measure([metric]);
  const { html, styleText, vertical } = metric, extent = metric.extent!;
  const width = vertical ? extent : object.width, height = vertical ? object.height : extent;
  const alignment = styleOf(object).verticalAlign;
  const x = !vertical ? 0 : alignment === 'top' ? object.width - width : alignment === 'bottom' ? 0 : (object.width - width) / 2;
  const y = vertical ? 0 : alignment === 'top' ? 0 : alignment === 'bottom' ? object.height - height : (object.height - height) / 2;
  return { width, height, x, y, html, styleText };
}
export function fitCanvasText(object: CanvasObject): void {
  if (object.kind !== 'text') return;
  const layout = canvasTextLayout(object);
  if (object.writingMode === 'vertical-rl') object.width = Math.max(object.width, layout.width);
  else object.height = Math.max(object.height, layout.height);
}
export function canvasTextImageSource(object: TextObject, ratio: number): string {
  const { width, height, html, styleText } = canvasTextLayout(object);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${Math.ceil(width * ratio)}" height="${Math.ceil(height * ratio)}" viewBox="0 0 ${width} ${height}"><style>${css}</style><foreignObject width="${width}" height="${height}"><div xmlns="http://www.w3.org/1999/xhtml" class="canvas-rich-text" style="${escapeTextHtml(styleText)};width:${width}px;height:${height}px">${html}</div></foreignObject></svg>`;
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}
