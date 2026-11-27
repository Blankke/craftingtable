// 使用范例：renderNoteMarkdown(note.document, assets, notes) 返回可用于阅读和分屏的安全 HTML。
// 编辑正文始终保存在 Tiptap JSON 中；源字符与 ProseMirror 位置的映射用于在渲染结果上划线、批注。
// Obsidian 提示块、附件尺寸和代码语言规则参考用户的 Blankke/my_blog/.vitepress/plugins/obsidian-compat.ts。
import MarkdownIt from 'markdown-it';
import footnote from 'markdown-it-footnote';
import mark from 'markdown-it-mark';
import tasks from 'markdown-it-task-lists';
import texmath from 'markdown-it-texmath';
import katex from 'katex';
import hljs from 'highlight.js';
import type { Token } from 'markdown-it';
import type { Note } from './note';
import type { RichTextDocument, RichTextNode } from './richText';
import type { ProjectDocument } from './document';

import { assetDestination, findAsset, noteMarkdownSource, registerNoteReferences, type MarkdownSource } from './noteSource';
export { noteMarkdownSource } from './noteSource';
type RenderContext = MarkdownSource & { assets: ProjectDocument['assets']; notes: Pick<Note, 'id' | 'name'>[]; mediaUrl(path: string): string };
const escape = (value: unknown) => String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]!);
type NoteIdentity = Pick<Note, 'id' | 'name'>;
function matchingNotes(target: string, notes: NoteIdentity[]) {
  const exact = notes.find(note => note.id === target);
  return exact ? [exact] : notes.filter(note => note.name === target.replace(/\.md$/, ''));
}

export function exportNoteMarkdown(document: RichTextDocument, assets: ProjectDocument['assets']): string {
  return noteMarkdownSource(document, assets).text.trimEnd();
}

const languageAliases: Record<string, string> = { py: 'python', rs: 'rust', sh: 'bash', shell: 'bash', zsh: 'bash', cxx: 'cpp', 'c++': 'cpp', h: 'c', ts: 'typescript', js: 'javascript' };
const markdown = new MarkdownIt({ html: false, breaks: true, linkify: true, highlight(code, info) {
  const name = info.split(/\s/)[0].toLowerCase();
  const extension = name.split('.').at(-1) ?? name;
  const language = languageAliases[name] ?? languageAliases[extension] ?? extension;
  return hljs.getLanguage(language) ? hljs.highlight(code, { language, ignoreIllegals: true }).value : escape(code);
} }).use(footnote).use(mark).use(tasks, { enabled: false }).use(texmath, { engine: katex, delimiters: 'dollars', katexOptions: { throwOnError: false, trust: false, strict: 'ignore' } });

// 用标准图片规则解析引用式、嵌套括号等语法，并记录整段源文本供便携导出改写。
const imageRules = new MarkdownIt().inline.ruler;
imageRules.enableOnly(['image']);
const parseImage = imageRules.getRules('')[0];
markdown.inline.ruler.at('image', (state, silent) => {
  const start = state.pos;
  if (!parseImage(state, silent)) return false;
  if (!silent) state.tokens[state.tokens.length - 1].meta = { raw: state.src.slice(start, state.pos) };
  return true;
});
registerNoteReferences(markdown);
markdown.renderer.rules.note_embed = (tokens, index, _options, rawEnv) => {
  const env = rawEnv as RenderContext;
  const [target, width, align] = tokens[index].content.split('|');
  const asset = findAsset(target.trim(), env.assets);
  if (!asset || asset.kind !== 'image') return `<span class="note-missing-asset">附件未找到 · ${escape(target)}</span>`;
  const size = /^\d+$/.test(width ?? '') ? Math.max(80, Math.min(1600, Number(width))) : 320;
  return `<img class="note-preview-image" data-project-asset="${asset.id}" data-align="${['left', 'right'].includes(align) ? align : 'center'}" src="${escape(env.mediaUrl(asset.path))}" alt="${escape(asset.name)}" width="${size}" />`;
};
markdown.renderer.rules.note_link = (tokens, index, _options, rawEnv) => {
  const env = rawEnv as RenderContext;
  const [target, alias] = tokens[index].content.split('|');
  const candidates = matchingNotes(target, env.notes);
  if (candidates.length > 1) {
    const start = Number(tokens[index].meta?.sourceOffset) + 2;
    return `<button class="note-wikilink" data-ambiguous-note="${escape(target)}" data-ref-from="${env.positions[start]}" data-ref-to="${env.positions[start + target.length - 1] + 1}">${escape(alias ?? target)} ▾</button>`;
  }
  const note = candidates[0];
  return note ? `<button class="note-wikilink" data-open-note="${escape(note.id)}">${escape(alias ?? note.name)}</button>` : `<span class="note-missing-link">${escape(alias ?? target)}</span>`;
};
const defaultImage = markdown.renderer.rules.image!;
markdown.renderer.rules.image = (tokens, index, options, rawEnv, self) => {
  const env = rawEnv as RenderContext;
  const token = tokens[index];
  const asset = findAsset(String(token.attrGet('src') ?? ''), env.assets);
  if (asset) { token.attrSet('src', env.mediaUrl(asset.path)); token.attrSet('data-project-asset', asset.id); }
  token.attrJoin('class', 'note-preview-image');
  return defaultImage(tokens, index, options, env, self);
};

const calloutNames: Record<string, string> = { note: '笔记', info: '信息', tip: '提示', warning: '警告', danger: '危险', success: '完成', question: '问题', example: '示例', quote: '引用', abstract: '摘要', todo: '待办', bug: '缺陷', failure: '失败' };
const calloutAliases: Record<string, string> = { hint: 'tip', important: 'tip', caution: 'warning', attention: 'warning', error: 'danger', check: 'success', done: 'success', faq: 'question', help: 'question', cite: 'quote', summary: 'abstract', tldr: 'abstract', fail: 'failure', missing: 'failure' };
markdown.core.ruler.after('inline', 'note_callouts', state => {
  for (let index = 0; index < state.tokens.length; index++) {
    const opening = state.tokens[index];
    const inline = state.tokens[index + 2];
    if (opening.type !== 'blockquote_open' || inline?.type !== 'inline') continue;
    const match = /^\[!([\w-]+)\]([+-])?\s*([^\n]*)(?:\n|$)/.exec(inline.content);
    if (!match) continue;
    let level = 1, closeIndex = index + 1;
    for (; closeIndex < state.tokens.length; closeIndex++) {
      if (state.tokens[closeIndex].type === 'blockquote_open') level++;
      if (state.tokens[closeIndex].type === 'blockquote_close' && --level === 0) break;
    }
    const kind = calloutAliases[match[1].toLowerCase()] ?? match[1].toLowerCase();
    const title = match[3].trim() || calloutNames[kind] || kind;
    opening.type = 'note_callout_open';
    opening.meta = { fold: match[2], title, kind };
    state.tokens[closeIndex].type = 'note_callout_close';
    state.tokens[closeIndex].meta = opening.meta;
    inline.content = inline.content.slice(match[0].length);
    inline.meta = { sourceLineOffset: (match[0].match(/\n/g) ?? []).length };
    inline.children = [];
    state.md.inline.parse(inline.content, state.md, state.env, inline.children);
  }
});
markdown.renderer.rules.note_callout_open = (tokens, index) => {
  const { fold, title, kind } = tokens[index].meta!;
  return fold ? `<details class="note-callout" data-callout="${escape(kind)}" ${fold === '+' ? 'open' : ''}><summary>${escape(title)}</summary>` : `<aside class="note-callout" data-callout="${escape(kind)}"><strong>${escape(title)}</strong>`;
};
markdown.renderer.rules.note_callout_close = (tokens, index) => tokens[index].meta?.fold ? '</details>' : '</aside>';

// inline token 的可见文字可跨越 Markdown 分隔符；逐段匹配源位置，重复文本从当前游标继续查找。
markdown.core.ruler.after('text_join', 'note_positions', state => {
  const env = state.env as RenderContext;
  const lineStarts = [0];
  for (let index = 0; index < state.src.length; index++) if (state.src[index] === '\n') lineStarts.push(index + 1);
  let cursor = 0;
  for (const block of state.tokens) {
    if (block.type !== 'inline') continue;
    if (block.map) cursor = lineStarts[block.map[0] + Number(block.meta?.sourceLineOffset ?? 0)] ?? cursor;
    for (const token of block.children ?? []) {
      if (token.type === 'link_close') {
        const closing = /^\]\([^\n]*?\)/.exec(state.src.slice(cursor));
        if (closing) cursor += closing[0].length;
      }
      if (token.type === 'note_embed' || token.type === 'note_link' || token.type === 'image') {
        const raw = String(token.meta?.raw ?? '');
        const start = state.src.indexOf(raw, cursor);
        if (start >= 0) { token.meta = { ...token.meta, sourceOffset: start }; cursor = start + raw.length; }
      }
      if (token.type !== 'text' && token.type !== 'code_inline') continue;
      const positions: number[] = [];
      const start = state.src.indexOf(token.content, cursor);
      if (start >= 0) {
        for (let index = 0; index < token.content.length; index++) positions.push(env.positions[start + index] ?? -1);
        cursor = start + token.content.length;
      } else {
        // 转义和 HTML 实体会改变可见字符长度，显式把每个可见字符映射到原始源范围。
        for (const char of token.content) {
          let found = -1, consumed = 1;
          for (let index = cursor; index < state.src.length; index++) {
            const entity = /^&(?:#x?[\da-f]+|\w+);/i.exec(state.src.slice(index));
            if (entity && state.md.utils.unescapeAll(entity[0]) === char) { found = index; consumed = entity[0].length; break; }
            if (state.src.startsWith(char, index)) { found = index; consumed = char.length; break; }
          }
          // DOM Range 和 ProseMirror 都使用 UTF-16 偏移，emoji 必须占两项。
          for (let unit = 0; unit < char.length; unit++) positions.push(found < 0 ? -1 : env.positions[found + Math.min(unit, consumed - 1)] ?? -1);
          if (found >= 0) cursor = found + consumed;
        }
      }
      token.meta = { ...token.meta, positions };
    }
  }
});

function renderText(token: Token, env: RenderContext): string {
  const positions = (token.meta?.positions ?? []) as number[];
  const parts: string[] = [];
  let start = 0;
  while (start < token.content.length) {
    const marks = env.marks.get(positions[start]) ?? [];
    let end = start + 1;
    while (end < token.content.length && JSON.stringify(env.marks.get(positions[end]) ?? []) === JSON.stringify(marks)) end++;
    let html = `<span data-note-positions="${positions.slice(start, end).join(',')}">${escape(token.content.slice(start, end))}</span>`;
    for (const item of marks) {
      if (['bold', 'italic', 'underline', 'strike'].includes(item.type)) {
        const tag = ({ bold: 'strong', italic: 'em', underline: 'u', strike: 's' })[item.type]!;
        html = `<${tag}>${html}</${tag}>`;
      }
      if (item.type === 'code') html = `<code>${html}</code>`;
      if (item.type === 'highlight' || item.type === 'noteAnnotation') {
        const color = /^#[\da-f]{6}$/i.test(String(item.attrs?.color)) ? String(item.attrs?.color) : '#efc969';
        const id = item.type === 'noteAnnotation' ? ` data-note-annotation="${escape(item.attrs?.id)}"` : '';
        html = `<mark${id} style="--annotation-color:${color}">${html}</mark>`;
      }
      if (item.type === 'textStyle') {
        const size = /^\d+(?:\.\d+)?px$/.test(String(item.attrs?.fontSize)) ? `font-size:${item.attrs?.fontSize};` : '';
        const font = String(item.attrs?.fontFamily ?? '').replace(/[^\w\s-]/g, '');
        html = `<span style="${size}font-family:${escape(font)}">${html}</span>`;
      }
      if (item.type === 'link' && /^(https?:|mailto:)/i.test(String(item.attrs?.href))) html = `<a href="${escape(item.attrs?.href)}">${html}</a>`;
    }
    parts.push(html); start = end;
  }
  return parts.join('');
}
markdown.renderer.rules.text = (tokens, index, _options, rawEnv) => renderText(tokens[index], rawEnv as RenderContext);
markdown.renderer.rules.code_inline = (tokens, index, _options, rawEnv) => `<code>${renderText(tokens[index], rawEnv as RenderContext)}</code>`;

export function renderNoteMarkdown(document: RichTextDocument, assets: ProjectDocument['assets'], notes: Pick<Note, 'id' | 'name'>[] = [], mediaUrl = (path: string) => path): string {
  const source = noteMarkdownSource(document);
  return markdown.render(source.text, { ...source, assets, notes, mediaUrl } satisfies RenderContext);
}

function parsedReferences(source: MarkdownSource) {
  return markdown.parse(source.text, source).flatMap(block => block.children ?? []).filter(token => typeof token.meta?.sourceOffset === 'number');
}

/** 只打包真实引用的项目图片；手写 Markdown、Wiki 附件及结构化图片都使用包内路径。 */
export function portableNoteMarkdown(note: Note, assets: ProjectDocument['assets']) {
  const source = noteMarkdownSource(note.document, assets);
  const paths = new Set<string>();
  let body = source.text;
  for (const token of parsedReferences(source).reverse()) {
    if (token.type !== 'image' && token.type !== 'note_embed') continue;
    const target = token.type === 'image' ? String(token.attrGet('src') ?? '') : token.content.split('|')[0].trim();
    const asset = findAsset(target, assets);
    if (!asset) {
      if (/^(?:https?:|data:)/i.test(target) && token.type === 'image') continue;
      throw Error('笔记引用的项目图片不存在：' + target);
    }
    if (asset.kind !== 'image') throw Error('引用的素材不是图片：' + asset.name);
    paths.add(asset.path);
    const start = Number(token.meta!.sourceOffset);
    const label = (token.type === 'image' ? token.content : asset.name).replace(/[\\\[\]]/g, '\\$&');
    body = body.slice(0, start) + '![' + label + '](' + assetDestination(asset.path) + ')' + body.slice(start + String(token.meta!.raw).length);
  }
  return { markdown: '# ' + note.name + '\n\n' + body.trimEnd(), assetPaths: [...paths] };
}

type WikiReference = { target: string; from: number; to: number };
const linkCache = new WeakMap<RichTextDocument, WikiReference[]>();
function wikiReferences(document: RichTextDocument) {
  const cached = linkCache.get(document);
  if (cached) return cached;
  const source = noteMarkdownSource(document);
  const references: WikiReference[] = [];
  if (source.text.includes('[[')) for (const token of parsedReferences(source)) {
    if (token.type !== 'note_link') continue;
    const target = token.content.split('|')[0], start = Number(token.meta!.sourceOffset) + 2;
    const from = source.positions[start], end = source.positions[start + target.length - 1];
    if (from >= 0 && end >= from && !source.marks.get(from)?.some(mark => mark.type === 'code')) references.push({ target, from, to: end + 1 });
  }
  linkCache.set(document, references);
  return references;
}

export function noteBacklinks(notes: Note[], id: string) {
  return notes.filter(note => note.id !== id && wikiReferences(note.document).some(({ target }) => {
    const matches = matchingNotes(target, notes);
    return matches.length === 1 && matches[0].id === id;
  }));
}

// 改名发生前，绑定原来能唯一确定的标题。只替换链接目标，别名、正文标记和代码保留。
export function bindNoteTitles(notes: Note[], affectedNames: string[]): Map<string, RichTextDocument> {
  const documents = new Map<string, RichTextDocument>();
  const affected = new Set(affectedNames.filter(Boolean));
  for (const note of notes) {
    const edits = wikiReferences(note.document).flatMap(reference => {
      if (!affected.has(reference.target.replace(/\.md$/, ''))) return [];
      const matches = matchingNotes(reference.target, notes);
      return matches.length === 1 ? [{ ...reference, value: matches[0].id }] : [];
    });
    if (!edits.length) continue;
    documents.set(note.id, rewriteReferenceText(note.document, edits));
  }
  return documents;
}

export function rewriteReferenceText(document: RichTextDocument, edits: { from: number; to: number; value: string }[]): RichTextDocument {
  const descending = [...edits].sort((a, b) => b.from - a.from);
  let position = 0;
  const rewrite = (node: RichTextNode): RichTextNode[] => {
    if (node.type === 'text') {
      const text = node.text ?? '', start = position; position += text.length;
      let value = text;
      for (const edit of descending) {
        if (edit.from >= position || edit.to <= start) continue;
        const left = Math.max(0, edit.from - start), right = Math.min(text.length, edit.to - start);
        value = value.slice(0, left) + (edit.from >= start ? edit.value : '') + value.slice(right);
      }
      return value ? [{ ...node, text: value }] : [];
    }
    if (['hardBreak', 'horizontalRule', 'projectImage'].includes(node.type)) { position++; return [node]; }
    position++;
    const children = node.content?.flatMap(rewrite);
    position++;
    return [{ ...node, ...(children ? { content: children } : {}) }];
  };
  return { type: 'doc', content: document.content.flatMap(rewrite) };
}
