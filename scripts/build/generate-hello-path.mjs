// 用法：node scripts/build/generate-hello-path.mjs；从本地 Indie Flower 字体生成开屏 Hello 的固定 SVG 路径。
// 字体依据用户提供的原组件镜像资源，授权见 src/assets/fonts/OFL.txt。
import { readFile, writeFile } from 'node:fs/promises';
import opentype from 'opentype.js';

const fontFile = new URL('../../src/assets/fonts/handwriting.ttf', import.meta.url);
const outputFile = new URL('../../src/ui/home/helloPath.ts', import.meta.url);
const bytes = await readFile(fontFile);
const buffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
const font = opentype.parse(buffer);
const fontSize = 288;
const height = 320;
const path = font.getPath('Hello World', 0, fontSize, fontSize);
const box = path.getBoundingBox();
// 字号加倍至 288px，可见字形约 1267×210px；视口同步放大，窄窗口由 CSS 等比限幅。
const width = Math.max(320, Math.ceil(box.x2 - box.x1) + 40);
const viewBox = `${(box.x1 + box.x2 - width) / 2} ${(box.y1 + box.y2 - height) / 2} ${width} ${height}`;
// opentype.js 的压缩序列化在这个字体的连续二次曲线上会输出 NaN；直接写出已解析的有限坐标。
const number = value => {
  if (!Number.isFinite(value)) throw Error('字形路径存在无效坐标');
  return Number(value.toFixed(2));
};
const serialize = command => {
  if (command.type === 'M' || command.type === 'L') return `${command.type}${number(command.x)} ${number(command.y)}`;
  if (command.type === 'Q') return `Q${number(command.x1)} ${number(command.y1)} ${number(command.x)} ${number(command.y)}`;
  if (command.type === 'C') return `C${number(command.x1)} ${number(command.y1)} ${number(command.x2)} ${number(command.y2)} ${number(command.x)} ${number(command.y)}`;
  if (command.type === 'Z') return 'Z';
  throw Error(`不支持的字形命令：${command.type}`);
};
// SVG 虚线在每个 M 开始的新轮廓处重新计数。预先按真实曲线长度分配全词进度，启动时无需测量布局。
const contours = [];
let previous, start;
for (const command of path.commands) {
  if (command.type === 'M') {
    start = previous = { x: command.x, y: command.y };
    contours.push({ d: '', length: 0 });
  }
  const contour = contours.at(-1);
  if (!contour) throw Error('字形轮廓缺少起点');
  contour.d += serialize(command);
  if (command.type === 'M') continue;
  const end = command.type === 'Z' ? start : command;
  if (command.type === 'Q' || command.type === 'C') {
    // 仅在构建时对曲线采样；输出的原始贝塞尔指令和字形精度不变。
    const from = previous;
    for (let step = 1; step <= 24; step++) {
      const t = step / 24, u = 1 - t;
      const axis = (a, b, c, d) => command.type === 'Q'
        ? u * u * a + 2 * u * t * b + t * t * d
        : u ** 3 * a + 3 * u * u * t * b + 3 * u * t * t * c + t ** 3 * d;
      const x = axis(from.x, command.x1, command.x2, end.x);
      const y = axis(from.y, command.y1, command.y2, end.y);
      contour.length += Math.hypot(x - previous.x, y - previous.y);
      previous = { x, y };
    }
  } else {
    contour.length += Math.hypot(end.x - previous.x, end.y - previous.y);
    previous = end;
  }
}
const total = contours.reduce((sum, contour) => sum + contour.length, 0);
let cumulative = 0;
const strokes = contours.map(({ d, length }) => {
  if (!Number.isFinite(length) || length <= 0) throw Error('字形轮廓长度无效');
  const start = cumulative / total;
  cumulative += length;
  return { d, start, end: cumulative / total };
});
const source = `// 由 scripts/build/generate-hello-path.mjs 生成；源字体为 Indie Flower，授权见 src/assets/fonts/OFL.txt。\nexport const helloStrokes = ${JSON.stringify(strokes)};\nexport const helloViewBox = ${JSON.stringify(viewBox)};\nexport const helloWidth = ${width};\nexport const helloHeight = ${height};\n`;
await writeFile(outputFile, source, 'utf8');
