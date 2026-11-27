// 用法：离屏画布通过此上下文等待图片、字形和波形完成，交互画布继续异步绘制。
import { createContext } from 'react';
import { flushSync } from 'react-dom';

export class ExportReadiness {
  private jobs: Promise<void>[] = [];

  track<T>(load: Promise<T>, display: (value: T) => void) {
    const job = load.then(value => { flushSync(() => display(value)); });
    this.jobs.push(job);
    // 就绪检查统一报告首个错误；加载期间先登记处理器。
    void job.catch(() => undefined);
  }

  async wait() {
    for (let offset = 0; offset < this.jobs.length;) {
      const batch = this.jobs.slice(offset);
      offset += batch.length;
      await Promise.all(batch);
    }
  }
}

export const CanvasExportContext = createContext<ExportReadiness | null>(null);
