// 用法：<ThemePicker onClose={...}/>。原生模态负责焦点边界，主题预览与工作区共享字体和配色变量。
import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { Check, Moon, Plus, Star, Sun, X } from 'lucide-react';
import { colorToHex, deriveTheme, themes, type Theme } from '../../core/theme';
import { themeCssVariables, useThemeStore, type ThemeMode } from './themeStore';
import { useLanguage } from '../shared/language';

function ThemePreview({ theme, mode }: { theme: Theme; mode: ThemeMode }) {
  return <div className="theme-preview" data-theme-style={theme.presentation.style} data-theme-grid={theme.presentation.grid} style={themeCssVariables(theme, mode) as CSSProperties} aria-hidden="true">
    <div className="theme-preview-bar"><span>CraftingTable</span><span className="preview-mode">Aa</span></div>
    <div className="theme-preview-workspace">
      <div className="theme-preview-paper"><strong className="preview-title">{theme.name}</strong><span className="preview-subtitle">灵感，落在纸上。</span><span className="preview-copy">A quiet space for your next idea.</span><div className="preview-rule" /></div>
      <div className="theme-preview-tools"><span className="preview-tool selected">T</span><span className="preview-tool">Aa</span><span className="preview-color" /></div>
    </div>
  </div>;
}

export function ThemePicker({ onClose }: { onClose(): void }) {
  const { t } = useLanguage();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const activeThemeId = useThemeStore(state => state.activeThemeId);
  const mode = useThemeStore(state => state.mode);
  const favorites = useThemeStore(state => state.favorites);
  const customThemes = useThemeStore(state => state.customThemes);
  const setTheme = useThemeStore(state => state.setTheme);
  const setMode = useThemeStore(state => state.setMode);
  const toggleFavorite = useThemeStore(state => state.toggleFavorite);
  const addCustomTheme = useThemeStore(state => state.addCustomTheme);
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState('');
  const [primary, setPrimary] = useState('#6366f1');
  const allThemes = [...themes, ...customThemes];
  const baseTheme = allThemes.find(theme => theme.id === activeThemeId) ?? themes[0];
  useEffect(() => {
    const dialog = dialogRef.current;
    const trigger = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    dialog?.showModal();
    return () => { dialog?.close(); trigger?.focus(); };
  }, []);
  const createCustom = () => {
    const custom = deriveTheme(baseTheme, `custom-${crypto.randomUUID()}`, name.trim() || t('自定义主题', 'Custom theme'), primary);
    // 自定义名称属于用户内容，不继承内置主题的中文别名。
    custom.presentation.label = '';
    addCustomTheme(custom); setTheme(custom.id); setCreating(false); setName(''); setPrimary('#6366f1');
  };
  return <dialog ref={dialogRef} className="theme-picker" aria-labelledby="theme-picker-title" onCancel={event => { event.preventDefault(); onClose(); }} onClick={event => { if (event.target === event.currentTarget) { const rect = event.currentTarget.getBoundingClientRect(); if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) onClose(); } }}>
    <header className="theme-picker-head">
      <div><h2 id="theme-picker-title">{t('选择你的工作空间', 'Make this space yours')}</h2><p>{t('12 套预设，字体、纸面与工具一起切换。', '12 presets for type, paper and tools.')}</p></div>
      <button className="theme-close" onClick={onClose} aria-label={t('关闭', 'Close')}><X size={19} /></button>
    </header>
    <div className="theme-picker-toolbar">
      <div className="theme-mode-switch" role="group" aria-label={t('主题明暗', 'Theme appearance')}>
        <button aria-pressed={mode === 'light'} onClick={() => setMode('light')}><Sun size={15} />{t('浅色', 'Light')}</button>
        <button aria-pressed={mode === 'dark'} onClick={() => setMode('dark')}><Moon size={15} />{t('深色', 'Dark')}</button>
      </div>
      <button className="theme-create" aria-expanded={creating} onClick={() => setCreating(value => !value)}><Plus size={16} />{t('新建自定义主题', 'New custom theme')}</button>
    </div>
    <div className="theme-picker-body">
      {creating && <form className="custom-theme-form" onSubmit={event => { event.preventDefault(); createCustom(); }}>
        <input autoFocus type="text" aria-label={t('主题名称', 'Theme name')} placeholder={t('主题名称', 'Theme name')} value={name} onChange={event => setName(event.target.value)} maxLength={40} />
        <label>{t('主色', 'Primary')}<input aria-label={t('主题主色', 'Theme primary')} type="color" value={primary} onChange={event => setPrimary(event.target.value)} /></label>
        <button type="submit">{t('创建', 'Create')}</button>
      </form>}
      <div className="theme-grid">
        {allThemes.map(theme => {
          const tokens = theme[mode].tokens;
          const active = theme.id === activeThemeId;
          const label = t(theme.presentation.label || theme.name, theme.name);
          return <article key={theme.id} className={`theme-card${active ? ' active' : ''}`}>
            <button className="theme-select" aria-label={label} aria-pressed={active} onClick={() => setTheme(theme.id)}>
              <ThemePreview theme={theme} mode={mode} />
              <span className="theme-card-meta"><b>{label}</b>{active && <Check size={16} aria-label={t('已选中', 'Selected')} />}</span>
            </button>
            <div className="theme-card-footer">
              <span className="theme-swatches" aria-hidden="true">{[tokens.primary, tokens.accent, tokens.secondary, tokens.foreground].map((color, index) => <i key={index} style={{ background: colorToHex(color) }} />)}</span>
              <span className="theme-font-label">{theme.presentation.headingFont.split(',')[0].replaceAll('"', '')}</span>
              <button className="theme-fav" aria-label={`${t('收藏', 'Favorite')} ${label}`} aria-pressed={favorites.includes(theme.id)} onClick={() => toggleFavorite(theme.id)}><Star size={15} fill={favorites.includes(theme.id) ? 'currentColor' : 'none'} /></button>
            </div>
          </article>;
        })}
      </div>
    </div>
    <footer className="theme-picker-footer"><span>{t('当前主题', 'Current theme')}：{t(baseTheme.presentation.label || baseTheme.name, baseTheme.name)}</span><button onClick={onClose}>{t('完成', 'Done')}</button></footer>
  </dialog>;
}
