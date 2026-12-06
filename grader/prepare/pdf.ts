import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { cleanText } from '../text';

const execFileAsync = promisify(execFile);

export interface PageText {
  page: number;
  text: string;
  source: 'text' | 'ocr';
}

/** Runs an external tool (no shell). A missing tool throws `Missing tool: …`. */
export async function run(cmd: string, args: string[], opts: { timeout?: number } = {}): Promise<string> {
  try {
    const { stdout } = await execFileAsync(cmd, args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, timeout: opts.timeout ?? 120_000 });
    return stdout;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') throw new Error(`Missing tool: ${cmd} (install poppler-utils / tesseract-ocr-heb / libreoffice)`);
    throw new Error(`${cmd} failed: ${String((error as Error).message).split('\n')[0]}`);
  }
}

/** Converts a Word document to PDF with LibreOffice (private profile per call, so runs don't collide). Returns the PDF path. */
export async function convertToPdf(doc: string, outDir: string): Promise<string> {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'lo-profile-'));
  try {
    fs.mkdirSync(outDir, { recursive: true });
    await run('libreoffice', [`-env:UserInstallation=file://${profile}`, '--headless', '--convert-to', 'pdf', '--outdir', outDir, doc], { timeout: 180_000 });
    const pdf = path.join(outDir, `${path.basename(doc, path.extname(doc))}.pdf`);
    if (!fs.existsSync(pdf)) throw new Error('libreoffice produced no PDF');
    return pdf;
  } finally {
    fs.rmSync(profile, { recursive: true, force: true });
  }
}

interface ImageRow {
  page: number;
  type: string;
  width: number;
  height: number;
}

async function listImages(pdf: string): Promise<ImageRow[]> {
  const out = await run('pdfimages', ['-list', pdf]);
  return out
    .split('\n')
    .slice(2)
    .map((l) => l.trim().split(/\s+/))
    .filter((c) => c.length > 4 && /^\d+$/.test(c[0]))
    .map((c) => ({ page: Number(c[0]), type: c[2], width: Number(c[3]), height: Number(c[4]) }));
}

const MIN_CHARS = 20;
const MIN_IMAGE = 200;

/**
 * Per-page text (pdftotext + cleanText); pages with under 20 non-space characters and at least one image are
 * OCR'd. Images of at least 200x200 are written to outDir/images/p<page>-<n>.png.
 */
export async function extractPdf(pdf: string, outDir: string): Promise<PageText[]> {
  const info = await run('pdfinfo', [pdf]);
  const pageCount = Number(/^Pages:\s+(\d+)/m.exec(info)?.[1] ?? 0);
  const rows = await listImages(pdf);
  const pages: PageText[] = [];
  for (let page = 1; page <= pageCount; page++) {
    let text = cleanText(await run('pdftotext', ['-layout', '-f', String(page), '-l', String(page), pdf, '-']));
    let source: PageText['source'] = 'text';
    if (text.replace(/\s/g, '').length < MIN_CHARS && rows.some((r) => r.page === page && r.type === 'image')) {
      text = cleanText(await ocrPage(pdf, page));
      source = 'ocr';
    }
    pages.push({ page, text, source });
  }
  await writeImages(pdf, rows, path.join(outDir, 'images'));
  return pages;
}

async function ocrPage(pdf: string, page: number): Promise<string> {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ocr-'));
  try {
    const base = path.join(tmp, 'page');
    await run('pdftoppm', ['-r', '200', '-png', '-singlefile', '-f', String(page), '-l', String(page), pdf, base]);
    return await run('tesseract', [`${base}.png`, '-', '-l', 'heb+eng']);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

/** pdfimages numbers its output files in the order of `-list`; keep the big real images, named by page. */
async function writeImages(pdf: string, rows: ImageRow[], imagesDir: string) {
  if (!rows.some((r) => r.type === 'image' && r.width >= MIN_IMAGE && r.height >= MIN_IMAGE)) return;
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'img-'));
  try {
    await run('pdfimages', ['-png', pdf, path.join(tmp, 'img')]);
    fs.mkdirSync(imagesDir, { recursive: true });
    const perPage = new Map<number, number>();
    rows.forEach((r, i) => {
      if (r.type !== 'image' || r.width < MIN_IMAGE || r.height < MIN_IMAGE) return;
      const n = (perPage.get(r.page) ?? 0) + 1;
      perPage.set(r.page, n);
      const from = path.join(tmp, `img-${String(i).padStart(3, '0')}.png`);
      if (fs.existsSync(from)) fs.copyFileSync(from, path.join(imagesDir, `p${r.page}-${n}.png`));
    });
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

/** Checks every external tool before anything is wiped; throws `Missing tool: <name> (install …)`. */
export async function checkTools(): Promise<void> {
  for (const tool of ['pdftotext', 'pdfinfo', 'pdfimages', 'pdftoppm']) await run(tool, ['-v']);
  const langs = await run('tesseract', ['--list-langs']);
  if (!/^heb$/m.test(langs)) throw new Error('Missing tool: tesseract heb language data (install poppler-utils / tesseract-ocr-heb / libreoffice)');
  await run('libreoffice', ['--version']);
}
