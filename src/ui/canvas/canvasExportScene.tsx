// 用法：withExportScene(nodes, capture) 在独立世界坐标层绘制文档快照，并在资源就绪后编码。
import type { ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { flushSync } from 'react-dom';
import { Stage, Layer } from 'react-konva';
import type Konva from 'konva';
import { CanvasExportContext, ExportReadiness } from './exportReadiness';

export async function withExportScene(nodes: ReactNode, capture: (stage: Konva.Stage) => Promise<void>) {
  const root = createRoot(document.createElement('div'));
  const ready = new ExportReadiness();
  const ref: { current: Konva.Stage | null } = { current: null };
  try {
    await document.fonts.ready;
    flushSync(() => root.render(<Stage ref={ref} width={1} height={1} listening={false}>
      <Layer listening={false}><CanvasExportContext.Provider value={ready}>{nodes}</CanvasExportContext.Provider></Layer>
    </Stage>));
    // React-Konva 有自己的 reconciler；等待子树的被动资源订阅安装。
    await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
    await ready.wait();
    if (!ref.current) throw Error('画布导出失败');
    await capture(ref.current);
  } finally { root.unmount(); }
}
