// Windows PowerShell：npm.cmd run build；node scripts/visual/preview-themes.mjs baseline
// 修改后运行 node scripts/visual/preview-themes.mjs after --scale=1，再以 --scale=1.5 复拍。
// 默认使用 Windows 自带照片；可用 --photo="D:\照片.jpg" 指定固定素材。截图与指标写入 test-results/themes/，使用独立临时项目。
// 只检查主题窗口的键盘和窄窗口状态：追加 --picker-only，保留已有完整主题指标。
import assert from 'node:assert/strict';
import { _electron } from '@playwright/test';
import { build } from 'esbuild';
import { createRequire } from 'node:module';
import { mkdir, mkdtemp, copyFile, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { pathToFileURL } from 'node:url';

const label = process.argv[2] || 'after';
const scaleOption = process.argv.find(value => value.startsWith('--scale='))?.slice(8);
const scales = scaleOption ? [Number(scaleOption)] : [1, 1.5];
const pickerOnly = process.argv.includes('--picker-only');
assert.ok(scales.every(scale => [1, 1.5].includes(scale)), '缩放只支持 1 或 1.5');
const photo = process.argv.find(value => value.startsWith('--photo='))?.slice(8) ?? path.join(process.env.WINDIR ?? 'C:\\Windows', 'Web', 'Screen', 'img102.jpg');
if (!/^[\w-]+$/.test(label)) throw Error('请输入 baseline 或 after 等有效名称');
const output = path.resolve('test-results/themes', label);
await mkdir(output, {recursive:true});
const seedModule = path.join(output, 'seed.mjs');
await build({stdin:{contents:"export {themes} from './src/core/theme'; export {newDocument} from './src/core/document'; export {newNote} from './src/core/note';",resolveDir:process.cwd()},outfile:seedModule,bundle:true,platform:'node',format:'esm'});
const {themes,newDocument,newNote} = await import(pathToFileURL(seedModule).href);
const metrics = [];
for (const scale of scales) {
  const root=await mkdtemp(path.join(os.tmpdir(),'workbench-themes-'));
  const folder=path.join(root,'projects','fieldwork');
  await mkdir(path.join(folder,'assets'),{recursive:true});
  const doc=newDocument('城市声音 · 现场手记');
  const note=newNote('清晨的站台 / Field notes');
  note.document={type:'doc',content:[
    {type:'heading',attrs:{level:1},content:[{type:'text',text:'听见一座城市'}]},
    {type:'paragraph',content:[{type:'text',text:'Field notes · 06:30 / 站台与街巷'}]},
    {type:'paragraph',content:[{type:'text',text:'第一班列车穿过薄雾，站台广播渐渐清晰。收录脚步声、门铃和街角早餐摊的交谈，让画面之外的声音成为这段故事的线索。'}]},
    {type:'heading',attrs:{level:2},content:[{type:'text',text:'采访提纲'}]},
    {type:'paragraph',content:[{type:'text',text:'从这里出发的人，会记得哪一种声音？保留十五秒环境声，再请受访者讲述今天的第一段行程。'}]},
    {type:'bulletList',content:[{type:'listItem',content:[{type:'paragraph',content:[{type:'text',text:'检查录音电平，记录拍摄位置与时间。'}]}]},{type:'listItem',content:[{type:'paragraph',content:[{type:'text',text:'确认采访授权，将照片与访谈笔记关联。'}]}]}]},
    {type:'blockquote',content:[{type:'paragraph',content:[{type:'text',text:'“有些声音，只有慢下来才听得见。”'}]}]}
  ]};
  doc.notes.push(note);
  const assetId=crypto.randomUUID();
  await copyFile(photo,path.join(folder,'assets/现场照片.jpg'));
  doc.assets.push({id:assetId,name:'现场照片.jpg',path:'assets/现场照片.jpg',kind:'image',status:'ready'});
  doc.objects.push({id:crypto.randomUUID(),kind:'image',assetId,x:72,y:70,width:310,height:174,groupId:null},
    {id:crypto.randomUUID(),kind:'text',x:72,y:316,width:350,height:90,groupId:null,fontSize:23,color:'#243144',align:'left',text:{type:'doc',content:[{type:'paragraph',content:[{type:'text',text:'清晨，从声音开始。\nA city waking up.'}]}]}},
    {id:crypto.randomUUID(),kind:'rectangle',x:432,y:110,width:210,height:90,groupId:null,fill:'#e6ecf4',stroke:'#587ab4',text:{type:'doc',content:[{type:'paragraph',content:[{type:'text',text:'采访 · 第一班列车'}]}]}},
    {id:crypto.randomUUID(),kind:'note',noteId:note.id,x:430,y:254,width:225,height:180,groupId:null});
  await writeFile(path.join(folder,'project.json'),JSON.stringify(doc));
  let app;
  try {
    const env={...process.env,WORKBENCH_E2E_ROOT:root};delete env.ELECTRON_RUN_AS_NODE;
    app=await _electron.launch({executablePath:createRequire(import.meta.url)('electron'),args:['--force-device-scale-factor='+scale,'.'],env});
    await app.evaluate(({BrowserWindow})=>{const w=BrowserWindow.getAllWindows()[0];w.setContentSize(1440,900);w.webContents.setBackgroundThrottling(false);});
    const page=await app.firstWindow();
    const errors=[];page.on('pageerror',error=>errors.push(error.message));
    const capture=async name=>{await page.evaluate(()=>document.fonts.ready);await page.waitForTimeout(180);await page.screenshot({path:path.join(output,name+'.png'),animations:'disabled',scale:'css'});};
    for (const theme of pickerOnly ? themes.slice(0, 1) : themes) for (const mode of ['light','dark']) {
      console.log(`[${scale*100}%] ${theme.name} ${mode}`);
      await page.evaluate(({id,mode})=>{localStorage.setItem('workbench-theme',JSON.stringify({activeThemeId:id,mode}));sessionStorage.setItem('workbench-splash-shown','true');},{id:theme.id,mode});
      await page.reload();
      await page.getByRole('button',{name:doc.name,exact:true}).click();
      await page.locator('.canvas canvas').first().waitFor();
      await page.waitForFunction(()=>Array.from(document.querySelectorAll('img.asset-preview')).some(img=>img.complete && img.naturalWidth>0));
      const gridSizes=await page.locator('.canvas').evaluate(el=>getComputedStyle(el).backgroundSize.split(',').map(value=>value.trim()));
      assert.ok(gridSizes.every(size=>size===`${theme.presentation.gridSize}px ${theme.presentation.gridSize}px`), '画布网格没有使用主题间距');
      const prefix=theme.id+'-'+mode+'-'+scale*100;
      await capture(prefix+'-canvas');
      await page.getByRole('radio',{name:'笔记',exact:true}).click();
      await page.getByLabel('笔记名称',{exact:true}).waitFor();
      await capture(prefix+'-notes');
      metrics.push(await page.evaluate(({id,mode,scale})=>{
        const title=document.querySelector('.note-title'),body=document.querySelector('.note-text');
        const paperFont=getComputedStyle(document.querySelector('.note-paper')).fontFamily;
        return {id,mode,scale,overflow:document.documentElement.scrollWidth>innerWidth,
          uiFont:getComputedStyle(document.body).fontFamily,paperFont,fontLoaded:document.fonts.check('17px '+paperFont.split(',')[0]),
          titleBodyOffset:Math.abs(title.getBoundingClientRect().left-body.getBoundingClientRect().left)};
      },{id:theme.id,mode,scale}));
      if (theme===themes[0]) {
        await page.getByRole('button',{name:'主题',exact:true}).click();
        assert.deepEqual(await page.locator('.preview-title').allTextContents(),themes.map(theme=>theme.name),'预览标题应为各主题英文名');
        assert.equal(await page.locator('.theme-card-description').count(),0,'主题卡片不再展示描述句');
        const previewFits=()=>page.locator('.theme-preview-paper').evaluateAll(nodes=>nodes.every(el=>{
          const title=el.querySelector('.preview-title'),copy=el.querySelector('.preview-copy');
          return title.scrollWidth<=title.clientWidth+1 && copy.getBoundingClientRect().bottom<=el.getBoundingClientRect().bottom;
        }));
        assert.ok(await previewFits(),'预览名称或正文超出纸面');
        await capture(prefix+'-picker');
        const cards=await page.locator('.theme-select').count();assert.equal(cards,themes.length);
        await page.locator('.theme-picker-body').evaluate(el=>{el.scrollTop=el.scrollHeight;});
        await capture(prefix+'-picker-bottom');
        await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].setContentSize(1024,760));
        await page.locator('.theme-select').last().focus();
        await page.keyboard.press('Tab'); await page.keyboard.press('Shift+Tab');
        await capture(prefix+'-picker-narrow-focus');
        assert.ok(await page.locator('.theme-picker').evaluate(el=>el.scrollWidth<=el.clientWidth),'主题弹窗横向溢出');
        assert.ok(await previewFits(),'窄窗口预览名称或正文超出纸面');
        await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].setContentSize(1440,900));
        await page.getByRole('button',{name:'关闭',exact:true}).click();
      }
    }
    // 英文长名称和较窄窗口，使用和正式界面相同的换行与焦点样式。
    await page.evaluate(()=>localStorage.setItem('workbench-language','en'));
    await page.reload();
    await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].setContentSize(1024,760));
    await page.getByRole('button',{name:'Themes',exact:true}).click();
    await page.locator('.theme-select').last().click();
    await page.locator('.theme-select').last().focus();
    await page.keyboard.press('Tab'); await page.keyboard.press('Shift+Tab');
    await capture(`english-${scale*100}-picker-narrow`);
    assert.ok(await page.locator('.theme-card-meta b').evaluateAll(nodes=>nodes.every(el=>el.scrollWidth<=el.clientWidth)),'英文主题名称溢出');
    await page.keyboard.press('Escape');
    // 生成总览便于逐项比较；每张完整截图仍保留用于检查正文与控件细节。
    if (!pickerOnly) for(const mode of ['light','dark']) for(const surface of ['notes','canvas']){
      const sources=await Promise.all(themes.map(async theme=>({name:theme.name,src:'data:image/png;base64,'+(await readFile(path.join(output,`${theme.id}-${mode}-${scale*100}-${surface}.png`))).toString('base64')})));
      const overview=await page.evaluate(async sources=>{
        const canvas=document.createElement('canvas');canvas.width=1920;canvas.height=Math.ceil(sources.length/4)*330;
        const ctx=canvas.getContext('2d');ctx.fillStyle='#eeeeee';ctx.fillRect(0,0,canvas.width,canvas.height);
        for(const [i,source] of sources.entries()){
          const bitmap=new Image();bitmap.src=source.src;await bitmap.decode();const x=i%4*480,y=Math.floor(i/4)*330;
          ctx.drawImage(bitmap,x,y+30,480,300);ctx.fillStyle='#222';ctx.font='16px sans-serif';ctx.fillText(source.name,x+12,y+22);
        }return canvas.toDataURL('image/png').split(',')[1];
      },sources);
      await writeFile(path.join(output,`overview-${mode}-${scale*100}-${surface}.png`),Buffer.from(overview,'base64'));
    }
    assert.deepEqual(errors,[]);
    const runtime=await readFile(path.join(root,'userdata','runtime.log'),'utf8').catch(()=> '');
    await writeFile(path.join(output,`runtime-${scale*100}.log`),runtime);
  } finally {await app?.close();await rm(root,{recursive:true,force:true,maxRetries:3});}
}
assert.ok(metrics.every(item=>!item.overflow),'窗口出现横向溢出');
assert.ok(metrics.every(item=>item.fontLoaded && item.titleBodyOffset<1),'字体未加载或标题与正文版心错位');
await writeFile(path.join(output,`metrics-${pickerOnly ? 'picker-' : ''}${scales.join('-')}.json`),JSON.stringify(metrics,null,2));
