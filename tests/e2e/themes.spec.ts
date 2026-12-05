// 用法：npm.cmd run test:e2e -- tests/e2e/themes.spec.ts；验证主题切换、键盘、持久化与笔记字体的独立性。
import { _electron, expect, test } from '@playwright/test';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { themes } from '../../src/core/theme';
import { newDocument } from '../../src/core/document';
import { newNote } from '../../src/core/note';

test('十二主题的明暗预览、键盘关闭、收藏与自定义可持久化', async () => {
  test.setTimeout(90_000);
  const root = await mkdtemp(path.join(os.tmpdir(), 'workbench-theme-'));
  const folder = path.join(root, 'projects', 'theme-project');
  await mkdir(folder, { recursive: true });
  const doc = newDocument('主题验收'), note = newNote('一页笔记 / A field note');
  note.document = { type: 'doc', content: [{ type: 'paragraph', attrs: { textAlign: null }, content: [{ type: 'text', text: '主题变化保留正文和用户字体。' }] }] };
  doc.notes.push(note);
  await writeFile(path.join(folder, 'project.json'), JSON.stringify(doc));
  const env: Record<string, string | undefined> = { ...process.env, WORKBENCH_E2E_ROOT: root }; delete env.ELECTRON_RUN_AS_NODE;
  const app = await _electron.launch({ executablePath: createRequire(import.meta.url)('electron'), args: ['.', '--force-device-scale-factor=1'], env });
  try {
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1100, 800));
    const page = await app.firstWindow(), errors: string[] = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.getByRole('button', { name: doc.name, exact: true }).click();
    await page.getByRole('radio', { name: '笔记', exact: true }).click();
    await expect(page.locator('.note-tiptap')).toContainText('主题变化保留正文和用户字体。');
    const before = JSON.parse(await readFile(path.join(folder, 'project.json'), 'utf8'));
    const trigger = page.getByRole('button', { name: '主题', exact: true });
    await trigger.click();
    const picker = page.locator('dialog.theme-picker');
    await expect(picker).toBeVisible(); await expect(picker.locator('.theme-select')).toHaveCount(12);
    await expect(picker.locator('.preview-title')).toHaveText(themes.map(theme => theme.name));
    await expect(picker.locator('.theme-card-description')).toHaveCount(0);
    for (const theme of themes) {
      await picker.getByRole('button', { name: theme.presentation.label, exact: true }).click();
      await expect(page.locator('html')).toHaveAttribute('data-theme-style', theme.presentation.style);
      for (const mode of ['light', 'dark']) {
        await picker.getByRole('button', { name: mode === 'light' ? '浅色' : '深色', exact: true }).click();
        await expect(page.locator('html')).toHaveAttribute('data-theme', `${theme.id}-${mode}`);
      }
    }
    await picker.getByRole('button', { name: '收藏 装饰艺术', exact: true }).click();
    await picker.getByRole('button', { name: '新建自定义主题', exact: true }).click();
    await picker.getByLabel('主题名称', { exact: true }).fill('我的金色书房');
    await picker.getByLabel('主题主色', { exact: true }).fill('#88672b');
    await picker.getByRole('button', { name: '创建', exact: true }).click();
    await expect(picker.getByRole('button', { name: '我的金色书房', exact: true })).toHaveAttribute('aria-pressed', 'true');
    // 原生模态限制焦点在内部，Esc 后回到触发入口。
    await picker.getByRole('button', { name: '完成', exact: true }).focus();
    await page.keyboard.press('Tab');
    expect(await picker.evaluate(el => el.contains(document.activeElement))).toBe(true);
    await page.keyboard.press('Escape');
    await expect(picker).toHaveCount(0); await expect(trigger).toBeFocused();
    expect(JSON.parse(await readFile(path.join(folder, 'project.json'), 'utf8')).notes).toEqual(before.notes);
    await page.reload();
    await page.getByRole('button', { name: doc.name, exact: true }).click();
    await trigger.click();
    await expect(picker.getByRole('button', { name: '我的金色书房', exact: true })).toHaveAttribute('aria-pressed', 'true');
    await expect(picker.getByRole('button', { name: '收藏 装饰艺术', exact: true })).toHaveAttribute('aria-pressed', 'true');
    await expect(page.locator('html')).toHaveAttribute('data-theme', /custom-.+-dark/);
    await page.keyboard.press('Escape');
    await page.getByRole('radio', { name: '笔记', exact: true }).click();
    await page.getByRole('button', { name: '排版', exact: true }).click();
    await expect(page.getByLabel('正文字体', { exact: true })).toHaveValue('theme');
    await page.getByLabel('正文字体', { exact: true }).selectOption('Georgia');
    await page.getByRole('button', { name: '关闭排版', exact: true }).click();
    await trigger.click();
    await picker.getByRole('button', { name: '包豪斯', exact: true }).click();
    await page.keyboard.press('Escape');
    await expect(page.locator('.note-paper')).toHaveCSS('font-family', 'Georgia');
    await page.getByRole('button', { name: '排版', exact: true }).click();
    await page.getByLabel('正文字体', { exact: true }).selectOption('theme');
    await expect(page.locator('.note-paper')).toHaveCSS('font-family', /Geist/);
    expect(errors).toEqual([]);
  } finally { await app.close(); await rm(root, { recursive: true, force: true, maxRetries: 3 }); }
});
