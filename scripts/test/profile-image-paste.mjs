// Windows PowerShell：node scripts/test/profile-image-paste.mjs after "C:\Windows\Web\Screen\img102.jpg" 3 .
// 第四个参数可指定冻结构建目录。使用真实系统剪贴板，完成后恢复；每轮使用新项目，避免命中预览缓存。
// 宿主拒绝 OpenClipboard 时可追加 --event，仅测量 DOM 粘贴事件到实际绘图，结果保留入口类型。
import { _electron } from '@playwright/test';
import { createRequire } from 'node:module';
import { copyFile, cp, mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';

const [label, input, count = '3', build = '.'] = process.argv.slice(2);
const eventOnly = process.argv.includes('--event');
if (!label || !/^[\w-]+$/.test(label) || !input || !/^[1-9]$/.test(count)) throw Error('用法：node scripts/test/profile-image-paste.mjs 名称 图片 轮数 已构建目录');
const directory = path.resolve('test-results/photo-interactions'), rows = [];
await mkdir(directory, {recursive: true});
for (let round = 1; round <= Number(count); round++) {
  console.log(`[${round}/${count}] ${eventOnly ? 'DOM 图片粘贴' : '真实系统剪贴板 Ctrl+V'}`);
  const root = await mkdtemp(path.join(os.tmpdir(), 'workbench-paste-profile-'));
  let app;
  try {
    const appFolder = path.join(root, 'app'), folder = path.join(root, 'projects', 'sample'), file = path.join(folder, 'project.json');
    await mkdir(appFolder); await mkdir(path.join(folder, 'assets'), {recursive: true});
    await copyFile(path.join(build, 'package.json'), path.join(appFolder, 'package.json'));
    await cp(path.join(build, 'dist-electron'), path.join(appFolder, 'dist-electron'), {recursive: true});
    await symlink(path.resolve(build, 'dist'), path.join(appFolder, 'dist'), 'junction');
    await symlink(path.resolve('vendor'), path.join(appFolder, 'vendor'), 'junction');
    await writeFile(file, JSON.stringify({schemaVersion:6,id:crypto.randomUUID(),name:'图片粘贴基准',revision:0,camera:{x:0,y:0,scale:1},assets:[],notes:[],objects:[],markers:[],groups:[],connections:[]}));
    const env = {...process.env, WORKBENCH_E2E_ROOT: root};
    delete env.ELECTRON_RUN_AS_NODE;
    app = await _electron.launch({executablePath:createRequire(import.meta.url)('electron'), args:['--force-device-scale-factor=1', appFolder], env});
    await app.evaluate(async ({BrowserWindow, clipboard, ClipboardItem}, eventOnly) => {
      const window = BrowserWindow.getAllWindows()[0]; window.setSize(1440, 960);
      if (eventOnly) return;
      const original = await clipboard.read();
      globalThis.priorPasteClipboard = await Promise.all(original.filter(item=>item.types.length).map(async item =>
        new ClipboardItem(Object.fromEntries(await Promise.all(item.types.map(async type => [type, await item.getType(type)]))))));
    },eventOnly);
    const page = await app.firstWindow();
    page.on('dialog', async dialog => { console.error('应用提示：', dialog.message()); await dialog.dismiss(); });
    page.on('pageerror', error => console.error('页面异常：', error.message));
    await page.getByRole('button', {name:'图片粘贴基准',exact:true}).click();
    const stage = page.locator('.konvajs-content'); await stage.waitFor();
    const box = await stage.boundingBox(); await page.mouse.click(box.x+80, box.y+90);
    await page.evaluate(() => {
      const screen = document.querySelector('.konvajs-content canvas');
      const data = globalThis.pasteProfile = {key:0,paste:0,image:null,paint:0};
      document.addEventListener('keydown', event => { if(event.ctrlKey && event.code === 'KeyV') data.key=performance.now(); }, true);
      document.addEventListener('paste', event => {data.paste=performance.now();data.image=event.clipboardData.files[0];data.types=Array.from(event.clipboardData.types);}, {once:true,capture:true});
      // 空白项目只会在对象层绘制这张位图；矩形占位、界面缩略图与命中图均不计为图片出现。
      const draw = CanvasRenderingContext2D.prototype.drawImage;
      CanvasRenderingContext2D.prototype.drawImage = function(source, ...args) {
        const result = draw.call(this, source, ...args);
        if (!data.paint && data.paste && this.canvas===screen && source instanceof ImageBitmap) data.paint=performance.now();
        return result;
      };
    });
    const fixture = await app.evaluate(async ({clipboard,ClipboardItem,nativeImage}, {source,eventOnly}) => {
      let image=nativeImage.createFromPath(source);
      if (image.isEmpty()) throw Error('基准图片无法解码');
      const {width,height}=image.getSize();
      // 超大照片取中心 16:9 并缩为 UHD，避免宿主剪贴板在分配超大 DIB 时丢弃内容。
      if (width>=3840 && height>=2160) {
        const w=Math.min(width, Math.floor(height*16/9)), h=Math.floor(w*9/16);
        image=image.crop({x:Math.floor((width-w)/2),y:Math.floor((height-h)/2),width:w,height:h}).resize({width:3840,height:2160});
      }
      const png=image.toPNG();
      if (eventOnly) return png.toString('base64');
      await clipboard.write([new ClipboardItem({'image/png':new Blob([new Uint8Array(png)],{type:'image/png'})})]);
      if (!await clipboard.has('image/png')) throw Error('系统剪贴板写入后没有 image/png');
      const item=(await clipboard.read()).find(entry=>entry.types.includes('image/png'));
      globalThis.profileOriginalPng=Buffer.from(await (await item.getType('image/png')).arrayBuffer());
    },{source:path.resolve(input),eventOnly});
    if (eventOnly) {
      await page.evaluate(async png => {
        const bytes=Uint8Array.from(atob(png), c=>c.charCodeAt(0));
        const data=new DataTransfer(); data.items.add(new File([bytes],'image.png',{type:'image/png'}));
        document.dispatchEvent(new ClipboardEvent('paste',{bubbles:true,cancelable:true,clipboardData:data}));
      },fixture);
    } else await page.keyboard.press('Control+V');
    await page.waitForFunction(()=>globalThis.pasteProfile.paste>0,null,{timeout:5000});
    const types=await page.evaluate(()=>({types:globalThis.pasteProfile.types,size:globalThis.pasteProfile.image?.size}));
    await page.waitForFunction(()=>globalThis.pasteProfile.paint>0, null, {timeout:90000}).catch(async error => {
      console.error(await page.evaluate(() => { const p=globalThis.pasteProfile; return {key:p.key,paste:p.paste,file:p.image?.size,draw:p.paint,selected:document.querySelector('.canvas')?.dataset.selected}; }));
      throw error;
    });
    const elapsed = await page.evaluate(() => {
      const {key,paste,paint}=globalThis.pasteProfile;
      if (!paste) throw Error('未捕获粘贴事件');
      return {keyToDrawMs:key ? +(paint-key).toFixed(1) : null,pasteToDrawMs:+(paint-paste).toFixed(1)};
    });
    let asset;
    for (let attempt=0; attempt<100 && !asset; attempt++) {
      asset = JSON.parse(await readFile(file,'utf8')).assets[0];
      if (!asset) await new Promise(resolve => setTimeout(resolve,100));
    }
    if (!asset) throw Error('粘贴后未保存素材');
    const nativeSource=types.size ? null : await app.evaluate(()=>globalThis.profileOriginalPng.toString('base64'));
    const comparison = await page.evaluate(async ({relative,nativeSource}) => {
      const source=globalThis.pasteProfile.image ?? await (await fetch('data:image/png;base64,'+nativeSource)).blob();
      const stored=await (await fetch('project-media://asset/'+relative.split('/').map(encodeURIComponent).join('/'))).blob();
      const hash=async bytes => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),n=>n.toString(16).padStart(2,'0')).join('');
      const pixels=async file => {
        const bitmap=await createImageBitmap(file), canvas=new OffscreenCanvas(bitmap.width,bitmap.height), context=canvas.getContext('2d');
        context.drawImage(bitmap,0,0); bitmap.close();
        return {width:canvas.width,height:canvas.height,hash:await hash(context.getImageData(0,0,canvas.width,canvas.height).data.buffer)};
      };
      const original=await pixels(source), output=await pixels(stored);
      return {inputWidth:original.width,inputHeight:original.height,clipboardBytes:source.size,rgbaEqual:original.hash===output.hash && original.width===output.width && original.height===output.height,
        bytesEqual:await hash(await source.arrayBuffer())===await hash(await stored.arrayBuffer())};
    }, {relative:asset.path,nativeSource});
    const row={entry:eventOnly?'dom-paste':'system-clipboard',...elapsed,...comparison,pasteTypes:types.types,extension:path.extname(asset.path),storedBytes:(await stat(path.join(folder,asset.path))).size};
    rows.push(row); console.log(row);
    await writeFile(path.join(directory,'paste-'+label+'.json'),JSON.stringify(rows,null,2));
  } finally {
    if (app) {
      try { await app.evaluate(async ({clipboard})=>{ if(globalThis.priorPasteClipboard) await clipboard.write(globalThis.priorPasteClipboard); }); }
      finally { await app.close(); }
    }
    await rm(root,{recursive:true,force:true});
  }
}
