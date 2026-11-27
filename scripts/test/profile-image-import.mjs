// 用法：node scripts/test/profile-image-import.mjs <照片或截图> [其他图片…]
// 每个文件转换为一份模拟剪贴板的 PNG（此准备不计入耗时），在临时目录测三次，输出中位数，不修改输入。
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

const inputs = process.argv.slice(2);
if (!inputs.length) throw Error('请提供至少一个图片文件路径');
const execute = promisify(execFile);
const binary = path.resolve('vendor', process.platform === 'win32' ? 'win-x64/ffmpeg.exe' : 'linux-x64/ffmpeg');
const ffmpeg = args => execute(binary, ['-nostdin', '-v', 'error', '-threads', '1', ...args], {windowsHide: true});
const digest = async file => (await ffmpeg(['-i', file, '-frames:v', '1', '-pix_fmt', 'rgba', '-f', 'md5', '-'])).stdout;
const median = times => times.sort((a, b) => a - b)[1].toFixed(1);
const temporary = await mkdtemp(path.join(os.tmpdir(), 'workbench-image-profile-'));
try {
  for (const [index, input] of inputs.entries()) {
    const png = path.join(temporary, 'original.png');
    // 对已有 PNG 使用原始字节，保留真实剪贴板或截图工具采用的压缩级别。
    const source = path.extname(input).toLowerCase() === '.png' ? input : png;
    if (source === png) await ffmpeg(['-i', input, '-frames:v', '1', '-pix_fmt', 'rgba', '-y', png]);
    const bytes = await readFile(source), writes = [];
    for (let round = 0; round < 3; round++) {
      const target = path.join(temporary, 'paste-' + index + '-' + round + '.png'), at = performance.now();
      await writeFile(target, bytes, {flag:'wx'}); writes.push(performance.now() - at);
    }
    const rows = [];
    for (const [name, file, args] of [
      ['PNG', 'max.png', ['-c:v','png','-compression_level','9','-pred','mixed']],
      ['WebP75', 'standard.webp', ['-c:v','libwebp','-lossless','1','-quality','75','-pix_fmt','bgra']],
      ['WebP100', 'max.webp', ['-c:v','libwebp','-lossless','1','-quality','100','-compression_level','6','-pix_fmt','bgra']]
    ]) {
      const candidate=path.join(temporary,file), encodes=[], checks=[];
      let exact=false;
      for (let round=0;round<3;round++) {
        let at=performance.now();
        await ffmpeg(['-i',source,'-frames:v','1',...args,'-y',candidate]);
        encodes.push(performance.now()-at); at=performance.now();
        exact=await digest(source)===await digest(candidate);
        checks.push(performance.now()-at);
      }
      rows.push({candidate:name,bytes:(await stat(candidate)).size,rgbaExact:exact,encodeMs:median(encodes),compareMs:median(checks)});
    }
    console.log(JSON.stringify({sample:path.basename(input),pngBytes:bytes.length,writeMs:median(writes),candidates:rows}));
  }
} finally { await rm(temporary, {recursive: true, force: true}); }
