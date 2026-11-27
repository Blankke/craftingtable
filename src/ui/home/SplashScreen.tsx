// 启动画面：使用原组件指定字体生成的本地路径，离线也能按同样节奏描绘 Hello World。
// 开屏是 Electron 渲染会话内的一次性状态：创建/打开项目立即结束，之后不再显示。
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useThemeStore } from '../theme/themeStore';
import { helloStrokes, helloViewBox, helloWidth, helloHeight } from './helloPath';
import { useSplashStore } from './splashStore';

export function SplashScreen() {
  const visible = useSplashStore(state => state.visible);
  const dismiss = useSplashStore(state => state.dismiss);
  const forceMotion = useThemeStore(state => state.forceMotion);
  const titleRef = useRef<SVGGElement>(null);
  const [fading, setFading] = useState(false);
  useLayoutEffect(() => {
    const title = titleRef.current;
    if (!visible || !title) return;
    setFading(false);
    // 设置开启后优先播放开屏；默认仍尊重系统的“减少动态效果”偏好。
    const reduced = !forceMotion && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (reduced) {
      title.style.strokeDasharray = 'none';
      const fade = setTimeout(() => setFading(true), 120);
      const remove = setTimeout(() => dismiss(), 570);
      return () => { clearTimeout(fade); clearTimeout(remove); };
    }
    title.style.removeProperty('stroke-dasharray');
    const duration = 2500;
    const delay = 500;
    // 所有轮廓共用一次全词缓动，只在各自的弧长区间描线；起点稍在间隙内，避免未写字母露出圆点。
    const animations = Array.from(title.querySelectorAll('path'), (path, index) => {
      const { start, end } = helloStrokes[index];
      const frames: Keyframe[] = [{ offset: 0, strokeDashoffset: '1.01' }];
      if (start > 0) frames.push({ offset: start, strokeDashoffset: '1.01' });
      frames.push({ offset: end, strokeDashoffset: '0' });
      if (end < 1) frames.push({ offset: 1, strokeDashoffset: '0' });
      return path.animate(frames, { duration, delay, easing: 'cubic-bezier(.4,0,.2,1)', fill: 'both' });
    });
    const fade = setTimeout(() => setFading(true), delay + duration);
    const remove = setTimeout(() => dismiss(), delay + duration + 450);
    return () => { animations.forEach(animation => animation.cancel()); clearTimeout(fade); clearTimeout(remove); };
  }, [visible, dismiss, forceMotion]);
  // 开屏不拦截首页的首次操作：捕获阶段结束动画，事件仍可落到用户实际点击的按钮。
  useEffect(() => {
    if (!visible) return;
    const skip = () => dismiss();
    const skipByKeyboard = (event: KeyboardEvent) => { if (event.key === 'Enter' || event.key === ' ' || event.key === 'Escape' || event.key === 'Tab') skip(); };
    addEventListener('pointerdown', skip, { capture: true, once: true });
    addEventListener('keydown', skipByKeyboard, { capture: true });
    return () => { removeEventListener('pointerdown', skip, true); removeEventListener('keydown', skipByKeyboard, true); };
  }, [visible, dismiss]);
  if (!visible) return null;
  return <div className={`splash${fading ? ' splash-fade' : ''}`} aria-hidden="true">
    <svg className="splash-svg" width={helloWidth} height={helloHeight} viewBox={helloViewBox} role="presentation">
      <g ref={titleRef} className="splash-title" fill="none" stroke="var(--wb-primary)" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" strokeDasharray="1 2" strokeDashoffset="1.01">
        {helloStrokes.map(stroke => <path key={stroke.start} d={stroke.d} pathLength="1" />)}
      </g>
    </svg>
  </div>;
}
