import { expect, test } from '@playwright/test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { textPdf } from '../test-fixtures';
import { pageLines, pdfPages, renderPage } from './render';

const TWO_PAGES = '<p>CREATE TABLE Trip</p><p dir="rtl">טבלת נהגים</p><div style="break-after: page"></div><p>second page</p>';
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47]);

test.describe('page rendering', () => {
  let dir: string;
  let pdf: string;
  test.beforeEach(async ({ page }) => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'render-'));
    pdf = path.join(dir, 'main.pdf');
    fs.writeFileSync(pdf, await textPdf(page, TWO_PAGES));
  });
  test.afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  test('sizes of every page', async () => {
    const pages = await pdfPages(pdf);
    expect(pages.map((p) => p.page)).toEqual([1, 2]);
    for (const p of pages) {
      expect(Math.abs(p.width - 595)).toBeLessThan(2);
      expect(Math.abs(p.height - 842)).toBeLessThan(2);
    }
  });

  test('renders a page once, then from cache', async () => {
    const out = path.join(dir, 'render');
    const first = await renderPage(pdf, out, 'main', 1);
    expect(fs.readFileSync(first).subarray(0, 4)).toEqual(PNG);
    const mtime = fs.statSync(first).mtimeMs;
    const second = await renderPage(pdf, out, 'main', 1);
    expect(second).toBe(first);
    expect(fs.statSync(second).mtimeMs).toBe(mtime);
    expect(path.basename(first)).toMatch(/^main-[0-9a-f]{8}-p1\.png$/);
  });

  test('one render for concurrent requests', async () => {
    const out = path.join(dir, 'render');
    const all = await Promise.all(Array.from({ length: 5 }, () => renderPage(pdf, out, 'main', 2)));
    expect(new Set(all).size).toBe(1);
    expect(fs.readdirSync(out)).toEqual([path.basename(all[0])]);
    expect(fs.readFileSync(all[0]).subarray(0, 4)).toEqual(PNG);
  });

  test('a page beyond the last is refused', async () => {
    await expect(renderPage(pdf, path.join(dir, 'render'), 'main', 3)).rejects.toThrow();
    await expect(renderPage(pdf, path.join(dir, 'render'), 'main', 0)).rejects.toThrow();
  });

  test('word lines with Hebrew in reading order', async () => {
    const lines = await pageLines(pdf, path.join(dir, 'render'), 'main', 1);
    expect(lines.some((l) => l.words.join(' ') === 'CREATE TABLE Trip')).toBe(true);
    const hebrew = lines.find((l) => l.words.includes('טבלת'));
    expect(hebrew?.words).toContain('נהגים');
    for (const l of lines) for (const v of [l.x0, l.y0, l.x1, l.y1]) expect(v >= 0 && v <= 1).toBe(true);
    // Cached next to the images.
    expect(fs.readdirSync(path.join(dir, 'render')).some((f) => f.endsWith('-p1.lines.json'))).toBe(true);
  });

  test('a page without text has no lines', async ({ page }) => {
    const blank = path.join(dir, 'blank.pdf');
    fs.writeFileSync(blank, await textPdf(page, ''));
    expect(await pageLines(blank, path.join(dir, 'render'), 'main', 1)).toEqual([]);
  });
});
