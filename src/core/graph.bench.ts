// 使用示例：npm run profile:graph；固定文本链图，比较索引/遍历端点与单对象/全量事务的纯核心耗时。
import { it } from 'vitest';
import { buildAnchorIndex, newDocument } from './document';
import { canvasTextFromPlainText } from './canvasText';
import { Editor } from './editor';
import { connectionPoints } from './connectionGeometry';

for (const count of [1000, 3000]) it(count + ' 个节点及相邻连线', { timeout: 120_000 }, async ({ bench }) => {
  const doc = newDocument('性能样本');
  for (let i = 0; i < count; i++) {
    const id = crypto.randomUUID();
    doc.objects.push({ id, kind: 'text', x: i*100, y: 0, width: 90, height: 60, groupId: null, text: canvasTextFromPlainText('评审 ' + i), fontSize: 18, color: '#123456', align: 'left' });
    if (i) doc.connections.push({ id:crypto.randomUUID(), routing:'straight', from:{kind:'object',objectId:doc.objects[i-1].id}, to:{kind:'object',objectId:id} });
  }
  const editor = new Editor(doc), id = doc.objects[0].id;
  await bench.compare(bench('连线 · 遍历查找', () => {
    for (const connection of doc.connections) connectionPoints(doc, connection);
  }), bench('连线 · 建立索引并计算', () => {
    const index = buildAnchorIndex(doc.objects, doc.markers);
    for (const connection of doc.connections) connectionPoints(index, connection);
  }));
  await bench.compare(bench('对象 · 全量事务', () => {
    editor.execute(draft => { draft.objects[0].x++; }); editor.undo();
  }), bench('对象 · 增量事务', () => {
    editor.editObjects([id], target => { target.x++; }); editor.undo();
  }));
});
