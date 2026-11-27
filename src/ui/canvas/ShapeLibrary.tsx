// 用法：工作台传入当前工具和选择、放置回调；图库负责搜索、分组与本机近用记录。
import { useState, type PointerEvent } from 'react';
import { History } from 'lucide-react';
import { shapeLabels } from '../../core/appearance';
import { shapeGroups } from '../../core/shapeGeometry';
import { ShapeIcon } from './ShapeIcon';
import { useLanguage } from '../shared/language';
import { IconButton } from '../shared/EditorControls';

type Kind = keyof typeof shapeLabels;
const groupNames: Record<keyof typeof shapeGroups, string> = { General: '通用', Basic: '基础', Arrows: '块箭头', Flowchart: '流程图' };
const storageKey = 'workbench-recent-shapes';
function readRecent(): Kind[] {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(storageKey) ?? '[]');
    return Array.isArray(saved) ? saved.filter((kind): kind is Kind => typeof kind === 'string' && Object.hasOwn(shapeLabels, kind)).slice(0, 8) : [];
  } catch { return []; }
}

export function ShapeLibrary({ tool, onSelect, onDrag, onAdd }: {
  tool: string; onSelect(kind: Kind): void; onDrag(event: PointerEvent, kind: Kind): void; onAdd(kind: Kind): void;
}) {
  const { t } = useLanguage();
  const [query, setQuery] = useState('');
  const [recent, setRecent] = useState(readRecent);
  const [recentOnly, setRecentOnly] = useState(false);
  const [collapsed, setCollapsed] = useState<string[]>([]);
  function remember(kind: Kind) {
    setRecent(current => {
      if (current[0] === kind) return current;
      const next = [kind, ...current.filter(item => item !== kind)].slice(0, 8);
      try { localStorage.setItem(storageKey, JSON.stringify(next)); } catch { /* 无法写入时仍保留本次会话记录。 */ }
      return next;
    });
  }
  const label = (kind: Kind) => t(shapeLabels[kind], kind.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/^./, char => char.toUpperCase()));
  const groups = recentOnly ? [{ name: t('最近使用', 'Recently used'), kinds: recent }] : Object.entries(shapeGroups).map(([name, kinds]) => ({ name: t(groupNames[name as keyof typeof shapeGroups], name), kinds }));
  const needle = query.trim().toLocaleLowerCase();
  const matches = groups.map(group => ({ ...group, kinds: group.kinds.filter(kind => [shapeLabels[kind], label(kind), kind].some(term => term.toLocaleLowerCase().includes(needle))) })).filter(group => group.kinds.length);
  return <><div className="shape-library-filter"><input className="shape-search" aria-label={t('搜索图形', 'Search shapes')} placeholder={t('搜索图形', 'Search shapes')} value={query} onChange={event => setQuery(event.target.value)} />
    <IconButton icon={History} label={t('最近使用的图形', 'Recently used shapes')} aria-pressed={recentOnly} onClick={() => setRecentOnly(value => !value)} /></div>
    {matches.map(({ name, kinds }) => <details className="shape-group" key={name} open={!!needle || !collapsed.includes(name)}>
      <summary onClick={event => { event.preventDefault(); setCollapsed(current => current.includes(name) ? current.filter(item => item !== name) : [...current, name]); }}>{name}</summary>
      <div className="tool-grid">{kinds.map(kind => <button key={kind} className="tool-tile" title={label(kind)} aria-label={label(kind)} aria-pressed={tool === kind}
        onPointerDown={event => { if (event.button === 0) remember(kind); onDrag(event, kind); }}
        onClick={() => { remember(kind); onSelect(kind); }} onDoubleClick={() => onAdd(kind)}>
        <ShapeIcon kind={kind} /><span>{label(kind)}</span>
      </button>)}</div></details>)}
    {!matches.length && <p className="editor-empty">{recentOnly && !recent.length ? t('暂无最近使用的图形', 'No recently used shapes') : t('没有匹配的图形', 'No matching shapes')}</p>}
  </>;
}
