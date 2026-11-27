// 用法：copyCanvasGraphic(stage, objects, connectionIds, 'svg', fileName) 将离屏场景保存为文件；省略文件名则复制。
import type Konva from 'konva';
import type { CanvasObject } from '../../core/document';
import { styleOf } from '../../core/appearance';
import { shapePath, shapeRadius } from '../../core/shapeGeometry';
import { escapeTextHtml } from '../../core/canvasText';
import { canvasTextImageSource, canvasTextLayout, isTextObject } from './canvasTextLayout';
import { connectionSvg } from './connectionSvg';

// 传入由文档快照完整绘制的离屏场景，所有几何均使用世界坐标。
export async function copyCanvasGraphic(stage: Konva.Stage, objects: CanvasObject[], connectionIds: string[], format: 'png' | 'svg', fileName?: string): Promise<void> {
  const layer = stage.getLayers()[0];
  const groups = new Map(layer.getChildren().map(node => [node.name(), node as Konva.Group]));
  const copies = objects.map(object => {
    const node = groups.get('object:' + object.id);
    if (!node) throw Error('画布对象未绘制完成');
    return { object, node };
  });
  const lines = connectionIds.map(id => {
    const node = groups.get('connection:' + id);
    if (!node) throw Error('连接线未绘制完成');
    return node;
  });
  const bounds = [...copies.map(({ node }) => node), ...lines].map(node => node.getClientRect({ relativeTo: layer }));
  if (!bounds.length) throw Error('没有可导出的对象或连线');
  const left = Math.floor(Math.min(...bounds.map(box => box.x)) - 2), top = Math.floor(Math.min(...bounds.map(box => box.y)) - 2);
  const width = Math.ceil(Math.max(...bounds.map(box => box.x + box.width)) - left + 2), height = Math.ceil(Math.max(...bounds.map(box => box.y + box.height)) - top + 2);
  if (width * height > 32_000_000 || width > 32767 || height > 32767) throw Error('导出区域过大，请分批选择');
  const pixelRatio = Math.min(2, 32767 / width, 32767 / height, Math.sqrt(32_000_000 / (width * height)));
  const png = format === 'png' || !fileName ? layer.toDataURL({ x: left, y: top, width, height, pixelRatio }) : '';
  let svg: string | undefined;
  if (format === 'svg') {
    const elements = copies.map(({ object, node }) => {
      const style = styleOf(object), w = object.width, h = object.height;
      const path = shapePath(object.kind, 'adjustments' in object ? object.adjustments : undefined);
      if (!isTextObject(object) && object.kind !== 'stroke') {
        const box = node.getClientRect({ relativeTo: layer });
        return `<image x="${box.x}" y="${box.y}" width="${box.width}" height="${box.height}" href="${node.toDataURL({ pixelRatio: 2 })}"/>`;
      }
      const id = `fill-${object.id}`, gradient = style.gradient && style.fillEnabled;
      const fill = gradient ? `url(#${id})` : style.fillEnabled ? style.fill : 'none';
      const stroke = style.strokeEnabled ? style.stroke : 'none', dash = style.dash === 'dashed' ? '8 5' : style.dash === 'dotted' ? '2 4' : '';
      const attrs = `fill="${escapeTextHtml(fill)}" stroke="${escapeTextHtml(stroke)}" stroke-width="${style.strokeWidth}" stroke-dasharray="${dash}" vector-effect="non-scaling-stroke"`;
      const shape = object.kind === 'stroke' ? `<polyline points="${object.points.map(point => `${point.x - object.x},${point.y - object.y}`).join(' ')}" fill="none" stroke="${escapeTextHtml(stroke)}" stroke-width="${style.strokeWidth}" stroke-linecap="round"/>` : object.kind === 'ellipse' ? `<ellipse cx="${w / 2}" cy="${h / 2}" rx="${w / 2}" ry="${h / 2}" ${attrs}/>` : path ? `<path d="${path}" transform="scale(${w / 100} ${h / 100})" ${attrs}/>` : `<rect width="${w}" height="${h}" rx="${shapeRadius(object)}" ${attrs}/>`;
      const text = isTextObject(object) ? (() => { const layout = canvasTextLayout(object); return `<image x="${layout.x}" y="${layout.y}" width="${layout.width}" height="${layout.height}" href="${escapeTextHtml(canvasTextImageSource(object, 1))}"/>`; })() : '';
      const defs = gradient ? `<defs><linearGradient id="${id}" x2="${style.gradientDirection === 'horizontal' ? '100%' : '0'}" y2="${style.gradientDirection === 'horizontal' ? '0' : '100%'}"><stop stop-color="${escapeTextHtml(style.fill)}"/><stop offset="1" stop-color="${escapeTextHtml(style.gradientColor)}"/></linearGradient></defs>` : '';
      return `${defs}<g transform="translate(${object.x} ${object.y}) rotate(${object.rotation ?? 0} ${w / 2} ${h / 2})" opacity="${style.opacity}">${shape}${text}</g>`;
    });
    svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="${left} ${top} ${width} ${height}">${elements.join('')}${lines.map(connectionSvg).join('')}</svg>`;
  }
  if (fileName) await window.workbench!.exportDiagram({ format, name: fileName, data: svg ?? png });
  else await window.workbench!.copyGraphic({ png, svg });
}
