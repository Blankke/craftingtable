// 用法：searchProject(doc, '采访') 返回可直接定位的笔记、对象、素材与时间标记。
import { canvasTextPlainText } from './canvasText';
import { noteText } from './note';
import type { ProjectDocument } from './document';
export type SearchHit = { kind: 'note' | 'object' | 'asset' | 'marker'; id: string; title: string; detail: string; query: string };

export function searchProject(doc: ProjectDocument, input: string): SearchHit[] {
  const query = input.trim(), key = query.toLocaleLowerCase();
  if (!key) return [];
  const hits: SearchHit[] = [];
  const add = (kind: SearchHit['kind'], id: string, title: string, body: string) => {
    const index = body.toLocaleLowerCase().indexOf(key);
    if (index < 0 && !title.toLocaleLowerCase().includes(key)) return;
    const start = Math.max(0, index - 20);
    hits.push({ kind, id, title, detail: (start ? '…' : '') + body.slice(start, start + 110), query: index >= 0 ? query : '' });
  };
  for (const note of doc.notes) add('note', note.id, note.name, noteText(note));
  for (const asset of doc.assets) add('asset', asset.id, asset.name, asset.content ?? '');
  const objects = new Map(doc.objects.map(object => [object.id, object]));
  const assets = new Map(doc.assets.map(asset => [asset.id, asset.name]));
  for (const object of doc.objects) {
    const body = 'text' in object && object.text ? canvasTextPlainText(object.text) : '';
    const title = object.name || body.split('\n')[0]?.slice(0, 72) || ('assetId' in object && object.assetId ? assets.get(object.assetId) : '') || object.kind;
    add('object', object.id, title, [body, object.description].filter(Boolean).join(' '));
  }
  for (const marker of doc.markers) {
    const media = objects.get(marker.mediaId);
    const track = media?.kind === 'media' ? assets.get(media.assetId) ?? '' : '';
    const sec = Math.floor(marker.timeUs / 1e6);
    const time = Math.floor(sec / 60) + ':' + String(sec % 60).padStart(2, '0');
    add('marker', marker.id, [time, marker.note || track].filter(Boolean).join(' · '), track);
  }
  return hits.sort((a, b) => Number(b.title.toLocaleLowerCase().startsWith(key)) - Number(a.title.toLocaleLowerCase().startsWith(key)));
}
