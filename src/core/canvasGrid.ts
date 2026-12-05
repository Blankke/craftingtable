// 用法：snapToGrid(point, spacing) 在世界坐标吸附；背景与所有手势使用同一间距、同一原点。
import { connectionPoints } from './connectionGeometry';
import { buildAnchorIndex, type CanvasObject, type ProjectDocument } from './document';

type Point = { x: number; y: number };

export function snapToGrid(point: Point, spacing: number): Point {
  return { x: Math.round(point.x / spacing) * spacing || 0, y: Math.round(point.y / spacing) * spacing || 0 };
}

/** 多选只吸附整体左上角，所有对象、折点与自由端点共用一个增量，保留相对几何。 */
export function selectionGridOrigin(document: ProjectDocument, ids: string[], connections: string[]): Point {
  const selected = new Set(ids), points = document.objects.filter(object => selected.has(object.id)).map(({ x, y }) => ({ x, y }));
  if (!points.length) {
    const selectedLines = new Set(connections), anchors = buildAnchorIndex(document.objects, document.markers);
    for (const line of document.connections) if (selectedLines.has(line.id)) {
      const path = connectionPoints(anchors, line);
      for (let i = 0; i < path.length; i += 2) points.push({ x: path[i], y: path[i + 1] });
    }
  }
  return points.reduce((min, point) => ({ x: Math.min(min.x, point.x), y: Math.min(min.y, point.y) }), points[0] ?? { x: 0, y: 0 });
}

export function gridMoveDelta(origin: Point, delta: Point, spacing: number): Point {
  const snapped = snapToGrid({ x: origin.x + delta.x, y: origin.y + delta.y }, spacing);
  return { x: snapped.x - origin.x, y: snapped.y - origin.y };
}

/** 以实际旋转后的角点吸附，后续缩放仍由 resizeFromCorner 维持固定对角和比例锁。 */
export function gridResizeDelta(object: CanvasObject, corner: 'nw' | 'ne' | 'sw' | 'se', delta: Point, spacing: number): Point {
  const angle = (object.rotation ?? 0) * Math.PI / 180;
  const x = object.width / 2 * (corner.includes('w') ? -1 : 1), y = object.height / 2 * (corner.includes('n') ? -1 : 1);
  const origin = { x: object.x + object.width / 2 + x * Math.cos(angle) - y * Math.sin(angle), y: object.y + object.height / 2 + x * Math.sin(angle) + y * Math.cos(angle) };
  return gridMoveDelta(origin, delta, spacing);
}

export function gridBackgroundPosition(camera: Point & { scale: number }, grid: 'lines' | 'dots' | 'cross' | 'none', spacing: number): string {
  // 点阵/十字位于 CSS 平铺单元中心，偏移半格后落在与线网格相同的世界原点。
  const offset = grid === 'dots' || grid === 'cross' ? spacing * camera.scale / 2 : 0;
  return `${camera.x - offset}px ${camera.y - offset}px`;
}
