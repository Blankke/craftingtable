// 用法：npx.cmd vitest run src/core/canvasGrid.test.ts；验证网格原点、多选几何、角点与撤销。
import { describe, expect, it } from 'vitest';
import { gridBackgroundPosition, gridMoveDelta, gridResizeDelta, selectionGridOrigin, snapToGrid } from './canvasGrid';
import { newDocument, type CanvasObject } from './document';
import { translatedSelection } from './connectionGeometry';
import { resizeFromCorner } from './appearance';
import { applyCanvasTransform } from './canvasTransform';
import { Editor } from './editor';

describe('画布网格坐标', () => {
  it('负坐标、小数与半格按照同一世界原点取整', () => {
    expect(snapToGrid({ x: -38.5, y: 61.5 }, 24)).toEqual({ x: -48, y: 72 });
    expect(snapToGrid({ x: -3, y: 12 }, 24)).toEqual({ x: 0, y: 24 });
    for (const scale of [.25, 1, 1.5, 2]) {
      const camera = { x: -71, y: 53, scale };
      expect(gridBackgroundPosition(camera, 'lines', 24)).toBe('-71px 53px');
      for (const grid of ['dots', 'cross'] as const) expect(gridBackgroundPosition(camera, grid, 24)).toBe(`${-71 - 12 * scale}px ${53 - 12 * scale}px`);
    }
  });
  it('混选以整体原点吸附，保持物件间距、连线折点及一次撤销', () => {
    const document = newDocument('网格');
    const first: CanvasObject = { id: crypto.randomUUID(), kind: 'rectangle', x: -37, y: 65, width: 144, height: 96, groupId: null, fill: '#fff', stroke: '#333' };
    document.objects.push(first, { ...first, id: crypto.randomUUID(), x: 208, y: 109 });
    document.connections.push({ id: crypto.randomUUID(), from: { kind: 'free', point: { x: -20, y: 300 } }, to: { kind: 'free', point: { x: 200, y: 340 } }, routing: 'elbow', waypoints: [{ x: 90, y: 310 }] });
    const editor = new Editor(document), source = editor.document;
    const ids = source.objects.map(o => o.id), lines = source.connections.map(c => c.id);
    const origin = selectionGridOrigin(source, ids, lines);
    expect(origin).toEqual({ x: -37, y: 65 });
    const delta = gridMoveDelta(origin, { x: 18, y: 13 }, 24);
    const moved = translatedSelection(source, ids, lines, delta);
    expect(moved.objects[0]).toMatchObject({ x: -24, y: 72 });
    expect(moved.objects[1].x - moved.objects[0].x).toBe(245);
    expect(moved.objects[1].y - moved.objects[0].y).toBe(44);
    expect(moved.connections[0].waypoints).toEqual([{ x: 103, y: 317 }]);
    applyCanvasTransform(editor, { source, document: moved }); editor.undo();
    expect(editor.document.objects).toEqual(source.objects);
    expect(editor.document.connections).toEqual(source.connections);
    expect(editor.canUndo).toBe(false);
    expect(selectionGridOrigin(source, [], lines)).toEqual({ x: -20, y: 300 });
  });
  it('四个角缩放保持对角锚定，旋转与比例锁遵循尺寸约束', () => {
    const source: CanvasObject = { id: crypto.randomUUID(), kind: 'rectangle', x: 96, y: 72, width: 144, height: 96, groupId: null, fill: '#fff', stroke: '#333' };
    for (const corner of ['nw', 'ne', 'sw', 'se'] as const) {
      const delta = gridResizeDelta(source, corner, { x: 19, y: 17 }, 24);
      const result = resizeFromCorner(source, corner, delta.x, delta.y);
      expect((result.x + (corner.includes('w') ? 0 : result.width)) % 24).toBe(0);
      expect((result.y + (corner.includes('n') ? 0 : result.height)) % 24).toBe(0);
      expect(result.x + (corner.includes('w') ? result.width : 0)).toBe(source.x + (corner.includes('w') ? source.width : 0));
      expect(result.y + (corner.includes('n') ? result.height : 0)).toBe(source.y + (corner.includes('n') ? source.height : 0));
    }
    const image: CanvasObject = { ...source, kind: 'image', assetId: crypto.randomUUID(), aspectLocked: true, rotation: 30 };
    const delta = gridResizeDelta(image, 'se', { x: 19, y: 17 }, 24);
    const result = resizeFromCorner(image, 'se', delta.x, delta.y);
    expect(result.width / result.height).toBeCloseTo(1.5);
  });
});
