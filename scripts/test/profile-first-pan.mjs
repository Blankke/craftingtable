// Windows PowerShell：npm.cmd run build；node scripts/test/profile-first-pan.mjs after 3
// 可用第 3 个参数选择其他已构建应用目录做基线。每轮使用新的本地项目和用户目录，正常 GPU 配置。
import { _electron } from '@playwright/test';
import { createRequire } from 'node:module';
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
const [label = 'sample', repeat = '3', build = '.'] = process.argv.slice(2);
if (!/^[\w-]+$/.test(label) || !/^[1-9]$/.test(repeat)) throw Error('用法：node scripts/test/profile-first-pan.mjs 名称 轮数 [已构建目录]');
const out = path.resolve('test-results/first-pan-performance');
await mkdir(out, { recursive: true });
const rows = [];
for (let round = 1; round <= Number(repeat); round++) {
  console.log(`[${round}/${repeat}] 测量开屏和打开项目的第一次中键平移`);
  const root = await mkdtemp(path.join(os.tmpdir(), 'craft-first-pan-'));
  let app;
  try {
    const user = path.join(root, 'user'), projects = path.join(root, 'projects'), folder = path.join(projects, 'station');
    await mkdir(user); await mkdir(path.join(folder, 'assets'), { recursive: true });
    await writeFile(path.join(user, 'settings.json'), JSON.stringify({ projectsRoot: projects }));
    const uid = () => crypto.randomUUID(), asset = { id: uid(), name: '车站参考.jpg', path: 'assets/reference.jpg', kind: 'image', status: 'ready' };
    await copyFile('tests/fixtures/sample.jpg', path.join(folder, asset.path));
    const objects = Array.from({ length: 300 }, (_, i) => {
      const box = { id: uid(), x: (i % 15) * 220, y: Math.floor(i / 15) * 132, width: 192, height: 100, groupId: null };
      if (i % 11 === 0) return { ...box, kind: 'image', assetId: asset.id };
      if (i % 3 === 0) return { ...box, kind: 'rectangle', fill: '#f6f4ed', stroke: '#5b6670' };
      return { ...box, kind: 'text', fontSize: 16, color: '#172033', align: 'left', text: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: '镜头 ' + (i+1) + '：清晨列车进站，收录站台环境声与旅客访谈。' }] }] } };
    });
    const doc = { schemaVersion: 6, id: uid(), name: '车站拍摄计划', revision: 0, camera: { x: 0, y: 0, scale: 1 }, assets: [asset], notes: [], groups: [], markers: [], connections: [], objects };
    await writeFile(path.join(folder, 'project.json'), JSON.stringify(doc));
    const env = { ...process.env };
    for (const key of ['WORKBENCH_E2E_ROOT', 'WORKBENCH_DEV_ROOT', 'WORKBENCH_SMOKE', 'ELECTRON_RUN_AS_NODE']) delete env[key];
    app = await _electron.launch({ executablePath: createRequire(import.meta.url)('electron'), args: [`--user-data-dir=${user}`, '--force-device-scale-factor=1.5', path.resolve(build)], env });
    const realUser = await app.evaluate(({app}) => app.getPath('userData'));
    if (path.normalize(realUser).toLowerCase() !== user.toLowerCase()) throw Error('未从隔离目录启动');
    const page = await app.firstWindow();
    await page.locator('.splash').waitFor({ state: 'attached' });
    const gpu = await app.evaluate(({ app }) => app.getGPUFeatureStatus());
    const splash = await page.evaluate(async () => {
      const frames = [], slow = [];
      const animation = document.querySelector('.splash')?.getAnimations({subtree:true})[0];
      const origin = Number(animation?.startTime) || performance.now();
      let cardAt = null, fadeAt = null;
      let prev = performance.now();
      while (document.querySelector('.splash')) {
        const now = await new Promise(requestAnimationFrame);
        const elapsed = Math.round(now-origin);
        if (cardAt === null && document.querySelector('.glass-folder-wrap')) cardAt = elapsed;
        if (fadeAt === null && document.querySelector('.splash-fade')) fadeAt = elapsed;
        if (frames.length && now-prev>40) slow.push([elapsed, Math.round(now-prev)]);
        frames.push(now - prev); prev = now;
      }
      return {frames:frames.slice(1),slow,cardAt,fadeAt};
    });
    await page.getByRole('button', {name:doc.name, exact:true}).waitFor();
    const cold = await page.evaluate(async (name) => {
      let layouts = 0, layoutMs = 0;
      const original = Element.prototype.getBoundingClientRect;
      Element.prototype.getBoundingClientRect = function() {
        if (!this.classList.contains('canvas-rich-text')) return original.call(this);
        const start = performance.now(), result = original.call(this);
        layouts++; layoutMs += performance.now() - start;
        return result;
      };
      try {
        const start = performance.now();
        const mounted = new Promise(resolve => {
          const observer = new MutationObserver(() => {
            const scene = document.querySelector('.konvajs-content');
            if (scene) { observer.disconnect(); resolve(scene); }
          });
          observer.observe(document.getElementById('root'), {childList:true,subtree:true});
        });
        const button = [...document.querySelectorAll('button')].find(b => b.getAttribute('aria-label') === name);
        button.click();
        const scene = await mounted;
        const openMs = performance.now() - start, box = scene.getBoundingClientRect(), baseX = box.x+160, baseY = box.y+100;
        const send = (type, dx) => {
          const options = { bubbles:true, cancelable:true, button:type==='move'?0:1, buttons:type==='up'?0:4, clientX:baseX+dx, clientY:baseY };
          scene.dispatchEvent(new PointerEvent('pointer'+type, {...options, pointerType:'mouse',pointerId:1,isPrimary:true}));
          scene.dispatchEvent(new MouseEvent('mouse'+type, options));
        };
        const frames = [], longFrames = [];
        // rAF 间隔包含系统调度；另外记录浏览器归因的长动画帧，便于复查异常样本。
        const observer = new PerformanceObserver(list => {
          for (const entry of list.getEntries()) {
            longFrames.push({ at: Math.round(entry.startTime - start), duration: Math.round(entry.duration),
              blocking: Math.round(entry.blockingDuration), script: entry.scripts?.map(script => ({
                name: script.sourceFunctionName || script.invoker, ms: Math.round(script.duration)
              })).sort((a,b) => b.ms-a.ms).slice(0, 2) });
          }
        });
        observer.observe({type:'long-animation-frame'});
        let prev = performance.now();
        send('down',0);
        for (let i=1;i<=90;i++) {
          await new Promise(requestAnimationFrame);
          const now = performance.now(); frames.push(now-prev); prev=now;
          send('move',i*2);
        }
        send('up',180);
        observer.disconnect();
        return { openMs, layouts, layoutMs, frames, longFrames };
      } finally { Element.prototype.getBoundingClientRect = original; }
    }, doc.name);
    await page.waitForFunction(() => document.querySelector('.workspace-header-center')?.textContent.includes('已保存'));
    // 显式保存覆盖鼠标释放后、React 订阅刚收到修订的首帧。
    await page.keyboard.press('Control+s');
    for (let i=0; i<40; i++) {
      const snapshot = JSON.parse(await readFile(path.join(folder,'project.json'),'utf8'));
      if (Math.abs(snapshot.camera.x - 180) <= 1) break;
      await new Promise(resolve => setTimeout(resolve,100));
    }
    await app.close(); app = undefined;
    const saved = JSON.parse(await readFile(path.join(folder,'project.json'),'utf8'));
    if (Math.abs(saved.camera.x - 180) > 1) throw Error('平移没有提交到项目；当前相机 x=' + saved.camera.x);
    function stats(frames) {
      if (!frames.length) throw Error('没有采到动画帧');
      const sorted = [...frames].sort((a,b)=>a-b);
      return { count: frames.length, p95: +sorted[Math.ceil(.95*sorted.length)-1].toFixed(1), max: +sorted.at(-1).toFixed(1), over50: frames.filter(v=>v>50).length };
    }
    const slowPan = cold.frames.flatMap((frame, index) => frame > 40 ? [[index + 1, Math.round(frame)]] : []);
    rows.push({ gpu:gpu.gpu_compositing, splash:stats(splash.frames), slowSplash:splash.slow, firstCardAt:splash.cardAt, fadeAt:splash.fadeAt, firstPan:stats(cold.frames), first15:stats(cold.frames.slice(0,15)), slowPan, longPanFrames:cold.longFrames, openMs:+cold.openMs.toFixed(1), textLayouts:cold.layouts, layoutMs:+cold.layoutMs.toFixed(1), finalCameraX:saved.camera.x });
    console.log(rows.at(-1));
  } finally { await app?.close(); await rm(root, {recursive:true,force:true,maxRetries:5,retryDelay:200}); }
}
await writeFile(path.join(out,label+'.json'),JSON.stringify(rows,null,2));
