// 使用范例：node scripts/maintenance/convert-project-avif-to-png.mjs ".runtime/projects/项目目录" --apply。
// 默认仅预览；关闭工作台后加 --apply，逐张校验 16 位 PNG 并同步项目与恢复快照。
import { build } from 'esbuild';
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, readdir, realpath, rm, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const args = process.argv.slice(2);
const argument = args.find(value => !value.startsWith('--'));
if (!argument || args.some(value => value.startsWith('--') && value !== '--apply')) throw Error('用法：node scripts/maintenance/convert-project-avif-to-png.mjs "项目目录" [--apply]');
const folder = await realpath(argument), apply = args.includes('--apply');

if (!apply) {
  const assets = path.join(folder, 'assets');
  const names = (await readdir(assets)).filter(name => /\.avif$/i.test(name));
  const sizes = await Promise.all(names.map(name => stat(path.join(assets, name))));
  const document = JSON.parse(await readFile(path.join(folder, 'project.json'), 'utf8'));
  const references = document.assets.filter(asset => /\.avif$/i.test(asset.path)).length;
  console.log(`AVIF 文件 ${names.length} 张，项目当前引用 ${references} 项，原文件合计 ${(sizes.reduce((sum, file) => sum + file.size, 0) / 1024 / 1024).toFixed(2)} MiB。关闭应用后添加 --apply 执行。`);
} else {
  // 离线修改项目文件时，先拒绝仍在运行的本工作区 Electron 实例。
  if (process.platform === 'win32') {
    const workspace = process.cwd().replaceAll("'", "''");
    const script = `$p = Get-CimInstance Win32_Process | Where-Object { ($_.Name -eq 'electron.exe' -and $_.CommandLine -like '*${workspace}*') -or $_.Name -eq '工作台.exe' }; if ($p) { exit 2 }`;
    try { execFileSync('powershell.exe', ['-NoProfile', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')], { stdio: 'pipe' }); }
    catch { throw Error('请先关闭工作台和本工作区的开发窗口，再转换项目图片'); }
  }
  const temporary = await mkdtemp(path.join(os.tmpdir(), 'workbench-avif-conversion-'));
  try {
    const output = path.join(temporary, 'imageStorage.cjs');
    await build({ entryPoints: ['electron/imageStorage.ts'], outfile: output, platform: 'node', format: 'cjs', bundle: true, target: 'node22', define: { __dirname: JSON.stringify(path.resolve('dist-electron')) } });
    const { convertProjectAvifToPng } = createRequire(import.meta.url)(output);
    const result = await convertProjectAvifToPng(folder, (done, total) => {
      const filled = Math.round(done / total * 24);
      console.log(`[${'#'.repeat(filled)}${'.'.repeat(24 - filled)}] ${done}/${total}`);
    });
    console.log(`已转换 ${result.count} 张：${(result.before / 1024 / 1024).toFixed(2)} → ${(result.after / 1024 / 1024).toFixed(2)} MiB。`);
  } finally { await rm(temporary, { recursive: true, force: true }); }
}
