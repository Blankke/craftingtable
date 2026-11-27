// 使用示例：npx vitest run src/core/graphLayout.test.ts；覆盖图布局、避障和人工拐点。
import { describe, expect, it } from 'vitest';
import { buildAnchorIndex, newDocument, readProjectDocument, type CanvasObject, type ProjectDocument } from './document';
import { connectionIntersectsRect, connectionPoints, translatedSelection } from './connectionGeometry';
import { layoutGraph } from './graphLayout';
import { Editor } from './editor';
import { copyCanvasSelection, pasteCanvasSelection } from './canvasClipboard';

const shape = (x: number, y: number): CanvasObject => ({ id: crypto.randomUUID(), kind: 'rectangle', x, y, width: 80, height: 60, groupId: null, fill: '#ffffff', stroke:'#000000' });
const edge = (a: CanvasObject, b: CanvasObject): ProjectDocument['connections'][number] => ({ id: crypto.randomUUID(), routing: 'elbow', from:{ kind:'object', objectId:a.id, port:'e' }, to:{ kind:'object', objectId:b.id, port:'w' } });

describe('图布局', () => {
  it('依照连线方向分层并保持整组相对位置，锁定单元与未选择对象保留位置', () => {
    const doc = newDocument('布局'), group = crypto.randomUUID();
    const a=shape(120,200), b=shape(500,200), c=shape(200,10), locked=shape(100,0); locked.locked=true;
    a.groupId=group; b.groupId=group; doc.groups.push({id:group,parentId:null});
    doc.objects.push(a,b,c,locked); doc.connections.push(edge(a,c),edge(c,b));
    const editor = new Editor(doc);
    editor.execute(draft => layoutGraph(draft, [a.id,c.id,locked.id], 'right'));
    const [aa,bb,cc,dd]=editor.document.objects;
    expect(cc.x).toBeGreaterThan(bb.x+bb.width); expect(bb.x-aa.x).toBe(b.x-a.x); expect(dd).toEqual(locked);
    editor.undo(); expect(editor.document.objects).toEqual(doc.objects);
  });
  it('正交线绕过中间图形，框选只命中可见绕行轨迹', () => {
    const doc=newDocument('避障'), a=shape(0,0), blocker=shape(150,0), b=shape(350,0);
    doc.objects.push(a,blocker,b);
    const connection=edge(a,b), anchors=buildAnchorIndex(doc.objects,doc.markers), path=connectionPoints(anchors,connection);
    expect(path).toEqual(connectionPoints(doc,connection));
    expect(path.length).toBeGreaterThan(4);
    expect(connectionIntersectsRect(anchors,connection,{left:151,right:229,top:1,bottom:59})).toBe(false);
    expect(path.some((value,index) => index%2===1 && (value<0 || value>60))).toBe(true);
  });
  it('固定拐点在复制和移动后保持相对位置并可撤销和重新载入', () => {
    const doc=newDocument('拐点'), a=shape(0,0), b=shape(350,0), connection=edge(a,b);
    connection.waypoints=[{x:130,y:100}]; doc.objects.push(a,b); doc.connections.push(connection);
    const editor=new Editor(doc), offset={x:20,y:10};
    const moved=translatedSelection(editor.document,[a.id,b.id],[connection.id],offset);
    expect(moved.connections[0].waypoints).toEqual([{x:150,y:110}]);
    const {connections}=pasteCanvasSelection(editor,copyCanvasSelection(editor,[a.id,b.id]),offset);
    expect(editor.document.connections.find(item=>item.id===connections[0])?.waypoints).toEqual([{x:150,y:110}]);
    editor.undo();
    expect(readProjectDocument(editor.document).document.connections[0]).toEqual(connection);
    expect(readProjectDocument({...doc,schemaVersion:5}).migrated).toBe(true);
  });
});
