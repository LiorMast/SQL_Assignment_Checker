// A submission's pages for the document view and the export: page sizes (pdfinfo), page images (pdftoppm) and word
// boxes (pdftotext -bbox-layout), rendered on demand and cached in .work/<ex>/<id>/render/ under the PDF's hash.
// The browser only ever gets these images: the student's PDF itself is never opened there.
import fs from 'node:fs';
import path from 'node:path';
import { sha256 } from '../../grader/files';
import { workDir } from '../../grader/paths';
import { run } from '../../grader/prepare/pdf';
import type { DocPage, Layer } from '../shared/doc';

/** One line of words; its box is a fraction of the page. Hebrew words are in reading order (see `readingOrder`). */
export interface Line { x0: number; y0: number; x1: number; y1: number; words: string[] }

export const RENDER_DPI = 200;
export const renderDir = (ex: string, id: string) => path.join(workDir(ex), id, 'render');

/**
 * Every page's size in points as it is shown: the CropBox (`pdfinfo -f 1 -l 9999`: "Page    1 size: 595.2 x 841.92
 * pts"), width and height swapped for a page with /Rotate 90 or 270 ("Page    1 rot:   90"). The images and the word
 * boxes use the same box (-cropbox) and come out rotated.
 */
export async function pdfPages(pdf: string): Promise<DocPage[]> {
  const out = await run('pdfinfo', ['-f', '1', '-l', '9999', pdf]);
  const rotation = new Map([...out.matchAll(/^Page\s+(\d+)\s+rot:\s+(-?\d+)/gm)].map((m) => [Number(m[1]), Number(m[2])]));
  const pages: DocPage[] = [];
  for (const m of out.matchAll(/^Page\s+(\d+)\s+size:\s+([\d.]+)\s+x\s+([\d.]+)/gm)) {
    const page = Number(m[1]);
    const turned = Math.abs(rotation.get(page) ?? 0) % 180 === 90;
    const [width, height] = turned ? [Number(m[3]), Number(m[2])] : [Number(m[2]), Number(m[3])];
    pages.push({ page, width, height });
  }
  if (!pages.length) throw new Error('pdfinfo found no pages');
  return pages;
}

/** Bumped when what is rendered changes, so older cached files are not used. */
const RENDER_VERSION = '2';
const baseName = (pdf: string, layer: Layer, page: number) =>
  `${layer}-${sha256(Buffer.concat([Buffer.from(`${RENDER_VERSION}:`), fs.readFileSync(pdf)])).slice(0, 8)}-p${page}`;

/** Renders in progress, by output file: concurrent requests for one page share one render. */
const inFlight = new Map<string, Promise<string>>();

/** Makes `file` once (through `make`, which writes `temp`), shared by concurrent callers. */
function cached(file: string, make: (temp: string) => Promise<void>): Promise<string> {
  if (fs.existsSync(file)) return Promise.resolve(file);
  let pending = inFlight.get(file);
  if (!pending) {
    const temp = `${file}.${process.pid}.tmp`;
    pending = (async () => {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      try {
        await make(temp);
        fs.renameSync(temp, file);
        return file;
      } finally {
        fs.rmSync(temp, { force: true });
      }
    })().finally(() => inFlight.delete(file));
    inFlight.set(file, pending);
  }
  return pending;
}

/** The page's size as shown; throws when the PDF has no such page. */
async function checkPage(pdf: string, page: number): Promise<DocPage> {
  if (!Number.isInteger(page) || page < 1) throw new Error(`no page ${page}`);
  const pages = await pdfPages(pdf);
  if (page > pages.length) throw new Error(`no page ${page} (the PDF has ${pages.length})`);
  return pages[page - 1];
}

/** The page as a PNG at RENDER_DPI times `scale` (2: for reading small text zoomed in); its path. */
export function renderPage(pdf: string, dir: string, layer: Layer, page: number, scale: 1 | 2 = 1): Promise<string> {
  const file = path.join(dir, `${baseName(pdf, layer, page)}${scale === 2 ? '@2x' : ''}.png`);
  return cached(file, async (temp) => {
    await checkPage(pdf, page);
    // pdftoppm adds the extension itself: write to <temp>.png, then move it to the temp name.
    try {
      await run('pdftoppm', ['-cropbox', '-r', String(RENDER_DPI * scale), '-png', '-singlefile', '-f', String(page), '-l', String(page), pdf, temp]);
      fs.renameSync(`${temp}.png`, temp);
    } finally {
      fs.rmSync(`${temp}.png`, { force: true });
    }
  });
}

const HEBREW = /[א-ת]/;
const LATIN_OR_DIGIT = /[A-Za-z0-9]/;
const MIRROR: Record<string, string> = { '(': ')', ')': '(', '[': ']', ']': '[', '{': '}', '}': '{', '<': '>', '>': '<' };

/**
 * pdftotext's word boxes hold a Hebrew word's characters in visual (reversed) order: a word with Hebrew letters and no
 * Latin letters or digits is turned back, its brackets mirrored.
 */
function readingOrder(word: string): string {
  if (!HEBREW.test(word) || LATIN_OR_DIGIT.test(word)) return word;
  return [...word].reverse().map((c) => MIRROR[c] ?? c).join('');
}

const decode = (s: string) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&apos;/g, "'").replace(/&amp;/g, '&');
const attr = (tag: string, name: string) => Number(new RegExp(`\\b${name}="([\\d.]+)"`).exec(tag)?.[1] ?? 0);
const clamp = (n: number) => Math.min(1, Math.max(0, n));

/**
 * Parses `pdftotext -bbox-layout` output of one page into lines of words, as fractions of `size` (the page as shown:
 * on a rotated page the coordinates are rotated, though the <page> element keeps the unrotated size).
 */
function parseLines(xhtml: string, size: DocPage): Line[] {
  const { width: W, height: H } = size;
  const lines: Line[] = [];
  for (const m of xhtml.matchAll(/<line\b([^>]*)>([\s\S]*?)<\/line>/g)) {
    const words = [...m[2].matchAll(/<word\b[^>]*>([\s\S]*?)<\/word>/g)].map((w) => readingOrder(decode(w[1]).trim())).filter(Boolean);
    if (!words.length) continue;
    lines.push({ x0: clamp(attr(m[1], 'xMin') / W), y0: clamp(attr(m[1], 'yMin') / H), x1: clamp(attr(m[1], 'xMax') / W), y1: clamp(attr(m[1], 'yMax') / H), words });
  }
  return lines;
}

/** The page's lines of words (cached as JSON next to the images). */
export async function pageLines(pdf: string, dir: string, layer: Layer, page: number): Promise<Line[]> {
  const file = path.join(dir, `${baseName(pdf, layer, page)}.lines.json`);
  await cached(file, async (temp) => {
    const size = await checkPage(pdf, page);
    const xhtml = await run('pdftotext', ['-cropbox', '-bbox-layout', '-f', String(page), '-l', String(page), pdf, '-']);
    fs.writeFileSync(temp, JSON.stringify(parseLines(xhtml, size)));
  });
  return JSON.parse(fs.readFileSync(file, 'utf8')) as Line[];
}
