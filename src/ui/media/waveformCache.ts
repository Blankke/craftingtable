// 用法：loadPeaks(path) 复用画布和素材库的二进制峰值；离开项目时 clearWaveformCache()。
import { BoundedCache } from '../../core/boundedCache';
import { decodeWaveform, type WaveformPeaks } from '../../core/waveform';
import { mediaSource } from './mediaSource';
// 峰值文件按路径缓存一次解码结果；裁剪、缩放与改色只在内存重采样，不重复请求或分析音频。
const waveformCache = new BoundedCache<string, Promise<WaveformPeaks | null>>(128, 16 * 1024 * 1024);
export function loadPeaks(path: string): Promise<WaveformPeaks | null> {
  let cached = waveformCache.get(path);
  if (!cached) {
    cached = fetch(mediaSource(path, 'cache'))
      .then(response => response.ok ? response.arrayBuffer() : null)
      .then(buffer => buffer ? decodeWaveform(buffer) : null)
      .catch(() => null);
    waveformCache.set(path, cached, 0);
    const pending = cached;
    void pending.then(peaks => {
      // 清空/淘汰后的请求不重新填充缓存；失败不永久缓存，之后可重试。
      if (waveformCache.get(path) !== pending) return;
      if (peaks) waveformCache.set(path, pending, peaks.columns.byteLength);
      else waveformCache.delete(path);
    });
  }
  return cached;
}
export function clearWaveformCache() { waveformCache.clear(); }
