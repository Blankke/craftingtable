// 用法：仅在用户选择试听某条音频时挂载；卸载自动停止播放器并取消未完成的分析。
import { useEffect, useState } from 'react';
import { resampleColumns } from '../../core/waveform';
import type { ProjectDocument } from '../../core/document';
import { mediaSource } from './mediaSource';
import { loadPeaks } from './waveformCache';
import { useLanguage } from '../shared/language';

export function AudioAudition({ asset }: { asset: ProjectDocument['assets'][number] }) {
  const { t } = useLanguage();
  const [path, setPath] = useState('');
  const [failure, setFailure] = useState(false);
  useEffect(() => {
    let active = true;
    const api = window.workbench!;
    const taskId = crypto.randomUUID();
    // 与画布共用相同的峰值文件、解码缓存，只绘制预览所需的 96 列。
    void api.analyzeAsset({ assetId: asset.id, assetPath: asset.path, kind: 'audio', inUs: 0, outUs: Math.max(1, asset.durationUs || 1_000_000), pixelsPerSecond: 120, taskId })
      .then(async response => {
        if (!active || !response.ok || !response.result.waveform) return;
        const peaks = await loadPeaks(response.result.waveform.path);
        if (!active || !peaks) return;
        const columns = resampleColumns(peaks, 0, peaks.durationUs, 96);
        setPath(columns.map(({ min, max }, i) => `M${i + .5} ${12 - max / 32768 * 11}V${12 - min / 32768 * 11 + .5}`).join(' '));
      }).catch(() => { /* 波形失败时保留原音频播放入口。 */ });
    return () => { active = false; void api.cancelTask(taskId).catch(() => undefined); };
  }, [asset.id, asset.path, asset.durationUs]);
  return <div className="asset-audition">
    {path && <svg viewBox="0 0 96 24" preserveAspectRatio="none" aria-label={t('音频波形', 'Audio waveform')} role="img"><path d={path} fill="none" stroke="currentColor" /></svg>}
    <audio controls autoPlay preload="none" aria-label={asset.name} src={mediaSource(asset.path)} onError={() => setFailure(true)} />
    {failure && <small role="alert">{t('无法播放此音频', 'Could not play this audio')}</small>}
  </div>;
}
