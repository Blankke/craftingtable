// 用法：noteMarkdownSource(note.document) 返回笔记当前的 Markdown 文本与正文映射；编辑、预览和素材引用检查共享语法。
import type { MarkdownIt } from 'markdown-it';
import type { ProjectDocument } from './document';
import type { RichTextDocument, RichTextNode } from './richText';

type TextMark = NonNullable<RichTextNode['marks']>[number];
export type MarkdownSource = { text: string; positions: number[]; marks: Map<number, TextMark[]> };
export const assetDestination = (relative: string) => relative.split('/').map(part => encodeURIComponent(part).replace(/\(/g, '%28').replace(/\)/g, '%29')).join('/');

/** 正文、阅读映射和导出共用序列化规则；手写语法不转义，生成的符号没有正文位置。 */
export function noteMarkdownSource(document: RichTextDocument, exportAssets?: ProjectDocument['assets']): MarkdownSource {
  const marks = new Map<number, TextMark[]>();
  type Fragment = { text: string; positions: number[] };
  const literal = (text: string): Fragment => ({ text, positions: Array(text.length).fill(-1) });
  const join = (...parts: Fragment[]): Fragment => ({ text: parts.map(part => part.text).join(''), positions: parts.flatMap(part => part.positions) });
  const prefixLines = (part: Fragment, first: string, rest = first): Fragment => {
    const pieces: Fragment[] = [];
    let offset = 0;
    for (const line of part.text.match(/[^\n]*\n|[^\n]+$/g) ?? []) {
      pieces.push(literal(offset === 0 ? first : rest), { text: line, positions: part.positions.slice(offset, offset + line.length) });
      offset += line.length;
    }
    return join(...pieces);
  };
  const sizeOf = (node: RichTextNode): number => node.type === 'text' ? (node.text ?? '').length : ['projectImage', 'hardBreak', 'horizontalRule'].includes(node.type) ? 1 : 2 + (node.content ?? []).reduce((size, child) => size + sizeOf(child), 0);
  const visit = (node: RichTextNode, position: number): Fragment => {
    if (node.type === 'text') {
      const text = node.text ?? '';
      let result: Fragment = { text, positions: Array.from({ length: text.length }, (_, index) => position + index) };
      result.positions.forEach(at => { if (node.marks?.length) marks.set(at, node.marks); });
      if (exportAssets) for (const mark of node.marks ?? []) {
        const delimiter = ({ bold: '**', italic: '*', strike: '~~', highlight: '==', code: String.fromCharCode(96) } as Record<string, string>)[mark.type];
        if (delimiter) result = join(literal(delimiter), result, literal(delimiter));
        if (mark.type === 'underline') result = join(literal('<u>'), result, literal('</u>'));
        if (mark.type === 'link') result = join(literal('['), result, literal('](' + encodeURI(String(mark.attrs?.href ?? '')).replace(/\(/g, '%28').replace(/\)/g, '%29') + ')'));
      }
      return result;
    }
    if (node.type === 'hardBreak') return literal('\n');
    if (node.type === 'horizontalRule') return literal('\n---\n');
    if (node.type === 'projectImage') {
      const asset = exportAssets?.find(asset => asset.id === node.attrs?.assetId);
      // 导出引用项目相对路径；阅读时保留稳定素材 ID 和图片排版信息。
      return literal(exportAssets ? '\n![图片](' + assetDestination(asset?.path ?? '') + ')\n' : '\n![[' + node.attrs?.assetId + '|' + (node.attrs?.width ?? 320) + '|' + (node.attrs?.align ?? 'center') + ']]\n');
    }
    let offset = position + 1;
    const children = (node.content ?? []).map(child => { const part = visit(child, offset); offset += sizeOf(child); return part; });
    let result = join(...children);
    if (node.type === 'heading') return join(literal('#'.repeat(Number(node.attrs?.level) || 1) + ' '), result, literal('\n'));
    if (node.type === 'paragraph') return join(result, literal('\n'));
    if (node.type === 'codeBlock') {
      const fence = String.fromCharCode(96).repeat(Math.max(3, ...[...result.text.matchAll(/\x60+/g)].map(match => match[0].length + 1)));
      return join(literal('\n' + fence + (node.attrs?.language ?? '') + '\n'), result, literal('\n' + fence + '\n'));
    }
    if (node.type === 'blockquote') return prefixLines(result, '> ');
    if (['bulletList', 'orderedList', 'taskList'].includes(node.type)) {
      result = join(...children.map((part, index) => {
        const item = node.content![index];
        const prefix = node.type === 'orderedList' ? String((Number(node.attrs?.start) || 1) + index) + '. ' : node.type === 'taskList' ? '- [' + (item.attrs?.checked ? 'x' : ' ') + '] ' : '- ';
        return prefixLines(part, prefix, ' '.repeat(prefix.length));
      }));
      result = join(literal('\n'), result, literal('\n'));
    }
    if (node.type === 'tableCell' || node.type === 'tableHeader') {
      const trim = result.text.endsWith('\n') ? 1 : 0;
      return { text: result.text.slice(0, trim ? -1 : undefined).replace(/\n/g, ' '), positions: trim ? result.positions.slice(0, -1) : result.positions };
    }
    if (node.type === 'tableRow') {
      result = join(literal('| '), ...children.flatMap(child => [child, literal(' | ')]), literal('\n'));
      if (node.content?.some(cell => cell.type === 'tableHeader')) result = join(result, literal('|' + children.map(() => ' --- |').join('') + '\n'));
    }
    return result;
  };
  let position = 0;
  const fragments = document.content.map(node => { const result = visit(node, position); position += sizeOf(node); return result; });
  return { ...join(...fragments), marks };
}

// 附件按项目内 ID、相对路径或文件名解析，不读取任意本地路径。
export function findAsset(target: string, assets: ProjectDocument['assets']) {
  let decoded = target;
  try { decoded = decodeURIComponent(target); } catch { /* 不合法转义按字面匹配。 */ }
  return assets.find(asset => asset.id === decoded || asset.path === decoded.replace(/^\.\//, '') || asset.name === decoded);
}

export function registerNoteReferences(markdown: MarkdownIt) {
  markdown.inline.ruler.before('image', 'obsidian_reference', (state, silent) => {
    const match = /^(!?)\[\[([^\]\n]+)\]\]/.exec(state.src.slice(state.pos));
    if (!match) return false;
    if (!silent) {
      const token = state.push(match[1] ? 'note_embed' : 'note_link', '', 0);
      token.content = match[2]; token.meta = { raw: match[0] };
    }
    state.pos += match[0].length;
    return true;
  });
}
