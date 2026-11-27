// 用法：从单个选中元素读取样式快照，再把快照作为一次可撤销操作应用到目标选区。
import { styleOf, isShapeObject } from './appearance';
import type { CanvasObject, ConnectionStyle } from './document';
import type { Editor } from './editor';

type Typography = Pick<Extract<CanvasObject, { kind: 'text' }>, 'fontSize' | 'color' | 'align' | 'writingMode'>;
export type StyleSample =
  | { kind: 'object'; appearance: ReturnType<typeof styleOf>; typography?: Typography; track?: { color?: string; autoColor?: boolean } }
  | { kind: 'connection'; appearance: Omit<ConnectionStyle, 'label'> };

export function readSelectionStyle(editor: Editor, ids: string[], lineIds: string[]): StyleSample | null {
  if (ids.length + lineIds.length !== 1) return null;
  if (ids.length) {
    const object = editor.document.objects.find(item => item.id === ids[0]);
    if (!object) return null;
    const sample: Extract<StyleSample, { kind: 'object' }> = { kind: 'object', appearance: { ...styleOf(object) } };
    if (object.kind === 'text' || isShapeObject(object)) {
      sample.typography = { fontSize: object.fontSize ?? 18, color: object.color ?? '#172033',
        align: object.align ?? 'center', writingMode: object.writingMode ?? 'horizontal-tb' };
    }
    if (object.kind === 'media') sample.track = { color: object.color, autoColor: object.autoColor };
    return sample;
  }
  const line = editor.document.connections.find(item => item.id === lineIds[0]);
  if (!line) return null;
  const { label: _label, ...appearance } = line.style ?? {};
  return { kind: 'connection', appearance: structuredClone(appearance) };
}

export function pasteSelectionStyle(editor: Editor, sample: StyleSample, ids: string[], lineIds: string[]) {
  if (sample.kind === 'connection') {
    editor.editConnections(lineIds, line => {
      // 标签属于目标线的内容，路径和端点保留原值。
      const label = line.style?.label;
      line.style = structuredClone(sample.appearance);
      if (label !== undefined) line.style.label = label;
    });
    return;
  }
  editor.editObjects(editor.expandObjectIds(ids), (object: CanvasObject) => {
    if (object.locked) return;
    // 画笔沿用属性面板的样式覆盖；原始笔触宽度是正数，显示样式可设为零。
    const style = object.style = { ...sample.appearance };
    if (isShapeObject(object)) { object.fill = style.fill; object.stroke = style.stroke; }
    if (sample.typography && (object.kind === 'text' || isShapeObject(object))) Object.assign(object, sample.typography);
    if (sample.track && object.kind === 'media') Object.assign(object, sample.track);
  });
}
