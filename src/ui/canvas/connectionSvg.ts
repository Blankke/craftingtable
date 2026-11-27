// 用法：connectionSvg(group) 将画布已绘制的连线、箭头和文字标签输出为 SVG 元素。
import type Konva from 'konva';
import { escapeTextHtml } from '../../core/canvasText';

export function connectionSvg(node: Konva.Node): string {
  const matrix = node.getTransform().getMatrix().join(' ');
  const attrs = node.getAttrs();
  const paint = `transform="matrix(${matrix})" opacity="${node.opacity()}" fill="${escapeTextHtml(attrs.fill ?? 'none')}" stroke="${escapeTextHtml(attrs.stroke ?? 'none')}" stroke-width="${attrs.strokeWidth ?? 1}" stroke-dasharray="${(attrs.dash ?? []).join(' ')}"`;
  switch (node.getClassName()) {
    case 'Group': return `<g ${paint}>${(node as Konva.Group).getChildren().map(connectionSvg).join('')}</g>`;
    case 'Line': {
      const line = node as Konva.Line, points = line.points();
      let d = 'M ' + points.slice(0, 2).join(' ');
      if (line.bezier()) d += ' C ' + points.slice(2).join(' ');
      else if (line.tension() && points.length >= 6) {
        const controls = line.getTensionPoints();
        d += ' Q ' + controls.slice(0, 4).join(' ');
        for (let i = 4; i < controls.length - 2; i += 6) d += ' C ' + controls.slice(i, i + 6).join(' ');
        d += ' Q ' + [...controls.slice(-2), ...points.slice(-2)].join(' ');
      } else d += ' L ' + points.slice(2).join(' ');
      return `<path d="${d}${line.closed() ? ' Z' : ''}" ${paint}/>`;
    }
    case 'Path': return `<path d="${escapeTextHtml(attrs.data)}" ${paint}/>`;
    case 'Circle': return `<circle r="${attrs.radius}" ${paint}/>`;
    case 'Rect': return `<rect width="${node.width()}" height="${node.height()}" ${paint}/>`;
    case 'RegularPolygon': {
      const points = Array.from({ length: attrs.sides }, (_, i) => {
        const angle = i * Math.PI * 2 / attrs.sides;
        return [attrs.radius * Math.sin(angle), -attrs.radius * Math.cos(angle)].join(',');
      });
      return `<polygon points="${points.join(' ')}" ${paint}/>`;
    }
    case 'Text': {
      const text = node as Konva.Text;
      const lines = text.textArr.map((line, i) => `<tspan x="${node.width() / 2}" y="${(i + .85) * text.fontSize() * text.lineHeight()}">${escapeTextHtml(line.text)}</tspan>`);
      return `<text text-anchor="middle" font-size="${text.fontSize()}" font-family="${escapeTextHtml(text.fontFamily())}" ${paint}>${lines.join('')}</text>`;
    }
    default: throw Error('无法导出连接线元素：' + node.getClassName());
  }
}
