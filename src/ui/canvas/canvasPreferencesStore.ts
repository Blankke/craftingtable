// 用法：useCanvasPreferencesStore() 读取网格吸附偏好；本机记忆独立于项目与当前选择。
import { create } from 'zustand';

const key = 'workbench-canvas-preferences';
function loadSnap(): boolean {
  try { return JSON.parse(localStorage.getItem(key) ?? '{}').snapToGrid === true; }
  catch { return false; }
}

export const useCanvasPreferencesStore = create<{ snapToGrid: boolean; setSnapToGrid(enabled: boolean): void }>(set => ({
  snapToGrid: loadSnap(),
  setSnapToGrid: snapToGrid => {
    set({ snapToGrid });
    try { localStorage.setItem(key, JSON.stringify({ snapToGrid })); } catch { /* 存储不可用不阻断当前拖动。 */ }
  }
}));
