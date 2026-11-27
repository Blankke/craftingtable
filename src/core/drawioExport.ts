// 用法：exportDrawio(project) 返回标准未压缩 mxfile，以及导出前需要向用户展示的格式损失。
import { isShapeObject, styleOf } from './appearance';
import { canvasTextPlainText } from './canvasText';
import { DEFAULT_CONNECTION_PORTS, type Anchor, type CanvasObject, type ProjectDocument } from './document';
import { drawioShapes } from './drawioFormat';

type Bounds = { x: number; y: number; width: number; height: number };
export function exportDrawio(project: ProjectDocument) {
  const xml = document.implementation.createDocument(null, 'mxfile');
  const warnings = new Set<string>();
  function element(name: string, parent: Element, attrs: Record<string, string | number> = {}) {
    const node = xml.createElement(name);
    for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, String(value));
    parent.append(node);
    return node;
  }
  const diagram = element('diagram', xml.documentElement, { id: project.id, name: project.name });
  const model = element('mxGraphModel', diagram), root = element('root', model);
  element('mxCell', root, { id: '0' }); element('mxCell', root, { id: '1', parent: '0' });
  const supported = project.objects.filter((o): o is Extract<CanvasObject, { kind: 'text' } | { fill: string }> => (o.kind === 'text' || isShapeObject(o)) && !!drawioShapes[o.kind]);
  const byId = new Map(supported.map(o => [o.id, o]));
  if (supported.length !== project.objects.length) warnings.add(`跳过 ${project.objects.length - supported.length} 个媒体、笔记、笔迹或未支持的图形`);
  // 工作台的对象坐标均为世界坐标；mxGraph 分组内的几何是相对父组左上角的。
  const groups = new Map(project.groups.map(g => [g.id, g])), bounds = new Map<string, Bounds>();
  for (const object of supported) {
    for (let id = object.groupId; id; id = groups.get(id)?.parentId ?? null) {
      const old = bounds.get(id);
      if (!old) { bounds.set(id, { x: object.x, y: object.y, width: object.width, height: object.height }); continue; }
      const x = Math.min(old.x, object.x), y = Math.min(old.y, object.y);
      bounds.set(id, { x, y, width: Math.max(old.x + old.width, object.x + object.width) - x, height: Math.max(old.y + old.height, object.y + object.height) - y });
    }
  }
  function geometry(cell: Element, box: Bounds, parentId: string | null) {
    const parent = parentId && bounds.get(parentId);
    element('mxGeometry', cell, { x: box.x - (parent ? parent.x : 0), y: box.y - (parent ? parent.y : 0), width: box.width, height: box.height, as: 'geometry' });
  }
  for (const group of project.groups) {
    const box = bounds.get(group.id);
    if (box) geometry(element('mxCell', root, { id: group.id, parent: group.parentId || '1', vertex: 1, style: 'group;' }), box, group.parentId);
  }
  for (const obj of supported) {
    const s = styleOf(obj);
    if (obj.writingMode === 'vertical-rl' || s.gradient || ('adjustments' in obj && obj.adjustments)) warnings.add('渐变、竖排或自定义形状参数转换为基础样式');
    if (obj.text?.content.some(node => node.type !== 'paragraph' || node.content?.some(child => child.type !== 'text' || child.marks?.length))) warnings.add('富文本按纯文本输出');
    const flags = +s.bold + 2 * +s.italic + 4 * +s.underline;
    const style = [drawioShapes[obj.kind], 'whiteSpace=wrap', 'html=0', `fillColor=${s.fillEnabled ? s.fill : 'none'}`, `strokeColor=${s.strokeEnabled ? s.stroke : 'none'}`, `strokeWidth=${s.strokeWidth}`, `opacity=${100 * s.opacity}`, `dashed=${s.dash === 'solid' ? 0 : 1}`, `fontStyle=${flags}`, `fontColor=${obj.color || '#000000'}`, `fontSize=${obj.fontSize || 12}`, `fontFamily=${s.fontFamily.replaceAll(';', '')}`, `align=${obj.align || 'center'}`, `rotation=${obj.rotation || 0}`].join(';') + ';';
    geometry(element('mxCell', root, { id: obj.id, parent: obj.groupId || '1', vertex: 1, value: canvasTextPlainText(obj.text), style }), obj, obj.groupId);
  }
  for (const line of project.connections) {
    const anchors = [line.from, line.to];
    if (anchors.some(a => a.kind === 'time' || (a.kind === 'object' && !byId.has(a.objectId)))) { warnings.add('跳过连接到未导出对象或时间标记的线'); continue; }
    const s = line.style ?? {}, heads = { arrow: 'classic', block: 'block', open: 'open', circle: 'oval', diamond: 'diamond', square: 'box', none: 'none' };
    const style = [`strokeColor=${s.color || '#000000'}`, `strokeWidth=${s.strokeWidth ?? 1}`, `startArrow=${heads[s.startHead || 'none']}`, `endArrow=${heads[s.endHead || 'arrow']}`, `dashed=${s.dash && s.dash !== 'solid' ? 1 : 0}`];
    if (line.routing === 'elbow') style.push('edgeStyle=orthogonalEdgeStyle');
    if (line.routing === 'curve') style.push('curved=1');
    const cell = element('mxCell', root, { id: line.id, parent: '1', edge: 1, value: s.label || '' });
    const geo = element('mxGeometry', cell, { relative: 1, as: 'geometry' });
    const writeAnchor = (anchor: Anchor, which: 'source' | 'target') => {
      if (anchor.kind === 'free') element('mxPoint', geo, { ...anchor.point, as: which + 'Point' });
      if (anchor.kind !== 'object') return;
      cell.setAttribute(which, anchor.objectId);
      const port = DEFAULT_CONNECTION_PORTS.find(p => p.id === anchor.port) || byId.get(anchor.objectId)?.connectionPoints?.find(p => p.id === anchor.pointId);
      if (port) { const prefix = which === 'source' ? 'exit' : 'entry'; style.push(`${prefix}X=${port.x}`, `${prefix}Y=${port.y}`); }
    };
    writeAnchor(line.from, 'source'); writeAnchor(line.to, 'target');
    if (line.waypoints?.length) { const points = element('Array', geo, { as: 'points' }); line.waypoints.forEach(p => element('mxPoint', points, p)); }
    cell.setAttribute('style', style.join(';') + ';');
  }
  if (!root.querySelector('[vertex="1"],[edge="1"]')) throw Error('当前画布没有可导出的 draw.io 对象');
  return { xml: new XMLSerializer().serializeToString(xml), warnings: [...warnings] };
}
