// 用法：await importDrawioPage(page.element)，确认 warnings 后把返回的对象、分组和连线作为一次编辑提交。
import { styleOf } from './appearance';
import { canvasTextFromPlainText } from './canvasText';
import { DEFAULT_CONNECTION_PORTS, type Anchor, type CanvasObject, type ProjectDocument } from './document';
import { drawioNumber as number, readCellStyle, readDrawioModel, readShape } from './drawioFormat';

type Point = { x: number; y: number };
type Cell = { id: string; parent: string; xml: Element; geo: Element | null; style: Map<string, string>; label: string };
const arrowheads = { none: 'none', classic: 'arrow', block: 'block', open: 'open', oval: 'circle', diamond: 'diamond', box: 'square' } as const;
function point(element: Element | null, offset: Point): Point {
  return { x: offset.x + number(element?.getAttribute('x')), y: offset.y + number(element?.getAttribute('y')) };
}
function plainLabel(value: string, html: boolean) {
  if (!html) return value;
  // template 内容始终保持惰性；只取文字与分行，不挂到页面上，也不载入外部资源。
  const container = document.createElement('template');
  container.innerHTML = value;
  container.content.querySelectorAll('script,style').forEach(node => node.remove());
  container.content.querySelectorAll('br').forEach(node => node.replaceWith('\n'));
  container.content.querySelectorAll('div,p').forEach(node => node.append('\n'));
  return (container.content.textContent ?? '').replace(/\n$/, '');
}
const clamp = (n: number, min: number, max: number) => Math.min(max, Math.max(min, n));

export async function importDrawioPage(page: Element) {
  const root = (await readDrawioModel(page)).querySelector(':scope > root');
  if (!root) throw Error('图表页缺少 mxGraphModel/root');
  if (root.childElementCount > 20_000) throw Error('单页图表超过 20,000 个元素');
  const cells = new Map<string, Cell>(), warnings = new Set<string>();
  for (const wrapper of Array.from(root.children)) {
    const xml = wrapper.tagName === 'mxCell' ? wrapper : wrapper.querySelector(':scope > mxCell');
    if (!xml) { warnings.add('忽略无法识别的图表元素'); continue; }
    const id = wrapper.getAttribute('id') || xml.getAttribute('id');
    if (!id || cells.has(id)) throw Error('图表中有重复或缺失的对象编号');
    const style = readCellStyle(xml.getAttribute('style') ?? '');
    const value = wrapper.getAttribute('label') ?? xml.getAttribute('value') ?? '';
    if (style.get('html') === '1' && /<(?!br\b|div\b|p\b|\/)[^>]+>/i.test(value)) warnings.add('富文本标签转换为纯文本');
    cells.set(id, { id, parent: xml.getAttribute('parent') ?? '', xml, geo: xml.querySelector(':scope > mxGeometry'), style, label: plainLabel(value, style.get('html') === '1') });
  }
  const groups: ProjectDocument['groups'] = [], objects: CanvasObject[] = [], connections: ProjectDocument['connections'] = [];
  if ([...cells.values()].filter(cell => cell.parent && !cell.xml.hasAttribute('edge') && !cell.xml.hasAttribute('vertex')).length > 1) warnings.add('多个图层合并到同一画布');
  const groupIds = new Map<string, string>(), objectsByCell = new Map<string, CanvasObject>();
  const origins = new Map<string, Point>();
  function origin(id: string): Point {
    const known = origins.get(id);
    if (known) return known;
    const chain: Cell[] = [], seen = new Set<string>();
    let cursor = cells.get(id);
    while (cursor && !origins.has(cursor.id)) {
      if (seen.has(cursor.id)) throw Error('图表分组层级循环');
      seen.add(cursor.id); chain.push(cursor); cursor = cells.get(cursor.parent);
    }
    let position = (cursor && origins.get(cursor.id)) || { x: 0, y: 0 };
    for (const cell of chain.reverse()) { position = point(cell.geo, position); origins.set(cell.id, position); }
    return position;
  }
  for (const cell of cells.values()) if (cell.style.has('group') && cell.xml.getAttribute('vertex') === '1') groupIds.set(cell.id, crypto.randomUUID());
  for (const cell of cells.values()) {
    if (cell.xml.getAttribute('vertex') !== '1') continue;
    const groupId = groupIds.get(cell.parent) ?? null, at = origin(cell.id);
    if (groupIds.has(cell.id)) { groups.push({ id: groupIds.get(cell.id)!, parentId: groupId }); continue; }
    const parent = cells.get(cell.parent);
    if (cell.geo?.getAttribute('relative') === '1' || parent?.xml.getAttribute('vertex') === '1' && !groupId) { warnings.add('跳过相对标签或嵌入容器的对象'); continue; }
    const kind = readShape(cell.style);
    if (!kind || !cell.geo) { warnings.add('跳过未支持的图形、图片或容器'); continue; }
    const s = cell.style, text = canvasTextFromPlainText(cell.label), fill = s.get('fillColor') || '#ffffff', stroke = s.get('strokeColor') || '#000000';
    const align = s.get('align') === 'right' ? 'right' : s.get('align') === 'left' ? 'left' : 'center';
    const base = { id: crypto.randomUUID(), ...at, groupId, width: Math.max(1, number(cell.geo.getAttribute('width'), 100)), height: Math.max(1, number(cell.geo.getAttribute('height'), 60)), rotation: number(s.get('rotation')), fontSize: Math.max(1, number(s.get('fontSize'), 12)), align, color: s.get('fontColor') || '#000000', text } as const;
    const obj: CanvasObject = kind === 'text' ? { ...base, kind } : { ...base, kind, fill, stroke };
    const flags = number(s.get('fontStyle'));
    obj.style = { ...styleOf(obj), fillEnabled: fill !== 'none' && (kind !== 'text' || s.has('fillColor')), strokeEnabled: stroke !== 'none' && (kind !== 'text' || s.has('strokeColor')), fill: fill === 'none' ? '#ffffff' : fill, stroke: stroke === 'none' ? '#000000' : stroke, strokeWidth: clamp(number(s.get('strokeWidth'), 1), 0, 40), opacity: clamp(number(s.get('opacity'), 100), 0, 100) / 100, dash: s.get('dashed') === '1' ? 'dashed' : 'solid', bold: !!(flags & 1), italic: !!(flags & 2), underline: !!(flags & 4), fontFamily: s.get('fontFamily') || 'Arial' };
    if (['gradientColor', 'direction', 'image'].some(key => s.has(key)) || ['shadow', 'sketch', 'flipH', 'flipV'].some(key => s.get(key) === '1')) warnings.add('简化渐变、翻转、阴影或高级样式');
    objects.push(obj); objectsByCell.set(cell.id, obj);
  }
  for (const cell of cells.values()) {
    if (cell.xml.getAttribute('edge') !== '1') continue;
    const offset = origin(cell.parent);
    const endpoint = (end: 'source' | 'target'): Anchor | undefined => {
      const id = cell.xml.getAttribute(end);
      const target = id ? objectsByCell.get(id) : null;
      if (target) {
        const prefix = end === 'source' ? 'exit' : 'entry', xs = cell.style.get(prefix + 'X'), ys = cell.style.get(prefix + 'Y');
        if (xs == null || ys == null) return { kind: 'object', objectId: target.id };
        const x = clamp(number(xs), 0, 1), y = clamp(number(ys), 0, 1);
        const port = DEFAULT_CONNECTION_PORTS.find(p => p.x === x && p.y === y);
        if (port) return { kind: 'object', objectId: target.id, port: port.id };
        const points = target.connectionPoints ??= [];
        let p = points.find(p => p.x === x && p.y === y);
        if (!p && points.length < 32) { p = { id: crypto.randomUUID(), x, y }; points.push(p); }
        if (!p) warnings.add('超过上限的自定义附着点改为对象边缘');
        return { kind: 'object', objectId: target.id, pointId: p?.id };
      }
      const free = cell.geo?.querySelector(`mxPoint[as="${end}Point"]`);
      return free ? { kind: 'free', point: point(free, offset) } : undefined;
    };
    const from = endpoint('source'), to = endpoint('target');
    if (!from || !to) { warnings.add('跳过缺少有效端点的连线'); continue; }
    const waypoints = Array.from(cell.geo?.querySelectorAll(':scope > Array[as="points"] > mxPoint') ?? [], el => point(el, offset));
    if (waypoints.length > 32) warnings.add('每条连线最多保留 32 个途经点');
    const head = (key: string, fallback: 'arrow' | 'none') => {
      const value = cell.style.get(key);
      if (!value) return fallback;
      if (Object.hasOwn(arrowheads, value)) return arrowheads[value as keyof typeof arrowheads];
      warnings.add('未支持的箭头样式转换为基础箭头');
      return fallback;
    };
    if (cell.label.length > 200) warnings.add('连线标签最多保留 200 个字符');
    const orthogonal = /orthogonal|elbow|entityRelation/i.test(cell.style.get('edgeStyle') ?? '');
    const curved = cell.style.get('curved') === '1';
    if (waypoints.length && !orthogonal) warnings.add(curved ? '曲线使用工作台的贝塞尔控制点' : '带途经点的普通折线转换为正交折线');
    connections.push({ id: crypto.randomUUID(), from, to, routing: curved ? 'curve' : orthogonal || waypoints.length ? 'elbow' : 'straight', waypoints: waypoints.slice(0, 32), style: { color: cell.style.get('strokeColor') || '#000000', strokeWidth: clamp(number(cell.style.get('strokeWidth'), 1), 0, 40), label: cell.label.slice(0, 200), dash: cell.style.get('dashed') === '1' ? 'dashed' : 'solid', startHead: head('startArrow', 'none'), endHead: head('endArrow', 'arrow') } });
  }
  if (!objects.length && !connections.length) throw Error('该页没有可导入的图形或连线');
  return { objects, groups, connections, warnings: [...warnings] };
}
