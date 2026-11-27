// 使用示例：layoutGraph(draft, selectedIds, 'right')；以有向连线分层，整组平移并避开未参与排列的对象。
import { buildAnchorIndex, mediaWidth, type Anchor, type CanvasObject, type ProjectDocument } from './document';

type Box = { left: number; top: number; right: number; bottom: number };
type Unit = { id: string; objects: CanvasObject[]; bounds: Box; next: Set<string>; incoming: number; rank: number };
export function objectBounds(object: CanvasObject): Box {
  const width = object.kind === 'media' ? mediaWidth(object) : object.width, height = object.height;
  const angle = (object.rotation ?? 0) * Math.PI / 180, c = Math.abs(Math.cos(angle)), s = Math.abs(Math.sin(angle));
  const x = object.x + width / 2, y = object.y + height / 2, w = (width*c + height*s) / 2, h = (height*c + width*s) / 2;
  return { left:x-w, top:y-h, right:x+w, bottom:y+h };
}
function union(a: Box, b: Box): Box {
  return { left: Math.min(a.left, b.left), top: Math.min(a.top, b.top), right: Math.max(a.right, b.right), bottom: Math.max(a.bottom, b.bottom) };
}
export function layoutGraph(doc: ProjectDocument, ids: string[], direction: 'right' | 'down') {
  const selected = new Set(ids), units = new Map<string, Unit>(), parents = new Map(doc.groups.map(group => [group.id, group.parentId]));
  const owner = new Map<string, string>();
  for (const object of doc.objects) {
    let root = object.groupId;
    while (root && parents.get(root)) root = parents.get(root)!;
    const id = root ?? object.id, bounds = objectBounds(object);
    const unit = units.get(id);
    if (unit) { unit.objects.push(object); unit.bounds = union(unit.bounds, bounds); }
    else units.set(id, { id, objects: [object], bounds, next: new Set(), incoming: 0, rank: 0 });
    owner.set(object.id, id);
  }
  const fixed: Box[] = [], moving = new Map<string, Unit>();
  for (const unit of units.values()) {
    if (unit.objects.some(o => selected.has(o.id)) && !unit.objects.some(o => o.locked)) moving.set(unit.id, unit);
    else fixed.push(unit.bounds);
  }
  if (moving.size < 2) return;
  const anchors = buildAnchorIndex(doc.objects, doc.markers);
  const unitAt = (anchor: Anchor) => {
    const object = anchor.kind === 'object' ? anchors.owners.get(anchor.objectId)?.id : anchor.kind === 'time' ? anchors.marks.get(anchor.markerId)?.mediaId : undefined;
    return object ? moving.get(owner.get(object)!) : undefined;
  };
  for (const connection of doc.connections) {
    const from = unitAt(connection.from), to = unitAt(connection.to);
    if (from && to && from !== to && !from.next.has(to.id)) { from.next.add(to.id); to.incoming++; }
  }
  // 环没有零入度结点时以当前叠放顺序选一个入口；每条边只更新未布局的下游。
  const pending = new Set(moving.keys()), queue = [...moving.values()].filter(unit => !unit.incoming);
  let index = 0;
  while (pending.size) {
    if (index === queue.length) queue.push(moving.get(pending.values().next().value!)!);
    const unit = queue[index++];
    if (!pending.delete(unit.id)) continue;
    for (const id of unit.next) {
      if (!pending.has(id)) continue;
      const child = moving.get(id)!;
      child.rank = Math.max(child.rank, unit.rank + 1);
      if (--child.incoming === 0) queue.push(child);
    }
  }
  const levels = new Map<number, Unit[]>();
  for (const unit of moving.values()) {
    const level = levels.get(unit.rank) ?? [];
    level.push(unit); levels.set(unit.rank, level);
  }
  const origin = [...moving.values()].map(node => node.bounds).reduce(union);
  const horizontal = direction === 'right';
  let advance = horizontal ? origin.left : origin.top;
  for (const [,level] of [...levels].sort(([a],[b]) => a-b)) {
    let cross = horizontal ? origin.top : origin.left, maximum = 0;
    for (const unit of level) {
      const width = unit.bounds.right - unit.bounds.left, height = unit.bounds.bottom - unit.bounds.top;
      let x = horizontal ? advance : cross, y = horizontal ? cross : advance;
      for (;;) {
        const collision = fixed.find(rect => rect.left < x + width + 16 && rect.right + 16 > x && rect.top < y + height + 16 && rect.bottom + 16 > y);
        if (!collision) break;
        if (horizontal) y = collision.bottom + 16; else x = collision.right + 16;
      }
      const dx = x - unit.bounds.left, dy = y - unit.bounds.top;
      for (const object of unit.objects) {
        object.x += dx; object.y += dy;
        if (object.kind === 'stroke') object.points = object.points.map(point => ({ x: point.x + dx, y: point.y + dy }));
      }
      cross = horizontal ? y + height + 40 : x + width + 40;
      maximum = Math.max(maximum, horizontal ? width : height);
    }
    advance += maximum + 80;
  }
}
