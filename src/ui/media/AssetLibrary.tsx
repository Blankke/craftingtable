import { ContextMenu } from '../shared/ContextMenu';
import { useEffect, useRef, useState } from 'react';
import type { ProjectDocument } from '../../core/document';
import { mediaSource } from './mediaSource';
import { useLanguage } from '../shared/language';
import { FolderOpen, Search, X, Copy, Trash2, Plus, Link2, FileText, Music2, Film, FileQuestion, LayoutGrid, List, Headphones } from 'lucide-react';
import { IconButton } from '../shared/EditorControls';

import { AudioAudition } from './AudioAudition';

function AssetPreview({ asset, grid }: { asset: ProjectDocument['assets'][number]; grid: boolean }) {
  const videoRef = useRef<HTMLSpanElement>(null);
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    const element = videoRef.current;
    if (!element) return;
    const observer = new IntersectionObserver(entries => { setVisible(entries[0].isIntersecting); }, { rootMargin: '80px' });
    observer.observe(element);
    return () => observer.disconnect();
  }, [asset.kind, asset.status]);
  const [thumbnail, setThumbnail] = useState<string | null>(null);
  useEffect(() => {
    setThumbnail(null);
    // 视频提取首帧作为缩略图；音频缩略图改为固定音符占位，不再生成 PNG 波形。
    if (asset.kind !== 'video' || asset.status === 'missing' || !visible) return;
    let cancelled = false;
    const taskId = crypto.randomUUID();
    void window.workbench!.analyzeAsset({ assetId: asset.id, assetPath: asset.path, kind: 'video', inUs: 0, outUs: Math.min(asset.durationUs || 1_000_000, 1_000_000), pixelsPerSecond: 120, taskId })
      .then(result => { if (!cancelled && result.ok) setThumbnail(result.result.frames?.[0]?.path ?? null); })
      .catch(() => undefined);
    return () => { cancelled = true; void window.workbench!.cancelTask(taskId).catch(() => undefined); };
  }, [asset.id, asset.path, asset.durationUs, asset.kind, asset.status, visible]);
  if (asset.status === 'missing') return <span className="asset-preview asset-preview-empty"><FileQuestion size={20} /></span>;
  const source = mediaSource(asset.path, 'asset', grid ? 256 : 128);
  if (asset.kind === 'image') return <img className="asset-preview" src={source} loading="lazy" alt="" />;
  if (asset.kind === 'video') return <span className="asset-preview asset-preview-empty" ref={videoRef}>{thumbnail ? <img className="asset-preview" src={mediaSource(thumbnail, 'cache')} alt="" /> : <Film size={20} />}</span>;
  if (asset.kind === 'audio') return <span className="asset-preview asset-preview-empty"><Music2 size={20} /></span>;
  if (asset.kind === 'text') return <span className="asset-preview asset-preview-text">{asset.content?.slice(0, 24) || '文'}</span>;
  return null;
}

export function AssetLibrary({ searchTarget, onSearchHandled, assets, notes, noteReferences, canvasReferences, lockedReferences, processingAssetIds, failedAssetIds, onAdd, onRelink, onRemove, onReveal, onPlace, onOpenNote, onAddNote, onPlaceNote, onDuplicateNote, onRemoveNote }: {
  searchTarget?: import('../../core/projectSearch').SearchHit | null; onSearchHandled?(): void;
  assets: ProjectDocument['assets'];
  notes: ProjectDocument['notes'];
  noteReferences: Set<string>;
  canvasReferences: Set<string>;
  lockedReferences: Set<string>;
  processingAssetIds: Set<string>;
  failedAssetIds: Set<string>;
  onPlace(event: React.PointerEvent, kind: 'text' | 'media' | 'image', assetId: string): void;
  onAdd(kind: 'text' | 'media' | 'image', id: string): void;
  onRelink(id: string): void;
  onReveal(path: string): Promise<unknown>;
  onRemove(id: string): void | Promise<void>;
  onOpenNote(id: string): void;
  onAddNote(id: string): void;
  onPlaceNote(event: React.PointerEvent, id: string): void;
  onDuplicateNote(id: string): void;
  onRemoveNote(id: string): void;
}) {
  const { t } = useLanguage();
  const [menu, setMenu] = useState<{ x: number; y: number; id: string } | null>(null);
  const menuFocus = useRef<HTMLButtonElement | null>(null);
  const menuAsset = assets.find(asset => asset.id === menu?.id);
  const [query, setQuery] = useState('');
  const [kind, setKind] = useState('all');
  useEffect(() => {
    if (!searchTarget) return;
    const asset = assets.find(item => item.id === searchTarget.id);
    if (!asset) return;
    setKind(asset.kind); setQuery(asset.name);
    requestAnimationFrame(() => {
      const row = document.getElementById('asset-row-' + asset.id);
      row?.scrollIntoView({ block: 'nearest' }); row?.querySelector('button')?.focus({ preventScroll: true });
    });
    onSearchHandled?.();
  }, [searchTarget, assets]);
  const [grid, setGrid] = useState(() => localStorage.getItem('workbench-asset-view') === 'grid');
  const [audition, setAudition] = useState<string | null>(null);
  const [issue, setIssue] = useState<{ id: string; text: string; relink: boolean } | null>(null);
  async function runAssetAction(asset: ProjectDocument['assets'][number], action: 'reveal' | 'remove') {
    setIssue(null);
    try {
      if (action === 'reveal') await onReveal(asset.path);
      else await onRemove(asset.id);
    } catch {
      setIssue({ id: asset.id, relink: action === 'reveal', text: action === 'reveal'
        ? t(`找不到或无法显示“${asset.name}”，请检查文件位置。`, `Cannot locate “${asset.name}”. Check its file location.`)
        : t(`无法移除“${asset.name}”，请检查文件是否仍在使用。`, `Cannot remove “${asset.name}”. Check whether it is in use.`) });
    }
  }
  const needle = query.trim().toLocaleLowerCase();
  const visibleNotes = notes.filter(note => (kind === 'all' || kind === 'notes') && note.name.toLocaleLowerCase().includes(needle));
  const visibleAssets = assets.filter(asset => (kind === 'all' || kind === asset.kind) && asset.name.toLocaleLowerCase().includes(needle));
  return <div className="asset-list">
    <div className="asset-filter"><label className="editor-search"><Search size={14} /><input aria-label={t('搜索素材', 'Search assets')} placeholder={t('搜索素材', 'Search assets')} value={query} onChange={event => setQuery(event.target.value)} />{query && <IconButton icon={X} label={t('清空素材搜索', 'Clear asset search')} onClick={() => setQuery('')} />}</label><select aria-label={t('素材类型', 'Asset type')} value={kind} onChange={event => setKind(event.target.value)}>{[['all', t('全部', 'All')], ['image', t('图片', 'Images')], ['video', t('视频', 'Video')], ['audio', t('音频', 'Audio')], ['text', t('文字', 'Text')], ['notes', t('笔记', 'Notes')]].map(([value, label]) => <option value={value} key={value}>{label}</option>)}</select>
      <IconButton icon={grid ? List : LayoutGrid} label={grid ? t('切换为素材列表', 'Show asset list') : t('切换为缩略图网格', 'Show thumbnail grid')} onClick={() => { setGrid(!grid); localStorage.setItem('workbench-asset-view', grid ? 'list' : 'grid'); }} /></div>
    {issue && <div className="asset-action-error" role="alert"><span>{issue.text}</span>{issue.relink && <button onClick={() => { onRelink(issue.id); setIssue(null); }}>{t('重新关联', 'Relink')}</button>}<IconButton icon={X} label={t('关闭提示', 'Dismiss message')} onClick={() => setIssue(null)} /></div>}
    {visibleNotes.length > 0 && <div className="note-library"><h4>{t('笔记', 'Notes')}</h4>{visibleNotes.map(note => <div className="asset-row" key={note.id}>
      <button className="asset" onPointerDown={event => onPlaceNote(event, note.id)} onClick={() => onOpenNote(note.id)}><span className="asset-preview asset-preview-text" aria-hidden="true"><FileText size={18} /></span><span className="asset-details"><b title={note.name}>{note.name}</b><small>{t('笔记', 'Note')}</small></span></button>
      <IconButton icon={Plus} label={`${t('放到画布', 'Place on canvas')} ${note.name}`} onPointerDown={event => onPlaceNote(event, note.id)} onClick={() => onAddNote(note.id)} />
      <IconButton icon={Copy} label={`${t('复制笔记', 'Duplicate note')} ${note.name}`} onClick={() => onDuplicateNote(note.id)} />
      <IconButton icon={Trash2} label={`${t('删除笔记', 'Delete note')} ${note.name}`} onClick={() => { if (confirm(t(`删除“${note.name}”？`, `Delete “${note.name}”?`))) onRemoveNote(note.id); }} />
    </div>)}</div>}
    <div className={grid ? 'asset-items asset-grid' : 'asset-items'}>{visibleAssets.map(asset => {
      const blocked = noteReferences.has(asset.id) ? t('笔记正在使用', 'Used in a note')
        : lockedReferences.has(asset.id) ? t('画布对象已锁定', 'Used by a locked object')
        : asset.kind !== 'image' && canvasReferences.has(asset.id) ? t('画布正在使用', 'Used on canvas') : '';
      return <div className="asset-row" id={'asset-row-' + asset.id} key={asset.id} onContextMenu={event => { event.preventDefault(); menuFocus.current = event.currentTarget.querySelector('button:not(:disabled)'); setMenu({ x: event.clientX, y: event.clientY, id: asset.id }); }}
      onKeyDown={event => { if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) { event.preventDefault(); menuFocus.current = event.currentTarget.querySelector('button:not(:disabled)'); const rect = event.currentTarget.getBoundingClientRect(); setMenu({ x: rect.left, y: rect.bottom, id: asset.id }); } }}>
    <button className="asset" onPointerDown={event => onPlace(event, asset.kind === 'image' ? 'image' : asset.kind === 'text' ? 'text' : 'media', asset.id)} disabled={asset.status === 'missing'} onDoubleClick={() => onAdd(asset.kind === 'image' ? 'image' : asset.kind === 'text' ? 'text' : 'media', asset.id)}>
      <AssetPreview asset={asset} grid={grid} />
      <span className="asset-details"><b title={asset.name}>{asset.name}</b><small>{({ video: t('视频', 'Video'), audio: t('音频', 'Audio'), image: t('图片', 'Image'), text: t('文字', 'Text') })[asset.kind]} · {asset.durationUs ? `${(asset.durationUs / 1_000_000).toFixed(1)}s · ` : ''}{asset.status === 'missing' ? t('文件缺失', 'Missing file') : asset.status === 'unsupported' ? t('不支持播放', 'Unsupported') : processingAssetIds.has(asset.id) ? t('处理中', 'Processing') : failedAssetIds.has(asset.id) ? t('处理失败', 'Failed') : t('就绪', 'Ready')}{blocked && ' · ' + blocked}</small></span>
    </button>
    {asset.kind === 'audio' && asset.status === 'ready' && <IconButton icon={Headphones} label={`${audition === asset.id ? t('关闭试听', 'Close preview') : t('试听', 'Preview audio')} ${asset.name}`} aria-pressed={audition === asset.id} onClick={() => setAudition(current => current === asset.id ? null : asset.id)} />}
    {asset.status === 'missing' && <IconButton icon={Link2} label={`${t('重新关联', 'Relink')} ${asset.name}`} onClick={() => onRelink(asset.id)} />}
    <IconButton icon={Trash2} label={`${t('移除', 'Remove')} ${asset.name}`} title={blocked || (asset.kind === 'image' ? t('从素材库和画布移除图片', 'Remove image from library and canvas') : t('从素材库移除，同时删除项目文件', 'Remove from library and delete the project file'))} disabled={!!blocked} onClick={() => { void runAssetAction(asset, 'remove'); }} />
    {audition === asset.id && <AudioAudition key={asset.path} asset={asset} />}
  </div>; })}</div>{!visibleAssets.length && !visibleNotes.length && <p className="editor-empty">{query || kind !== 'all' ? t('没有匹配的素材', 'No matching assets') : t('暂无素材', 'No assets')}</p>}{menu && menuAsset && <ContextMenu x={menu.x} y={menu.y} label={t('素材右键菜单', 'Asset context menu')} onClose={() => setMenu(null)} onRestoreFocus={() => menuFocus.current?.focus({ preventScroll: true })} items={[{ id: 'reveal-asset', label: t('在资源管理器中显示', 'Show in file manager'), icon: <FolderOpen/>, disabled: menuAsset.status === 'missing', run: () => { void runAssetAction(menuAsset, 'reveal'); } }]}/>}</div>;
}
