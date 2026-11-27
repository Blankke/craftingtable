// 用法：画布打开叠图时挂载；图片从项目素材协议读取，每张备注单独保存并合并连续输入为一次撤销。
import { useEffect, useRef, useState } from 'react';
import { ImageMinus, Trash2 } from 'lucide-react';
import type { CanvasObject, ProjectDocument } from '../../core/document';
import type { Editor } from '../../core/editor';
import { colorToHex } from '../../core/theme';
import { mediaSource } from '../media/mediaSource';
import { useTheme } from '../theme/themeStore';
import { useLanguage } from '../shared/language';
import { ContextMenu } from '../shared/ContextMenu';
import JournalSpreadCarousel from './vendor/JournalSpreadCarousel';
import '../styles/imageStack.css';

export function ImageStackViewer({ stack, assets, editor, onClose }: { stack: Extract<CanvasObject, { kind: 'imageStack' }>; assets: ProjectDocument['assets']; editor: Editor; onClose(): void }) {
  const { t } = useLanguage(), { tokens } = useTheme();
  const dialog = useRef<HTMLDialogElement>(null);
  const [activeId, setActiveId] = useState(stack.images[0].id);
  const index = Math.max(0, stack.images.findIndex(image => image.id === activeId));
  const current = stack.images[index];
  const [menu, setMenu] = useState<{ id: string; x: number; y: number } | null>(null);
  const focusImage = useRef('');
  const menuImage = menu && stack.images.find(image => image.id === menu.id);
  const restoreFocus = () => {
    const button = dialog.current?.querySelector<HTMLElement>(`button[data-image-id="${CSS.escape(focusImage.current)}"]`);
    (button ?? dialog.current?.querySelector<HTMLElement>('.jsc-root'))?.focus({ preventScroll: true });
  };
  const openMenu = (id: string, x: number, y: number) => {
    editor.commitPreview();
    focusImage.current = id; setMenu({ id, x, y });
  };
  const remove = (action: 'detach' | 'delete') => {
    if (!menuImage || stack.locked || menuImage.locked) return;
    const target = stack.images.indexOf(menuImage);
    const neighbor = stack.images[target + 1] ?? stack.images[target - 1];
    focusImage.current = neighbor.id;
    if (current.id === menuImage.id) setActiveId(neighbor.id);
    editor.removeStackImage(stack.id, menuImage.id, action);
  };
  useEffect(() => {
    const element = dialog.current!, previous = document.activeElement as HTMLElement | null;
    element.showModal(); element.querySelector<HTMLElement>('.jsc-root')?.focus();
    return () => { element.close(); previous?.focus(); };
  }, []);
  const close = () => {
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    editor.commitPreview(); onClose();
  };
  const spreads = stack.images.map((image, i) => {
    const asset = assets.find(item => item.id === image.assetId);
    return { id: image.id, label: asset?.name ?? `${t('图片', 'Image')} ${i + 1}`, caption: image.caption, image: asset ? mediaSource(asset.path) : undefined, alt: asset?.name, paper: colorToHex(tokens.card) };
  });
  return <dialog ref={dialog} className="image-stack-dialog" aria-label={t('叠图浏览', 'Image stack viewer')}
    onContextMenu={event => {
      const target = event.target as Element;
      if (target.closest('button:not([data-image-id])')) return;
      const id = target.closest<HTMLElement>('[data-image-id]')?.dataset.imageId;
      if (id) { event.preventDefault(); openMenu(id, event.clientX, event.clientY); }
    }}
    onCancel={event => { event.preventDefault(); close(); }} onKeyDown={event => {
      event.stopPropagation();
      if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) {
        const target = event.target as HTMLElement;
        const photo = target.closest<HTMLElement>('button[data-image-id]') ?? (target.matches('.jsc-root') ? dialog.current?.querySelector<HTMLElement>('.jsc-stage, .jsc-grid button[aria-current=true]') : null);
        if (photo?.dataset.imageId) {
          event.preventDefault();
          const rect = photo.getBoundingClientRect();
          openMenu(photo.dataset.imageId, rect.left + rect.width / 2, rect.top + rect.height / 2);
        }
        return;
      }
      // 总览/浏览中的项目历史可直接撤销；备注输入保留文本框自己的撤销语义。
      if (!(event.ctrlKey || event.metaKey) || event.altKey || (event.target instanceof Element && event.target.closest('input,textarea,[contenteditable=true]'))) return;
      const key = event.key.toLowerCase();
      if (key === 'z' || key === 'y') { event.preventDefault(); if (key === 'y' || event.shiftKey) editor.redo(); else editor.undo(); }
    }} onKeyUp={event => event.stopPropagation()}
    onCopy={event => event.stopPropagation()} onPaste={event => event.stopPropagation()} onClick={event => { if (event.target === event.currentTarget) close(); }}>
    <JournalSpreadCarousel spreads={spreads} title={t('叠图', 'Image stack')} height="100%" autoPlay={false}
      activeId={current.id} onReorder={stack.locked ? undefined : (id, targetId) => editor.reorderStackImage(stack.id, id, targetId)}
      onClose={close} onIndexChange={next => { editor.commitPreview(); setActiveId(stack.images[next].id); }} caption={current.caption ?? ''} captionReadOnly={stack.locked || current.locked}
      onCaptionChange={caption => editor.preview(draft => { const container = draft.objects.find(object => object.id === stack.id); if (container?.kind !== 'imageStack' || container.locked) return; const image = container.images.find(image => image.id === current.id); if (image && !image.locked) image.caption = caption; })}
      onCaptionCommit={() => editor.commitPreview()} />
    {menu && menuImage && dialog.current && <ContextMenu x={menu.x} y={menu.y} portalHost={dialog.current} label={t('图片操作', 'Image actions')}
      items={[
        { id: 'detach', label: t('踢出叠图', 'Remove from stack'), icon: <ImageMinus/>, disabled: stack.locked || menuImage.locked, run: () => remove('detach') },
        { id: 'delete', label: t('直接删除', 'Delete image'), icon: <Trash2/>, danger: true, disabled: stack.locked || menuImage.locked, run: () => remove('delete') },
      ]} onClose={() => setMenu(null)} onRestoreFocus={restoreFocus}/>}
  </dialog>;
}
