// 用法：removeUnreferencedImageAssets(draft, removedIds, original.notes) 在画布编辑事务内移除失去最后一个引用的图片。
import MarkdownIt, { type MarkdownIt as MarkdownParser } from 'markdown-it';
import footnote from 'markdown-it-footnote';
import { objectAssetIds, type ProjectDocument } from './document';
import { noteAssetIds, type Note } from './note';
import { noteMarkdownSource, registerNoteReferences } from './noteSource';
import type { RichTextNode } from './richText';

const references = new WeakMap<Note['document'], { ids: string[]; targets: string[] }>();
let parser: MarkdownParser | undefined;

function mayEmbedImage(nodes: RichTextNode[]): boolean {
  return nodes.some(node => node.text?.includes('!') || (node.content && mayEmbedImage(node.content)));
}

// 保存原始名称或路径而不是解析后的 ID；素材重命名、重新关联后仍能按当前项目重新解析。
function noteImages(note: Note) {
  const existing = references.get(note.document);
  if (existing) return existing;
  const ids = noteAssetIds(note), targets = new Set<string>();
  // 普通笔记及只使用结构化图片的笔记不需要生成逐字位置映射。
  if (mayEmbedImage(note.document.content)) {
    const { text } = noteMarkdownSource(note.document);
    if (!parser) { parser = new MarkdownIt().use(footnote); registerNoteReferences(parser); }
    for (const block of parser.parse(text, {})) for (const token of block.children ?? []) {
      const target = token.type === 'image' ? token.attrGet('src') : token.type === 'note_embed' ? token.content.split('|')[0].trim() : null;
      if (typeof target !== 'string' || !target) continue;
      let decoded = target;
      try { decoded = decodeURIComponent(target); } catch { /* 不合法转义按字面匹配。 */ }
      targets.add(decoded.replace(/^\.\//, ''));
    }
  }
  const result = { ids, targets: [...targets] }; references.set(note.document, result);
  return result;
}

export function referencedNoteAssets(notes: Note[], assets: ProjectDocument['assets']) {
  const result = new Set<string>(), targets = new Set<string>();
  for (const note of notes) {
    const refs = noteImages(note);
    refs.ids.forEach(id => result.add(id)); refs.targets.forEach(target => targets.add(target));
  }
  for (const asset of assets) if (targets.has(asset.id) || targets.has(asset.path) || targets.has(asset.name)) result.add(asset.id);
  return result;
}

// 素材库提示和实际删除共用锁定语义：锁定容器保护全部成员，锁定成员只保护对应素材。
export function lockedObjectAssets(objects: ProjectDocument['objects']) {
  const result = new Set<string>();
  for (const object of objects) {
    if (object.locked) objectAssetIds(object).forEach(id => result.add(id));
    else if (object.kind === 'imageStack') for (const image of object.images) if (image.locked) result.add(image.assetId);
  }
  return result;
}

export function removeUnreferencedImageAssets(draft: ProjectDocument, candidateAssetIds: Iterable<string>, notes: Note[]) {
  const candidates = new Set(candidateAssetIds);
  if (!candidates.size) return;
  for (const object of draft.objects) for (const id of objectAssetIds(object)) candidates.delete(id);
  if (!candidates.size) return;
  for (const id of referencedNoteAssets(notes, draft.assets)) candidates.delete(id);
  draft.assets = draft.assets.filter(asset => asset.kind !== 'image' || !candidates.has(asset.id));
}
