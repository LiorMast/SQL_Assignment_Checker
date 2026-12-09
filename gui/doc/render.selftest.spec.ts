import { expect, test } from '@playwright/test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { textPdf } from '../test-fixtures';
import { pageLines, pdfPages, renderPage } from './render';

const TWO_PAGES = '<p>CREATE TABLE Trip</p><p dir="rtl">טבלת נהגים</p><div style="break-after: page"></div><p>second page</p>';
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47]);

/** A hand-made PDF with one line of Helvetica text per page; a page may have a CropBox and a /Rotate. */
function geometryPdf(pages: { media: [number, number]; crop?: [number, number, number, number]; rotate?: number; text: string }[]): Buffer {
  const objects: string[] = ['<< /Type /Catalog /Pages 2 0 R >>', '', '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'];
  const kids: string[] = [];
  for (const p of pages) {
    const content = `BT /F1 24 Tf 72 ${p.media[1] - 120} Td (${p.text}) Tj ET`;
    objects.push(`<< /Length ${content.length} >>\nstream\n${content}\nendstream`);
    const contentRef = objects.length;
    const crop = p.crop ? ` /CropBox [${p.crop.join(' ')}]` : '';
    const rotate = p.rotate ? ` /Rotate ${p.rotate}` : '';
    objects.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${p.media.join(' ')}]${crop}${rotate} /Resources << /Font << /F1 3 0 R >> >> /Contents ${contentRef} 0 R >>`);
    kids.push(`${objects.length} 0 R`);
  }
  objects[1] = `<< /Type /Pages /Kids [${kids.join(' ')}] /Count ${kids.length} >>`;
  let body = '%PDF-1.4\n';
  const offsets = objects.map((o, i) => {
    const at = body.length;
    body += `${i + 1} 0 obj\n${o}\nendobj\n`;
    return at;
  });
  const xref = body.length;
  body += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`;
  body += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(body, 'latin1');
}
/** A PNG's width / height, from its IHDR chunk. */
const pngRatio = (file: string) => {
  const b = fs.readFileSync(file);
  return b.readUInt32BE(16) / b.readUInt32BE(20);
};

test.describe('page rendering', () => {
  let dir: string;
  let pdf: string;
  test.beforeEach(async ({ page }) => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'render-'));
    pdf = path.join(dir, 'main.pdf');
    fs.writeFileSync(pdf, await textPdf(page, TWO_PAGES));
  });
  test.afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  test('a page at scale 2 has twice the pixel width, in its own cache file', async () => {
    const out = path.join(dir, 'render');
    const one = await renderPage(pdf, out, 'main', 1);
    const two = await renderPage(pdf, out, 'main', 1, 2);
    expect(two).not.toBe(one);
    expect(two).toMatch(/@2x\.png$/);
    const width = (file: string) => fs.readFileSync(file).readUInt32BE(16);
    expect(width(two) / width(one)).toBeCloseTo(2, 1);
  });

  test('rotated and cropped pages: the sizes, the images and the word boxes agree with what is shown', async () => {
    fs.writeFileSync(pdf, geometryPdf([
      { media: [595, 842], rotate: 90, text: 'Rotated page' },
      { media: [595, 842], crop: [0, 0, 400, 842], text: 'Cropped page' },
    ]));
    const out = path.join(dir, 'render');
    const [rotated, cropped] = await pdfPages(pdf);
    expect(rotated).toEqual({ page: 1, width: 842, height: 595 });
    expect(cropped).toEqual({ page: 2, width: 400, height: 842 });
    expect(pngRatio(await renderPage(pdf, out, 'main', 1))).toBeCloseTo(842 / 595, 2);
    expect(pngRatio(await renderPage(pdf, out, 'main', 2))).toBeCloseTo(400 / 842, 2);
    // Word boxes are fractions of the page as shown: the rotated text runs down near the right edge, not clamped to it.
    const [r] = await pageLines(pdf, out, 'main', 1);
    expect(r.words.join(' ')).toContain('Rotated');
    expect(r.x0).toBeCloseTo(717 / 842, 1);
    expect(r.x1).toBeLessThan(1);
    const [c] = await pageLines(pdf, out, 'main', 2);
    expect(c.x0).toBeCloseTo(72 / 400, 2);
  });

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
