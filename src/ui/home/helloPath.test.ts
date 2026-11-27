// 用法：npm.cmd exec -- vitest run src/ui/home/helloPath.test.ts。防止字体路径生成器输出浏览器无法解析的坐标。
import { describe, expect, it } from 'vitest';
import { helloStrokes, helloViewBox } from './helloPath';

describe('Hello 字形路径', () => {
  it('包含完整字形且全部坐标为有限值', () => {
    expect(helloStrokes.length).toBeGreaterThanOrEqual(5);
    expect(helloStrokes[0].start).toBe(0);
    expect(helloStrokes.at(-1)?.end).toBe(1);
    for (const [i, stroke] of helloStrokes.entries()) {
      // 每条路径只有一个起笔位置，前后进度首尾相接，避免全部字母同时写完。
      expect(stroke.d).toMatch(/^M[^M]+$/);
      expect(stroke.d).not.toMatch(/NaN|Infinity|undefined/);
      expect(stroke.start).toBe(i ? helloStrokes[i - 1].end : 0);
      expect(stroke.end).toBeGreaterThan(stroke.start);
    }
    expect(helloViewBox.split(' ').map(Number).every(Number.isFinite)).toBe(true);
  });
});
