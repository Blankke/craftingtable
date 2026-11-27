// 使用范例：npm.cmd run build 后执行 npx.cmd playwright test tests/e2e/project-search-export.spec.ts。
// 使用隔离的真实 WAV、项目与系统保存窗口替身，验证搜索定位、整图/单线导出、布局与拐点。
import { _electron, expect, test, type ElectronApplication, type Page, type TestInfo } from '@playwright/test';
import { createRequire } from 'node:module';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { newDocument, type CanvasObject, type ProjectDocument } from '../../src/core/document';
import { canvasTextFromPlainText } from '../../src/core/canvasText';
import { newNote } from '../../src/core/note';
import { styleOf } from '../../src/core/appearance';

function silentWave() {
  const sound = Buffer.alloc(44 + 8000*2*4);
  sound.write('RIFF'); sound.writeUInt32LE(sound.length-8,4); sound.write('WAVEfmt ',8);
  sound.writeUInt32LE(16,16); sound.writeUInt16LE(1,20); sound.writeUInt16LE(1,22); sound.writeUInt32LE(8000,24);
  sound.writeUInt32LE(16000,28); sound.writeUInt16LE(2,32); sound.writeUInt16LE(16,34);
  sound.write('data',36); sound.writeUInt32LE(sound.length-44,40);
  return sound;
}
function sample() {
  const doc = newDocument('港口纪录片');
  const shape = (name:string,x:number,y:number):CanvasObject => ({id:crypto.randomUUID(),kind:'rectangle',name,x,y,width:120,height:64,groupId:null,fill:'#17cc88',stroke:'#172033'});
  const first = shape('出发',80,70), second = shape('抵达',500,130), far = shape('灯塔分镜',2870,200);
  first.style = { ...styleOf(first), strokeEnabled: false, strokeWidth: 5 };
  second.style = { ...styleOf(second), strokeWidth: 0 };
  const pen: CanvasObject = { id: crypto.randomUUID(), kind: 'stroke', groupId: null, x: 260, y: 200, width: 100, height: 40,
    points: [{ x: 260, y: 200 }, { x: 360, y: 240 }], color: '#752344', strokeWidth: 8 };
  // 两个主体都在预挂载范围之外，尾端却伸到了画布内。旋转的气泡检验局部端点到世界坐标的换算。
  const bubbles: CanvasObject[] = [{ kind: 'callout' as const, y: 375, rotation: 0, tailX: -1 }, { kind: 'speech' as const, y: 440, rotation: 180, tailX: 2 }].map(
    ({kind, y, rotation, tailX}) => ({id: crypto.randomUUID(), kind, x: 2100, y, width: 1800, height: 100, groupId: null,
      fill: '#17cc88', stroke: '#172033', rotation, adjustments: {tailX, tailY: .4}}));
  const note = newNote('采访手记'); note.document=canvasTextFromPlainText('潮汐观测的采访提纲');
  const asset = {id:crypto.randomUUID(),kind:'audio' as const, name:'码头环境声.wav',path:'assets/harbor.wav',status:'ready' as const,durationUs:4_000_000};
  const track:CanvasObject = {id:crypto.randomUUID(),kind:'media',assetId:asset.id,x:110,y:420,width:240,height:120,groupId:null,inUs:0,outUs:4_000_000,pixelsPerSecond:60};
  doc.objects.push(first,second,far,track,shape('港口浮标',1350,70),pen,...bubbles); doc.notes.push(note); doc.assets.push(asset);
  doc.markers.push({id:crypto.randomUUID(),mediaId:track.id,timeUs:2_000_000,note:'汽笛响起'});
  doc.connections.push({id:crypto.randomUUID(),routing:'elbow',from:{kind:'free',point:{x:80,y:300}},to:{kind:'free',point:{x:370,y:300}},style:{label:'剪辑提示'}},
    {id:crypto.randomUUID(),routing:'straight',from:{kind:'object',objectId:first.id},to:{kind:'object',objectId:second.id}});
  return { doc, first, second, far, track, asset, pen };
}
const scenario = test.extend<{ scene: { app:ElectronApplication; page:Page; folder:string; sample:ReturnType<typeof sample>; saved:()=>Promise<ProjectDocument> } }>({
  scene:async ({},use) => {
    const root = await mkdtemp(path.join(os.tmpdir(),'workbench-search-export-')), folder = path.join(root,'projects','harbor');
    let app:ElectronApplication | undefined;
    try {
      const data=sample(), file=path.join(folder,'project.json');
      await mkdir(path.join(folder,'assets'),{recursive:true}); await writeFile(path.join(folder,data.asset.path),silentWave());
      await writeFile(file,JSON.stringify(data.doc));
      const env:Record<string,string>={...process.env,WORKBENCH_E2E_ROOT:root}; delete env.ELECTRON_RUN_AS_NODE;
      app=await _electron.launch({executablePath:createRequire(import.meta.url)('electron'),args:['.'],env});
      await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].setSize(1440,940));
      const page=await app.firstWindow(); await page.getByRole('button',{name:data.doc.name,exact:true}).click();
      await expect(page.locator('.konvajs-content')).toBeVisible();
      await use({app,page,folder,sample:data,saved:async()=>JSON.parse(await readFile(file,'utf8'))});
    } finally { await app?.close(); await rm(root,{recursive:true,force:true}); }
  }
});
async function capture(app:ElectronApplication, info:TestInfo, name:string) {
  await mkdir(info.outputDir,{recursive:true});
  const png=await app.evaluate(async({BrowserWindow})=>(await BrowserWindow.getAllWindows()[0].webContents.capturePage()).toPNG().toString('base64'));
  await writeFile(info.outputPath(name+'.png'),Buffer.from(png,'base64'));
}
const menu=(page:Page,id:string)=>page.locator('.context-menu [data-id="'+id+'"]');

scenario('画笔粘贴零线宽或关闭描边后，画布及 PNG、SVG 导出同步隐藏笔触', async ({scene: {page, app, sample: data, saved}}) => {
  const stage = page.locator('.konvajs-content'), box = (await stage.boundingBox())!;
  const penAlpha = () => stage.locator('canvas').first().evaluate(element => {
    if (!(element instanceof HTMLCanvasElement)) throw Error('找不到画布对象图层');
    const canvas = element;
    const size = canvas.getBoundingClientRect(), context = canvas.getContext('2d')!;
    return context.getImageData(Math.floor(310 * canvas.width / size.width), Math.floor(220 * canvas.height / size.height), 1, 1).data[3];
  });
  // 截获导出完成后的真实数据，PNG 整图应透明，SVG 应保留零线宽或关闭描边的原意。
  type Output = { painted: boolean; svg: string };
  await app.evaluate(({ipcMain, nativeImage}) => {
    const results: Output[] = [];
    (globalThis as {penOutputs?: Output[]}).penOutputs = results;
    ipcMain.removeHandler('editing:copy-graphic');
    ipcMain.handle('editing:copy-graphic', (_event, data: {png: string; svg: string}) => {
      const image = nativeImage.createFromDataURL(data.png);
      if (image.isEmpty()) throw Error('画笔 PNG 无法解码');
      results.push({painted: image.toBitmap().some((value, index) => index % 4 === 3 && value > 0), svg: data.svg});
    });
  });
  const outputs = () => app.evaluate(() => (globalThis as {penOutputs?: Output[]}).penOutputs ?? []);
  for (const [index, source] of [data.second, data.first].entries()) {
    await expect.poll(penAlpha).toBeGreaterThan(200);
    await page.mouse.click(box.x + source.x + 35, box.y + source.y + 30); await page.keyboard.press('Control+Alt+c');
    await page.mouse.click(box.x + 310, box.y + 220); await page.keyboard.press('Control+Alt+v');
    const { strokeWidth, strokeEnabled } = styleOf(source);
    await expect.poll(async () => (await saved()).objects.find(item => item.id === data.pen.id)?.style).toMatchObject({strokeWidth, strokeEnabled});
    await expect.poll(penAlpha).toBe(0);
    await page.keyboard.press('Shift+F10'); await menu(page, 'svg').click();
    await expect.poll(async () => (await outputs())[index]?.painted).toBe(false);
    const attributes = await page.evaluate(xml => {
      const line = new DOMParser().parseFromString(xml, 'image/svg+xml').querySelector('polyline')!;
      return {width: line.getAttribute('stroke-width'), stroke: line.getAttribute('stroke')};
    }, (await outputs())[index].svg);
    expect(attributes.width).toBe(String(strokeWidth));
    if (!strokeEnabled) expect(attributes.stroke).toBe('none');
    await page.keyboard.press('Control+z'); await expect.poll(penAlpha).toBeGreaterThan(200);
  }
});

scenario('首次长距离中键平移与回拖即时呈现对象，松手保存一次并恢复精确命中',async({scene:{page,sample:data,saved}})=>{
  const stage = page.locator('.konvajs-content'), box = (await stage.boundingBox())!;
  const distance = Math.min(800, Math.floor(box.width - 100)), startX = box.x + distance + 40, startY = box.y + 280;
  // 读取可见画布的实际像素；不以相机坐标或不可见的对象数据代替渲染结果。
  const pixel = (x:number, y:number) => stage.evaluate((node, point) => {
    for (const canvas of Array.from(node.querySelectorAll('canvas')).reverse()) {
      const size = canvas.getBoundingClientRect(), context = canvas.getContext('2d');
      if (!context || !size.width || !size.height) continue;
      const rgba = context.getImageData(Math.floor(point.x * canvas.width / size.width), Math.floor(point.y * canvas.height / size.height), 1, 1).data;
      if (rgba[3]) return Array.from(rgba).join(',');
    }
    return '';
  },{x,y});
  await expect.poll(()=>pixel(110,95)).not.toBe('');
  const fill = await pixel(110,95), before = await saved();
  // 两条三角形尾部都从世界 x=300 延伸到 x=2100；验证未选中时可见部分的实际像素。
  await expect.poll(()=>pixel(760,415)).toBe(fill);
  await expect.poll(()=>pixel(760,500)).toBe(fill);
  await page.mouse.move(startX,startY); await page.mouse.down({button:'middle'});
  // 一次事件跨过整个预挂载区，然后慢速回拖穿过同一边界，均在松手以前读取屏幕。
  await page.mouse.move(startX-distance,startY);
  await expect.poll(()=>pixel(1380-distance,95)).toBe(fill);
  await page.mouse.move(startX,startY,{steps:10}); await expect.poll(()=>pixel(110,95)).toBe(fill);
  expect((await saved()).camera).toEqual(before.camera);
  await page.mouse.move(startX-80,startY); await page.mouse.up({button:'middle'});
  await expect.poll(async()=>(await saved()).camera.x).toBe(-80);
  await page.mouse.click(box.x+30,box.y+95); await expect(page.locator('.canvas')).toHaveAttribute('data-selected',data.first.id);
  await page.keyboard.press('Control+z'); await expect.poll(async()=>(await saved()).camera).toEqual(before.camera);
});

scenario('项目搜索从笔记正文定位到画布对象、素材与时间标记',async({scene:{app,page,sample:data,saved}},info)=>{
  const search=async(word:string,kind:string,shot=false)=>{
    await page.keyboard.press('Control+Shift+F');
    const dialog=page.getByRole('dialog',{name:'搜索项目'}); await dialog.getByRole('combobox').fill(word);
    const hit=dialog.getByRole('option').filter({hasText:kind}).first(); await expect(hit).toBeVisible();
    if(shot) await capture(app,info,'project-search');
    await hit.click(); await expect(dialog).toBeHidden();
  };
  await search('潮汐观测','笔记',true); await expect(page.locator('.note-title')).toHaveValue('采访手记');
  await search('灯塔分镜','画布');
  const cameraDistance=async(x:number)=>{
    const doc=await saved(), box=await page.locator('.canvas').boundingBox();
    return box ? Math.abs(doc.camera.x + x*doc.camera.scale - box.width/2) : Infinity;
  };
  await expect.poll(()=>cameraDistance(data.far.x+data.far.width/2)).toBeLessThan(3);
  await search('码头环境声','素材'); const assetRow=page.locator('#asset-row-'+data.asset.id);
  await expect(assetRow).toBeVisible(); await expect(assetRow.locator('button').first()).toBeFocused();
  await search('汽笛响起','时间标记');
  await expect.poll(()=>cameraDistance(data.track.x+120)).toBeLessThan(3);
  await expect(page.getByText('2.0s / 4.0s',{exact:true})).toBeVisible();
});

scenario('整张画布导出屏外对象及带标签连线，选中单线也能独立导出',async({scene:{app,page,sample:data}},info)=>{
  scenario.setTimeout(90_000);
  const canvas=(await page.locator('.konvajs-content').boundingBox())!;
  const save=async(x:number,y:number,name:string,format:'svg'|'png',whole:boolean)=>{
    const file=info.outputPath(name+'.'+format); await mkdir(info.outputDir,{recursive:true});
    await app.evaluate(({dialog},filePath)=>{ Object.defineProperty(dialog,'showSaveDialog',{configurable:true,value:async()=>({canceled:false,filePath})}); },file);
    await page.mouse.click(canvas.x+x,canvas.y+y,{button:'right'});
    await expect(menu(page,'export-file')).toHaveAccessibleName(whole?'导出整张画布':'导出选区');
    await menu(page,'export-file').hover(); await expect(menu(page,'save-'+format)).toBeVisible();
    if (whole && format==='svg') await capture(app,info,'export-canvas');
    await menu(page,'save-'+format).click();
    await expect.poll(async()=>(await readFile(file).catch(()=>Buffer.alloc(0))).length).toBeGreaterThan(50);
    return file;
  };
  const svg=await readFile(await save(30,30,'full','svg',true),'utf8');
  const parsed=await page.evaluate(xml=>{
    const doc=new DOMParser().parseFromString(xml,'image/svg+xml');
    return {view:doc.documentElement.getAttribute('viewBox')!.split(' ').map(Number), labels:[...Array.from(doc.querySelectorAll('text'))].map(t=>t.textContent), paths:doc.querySelectorAll('path').length};
  },svg);
  expect(parsed.labels).toContain('剪辑提示'); expect(parsed.paths).toBeGreaterThan(0);
  expect(parsed.view[2]).toBeGreaterThan(data.far.x); expect(svg).toContain('translate(2870 200)');
  const png=await save(30,30,'full','png',true);
  const raster=await app.evaluate(({nativeImage},{file,view})=>{
    const image=nativeImage.createFromPath(file),size=image.getSize(), pixels=image.toBitmap();
    const x=Math.floor((2930-view[0])*size.width/view[2]),y=Math.floor((232-view[1])*size.height/view[3]);
    return {width:size.width,alpha:pixels[(y*size.width+x)*4+3]};
  },{file:png,view:parsed.view}); expect(raster.width).toBeGreaterThan(data.far.x); expect(raster.alpha).toBeGreaterThan(128);
  const only=await readFile(await save(120,300,'edge','svg',false),'utf8');
  expect(only).toContain('剪辑提示'); expect(only).toContain('<path'); expect(only).not.toContain('translate(2870 200)');
});

scenario('自动布局与手动折线拐点在真实画布中可编辑和撤销',async({scene:{app,page,sample:data,saved}},info)=>{
  const box=(await page.locator('.konvajs-content').boundingBox())!;
  const click=(x:number,y:number)=>page.mouse.click(box.x+x,box.y+y);
  await click(120,100); await page.keyboard.down('Control'); await click(530,150); await page.keyboard.up('Control');
  await page.mouse.click(box.x+120,box.y+100,{button:'right'}); await menu(page,'layout').hover(); await menu(page,'layout-right').click();
  await expect.poll(async()=>(await saved()).objects.find(o=>o.id===data.second.id)?.y).toBe(data.first.y);
  await page.keyboard.press('Control+z');
  await expect.poll(async()=>(await saved()).objects.find(o=>o.id===data.second.id)?.y).toBe(data.second.y);
  await page.mouse.click(box.x+120,box.y+300,{button:'right'}); await menu(page,'style').click();
  await page.getByRole('button',{name:'添加拐点'}).click();
  await expect.poll(async()=>(await saved()).connections[0].waypoints?.length??0).toBe(1);
  const start=(await saved()).connections[0].waypoints![0];
  await page.mouse.move(box.x+start.x,box.y+start.y); await page.mouse.down(); await page.mouse.move(box.x+start.x+35,box.y+start.y+45,{steps:8}); await page.mouse.up();
  await expect.poll(async()=>(await saved()).connections[0].waypoints![0].y).toBeCloseTo(start.y+45,0);
  await capture(app,info,'edited-waypoint');
  await page.keyboard.press('Control+z');
  await expect.poll(async()=>(await saved()).connections[0].waypoints![0].y).toBe(start.y);
});
