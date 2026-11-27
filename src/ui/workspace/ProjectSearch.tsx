// 用法：项目顶栏挂载 ProjectSearch；选择结果后由工作台恢复目标视图及焦点。
import { useEffect, useMemo, useRef, useState } from 'react';
import { Boxes, FileText, Folder, MapPin, Search, X } from 'lucide-react';
import type { ProjectDocument } from '../../core/document';
import { searchProject, type SearchHit } from '../../core/projectSearch';
import { useLanguage } from '../shared/language';
import './projectSearch.css';

export function ProjectSearch({ project, onPick }: { project: ProjectDocument; onPick(hit: SearchHit): void }) {
  const { t } = useLanguage();
  const ref = useRef<HTMLDialogElement>(null);
  const [open, setOpen] = useState(false), [query, setQuery] = useState('');
  const results = useMemo(() => open ? searchProject(project, query) : [], [open, project, query]);
  const [active, setActive] = useState(0);
  const current = Math.min(active, results.length - 1);
  useEffect(() => {
    const shortcut = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.shiftKey && event.key.toLowerCase() === 'f' && !document.querySelector('dialog[open]')) {
        event.preventDefault(); setOpen(true);
      }
    };
    window.addEventListener('keydown', shortcut);
    return () => window.removeEventListener('keydown', shortcut);
  }, []);
  useEffect(() => {
    if (open) ref.current?.showModal();
    else { ref.current?.close(); setQuery(''); setActive(0); }
  }, [open]);
  useEffect(() => { if (open && current >= 0) document.getElementById('project-hit-' + current)?.scrollIntoView({ block: 'nearest' }); }, [open, current]);
  const choose = (hit: SearchHit) => { ref.current?.close(); setOpen(false); onPick(hit); };
  const labels = { note: t('笔记', 'Note'), object: t('画布', 'Canvas'), asset: t('素材', 'Asset'), marker: t('时间标记', 'Marker') };
  const icons = { note: FileText, object: Boxes, asset: Folder, marker: MapPin };
  const label = t('搜索项目', 'Search project');
  return <><button className="nav-icon-button" type="button" aria-label={label} title={label + ' (Ctrl+Shift+F)'} onClick={() => setOpen(true)}><Search size={16}/></button>
    <dialog className="project-search-dialog" ref={ref} onCancel={() => setOpen(false)} aria-label={label} onKeyDown={event => {
      event.stopPropagation();
      if (event.target instanceof HTMLInputElement && results.length) {
        if (event.key === 'ArrowDown' || event.key === 'ArrowUp') { event.preventDefault(); setActive(Math.max(0, Math.min(Math.min(79, results.length - 1), current + (event.key === 'ArrowDown' ? 1 : -1)))); }
        if (event.key === 'Enter' && !event.nativeEvent.isComposing) { event.preventDefault(); choose(results[current]); }
      }
    }}>
      <div className="project-search-input"><Search size={18}/><input autoFocus role="combobox" aria-expanded={open} aria-controls="project-hit-list" aria-activedescendant={current >= 0 ? 'project-hit-' + current : undefined} aria-label={label} placeholder={t('搜索笔记、画布、素材或时间标记', 'Search notes, canvas, assets or markers')} value={query} onChange={event => { setQuery(event.target.value); setActive(0); }}/><button type="button" aria-label={t('关闭', 'Close')} onClick={() => setOpen(false)}><X size={16}/></button></div>
      <div id="project-hit-list" role="listbox" aria-label={t('搜索结果', 'Results')}>{results.slice(0, 80).map((hit, index) => {
        const Icon = icons[hit.kind];
        return <button type="button" id={'project-hit-' + index} role="option" aria-selected={current === index} key={hit.kind + hit.id} onClick={() => choose(hit)}>
          <Icon size={16}/><span><strong>{hit.title}</strong>{hit.detail && <small>{hit.detail}</small>}</span><small>{labels[hit.kind]}</small></button>;
      })}</div>
      {query.trim() && !results.length && <p role="status">{t('没有匹配结果', 'No matches')}</p>}
      {results.length > 80 && <p role="status">{t('已显示前 80 项，请缩小搜索范围', 'Showing the first 80 matches. Refine your search.')}</p>}
    </dialog></>;
}
