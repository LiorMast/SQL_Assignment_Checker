// The annotated PDF the student gets back: each page of the submission (the tablet copy once one was pulled) with
// the grader's ink and boxes and the group's current comments pinned with their text (or written there in red, when
// dropped from the comment bank), then a page with the feedback.
// Only what the student may see goes in: never pending or rejected AI suggestions, review reasons or grader notes.
// Playwright's Chromium (already installed for the tests) prints the HTML.
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { exercises } from '../../exercises/registry';
import { applyEdits, loadEdits } from '../../grader/edits';
import { feedbackText } from '../../grader/grade';
import { escapeHtml } from '../../grader/output';
import { resultsDir } from '../../grader/paths';
import { readRawResults } from '../../grader/results';
import type { StudentResult } from '../../grader/types';
import { HttpError } from '../http';
import { approvedSuggestion, boxSvg, computedPins, inkSvg, rejectedItem, WRITTEN_COLOR, WRITTEN_SIZE, type DocInfo, type DocPage, type PinMark } from '../shared/doc';
import { basePdf, docInfo } from './doc-info';
import { renderDir, renderPage } from './render';
import { loadDocSettings } from './settings';

export interface ExportInput {
  title: string;
  /** The group's result with the hand edits applied. */
  result: StudentResult;
  /** `layer` says which pages the images are of. */
  info: DocInfo;
  /** The pages' PNG files, in order (next to the HTML when it is printed). */
  images: string[];
  /** The written comments' font size, a fraction of the page's width (DocSettings); WRITTEN_SIZE by default. */
  textSize?: number;
}

const pct = (n: number) => `${Math.round(n * 10_000) / 100}%`;

const STYLE = `
@page { margin: 0 }
html, body { margin: 0; padding: 0; }
body { font-family: 'Noto Sans Hebrew', 'Noto Sans', 'DejaVu Sans', Arial, sans-serif; }
section { position: relative; overflow: hidden; break-after: page; }
section > img, section > svg { position: absolute; inset: 0; width: 100%; height: 100%; }
.pin { position: absolute; width: 16pt; height: 16pt; margin: -8pt 0 0 -8pt; border-radius: 8pt; background: #e03131; color: #fff;
  font: bold 8pt/16pt sans-serif; text-align: center; }
.callout { position: absolute; max-width: 35%; transform: translateY(-50%); background: #fff5f5; border: 0.75pt solid #e03131;
  border-radius: 3pt; padding: 2pt 4pt; font-size: 8pt; line-height: 1.35; color: #a51111; }
.written { position: absolute; transform: translate(-50%, -50%); width: max-content; max-width: 40%; color: ${WRITTEN_COLOR};
  font-weight: 600; line-height: 1.3; }
section.feedback { overflow: visible; break-after: auto; padding: 40pt 48pt; box-sizing: border-box; }
.feedback pre { margin: 0; white-space: pre-wrap; font-family: inherit; font-size: 11pt; line-height: 1.6; }
`;

/** The HTML Chromium prints. Pure. */
export function exportHtml(input: ExportInput): string {
  const { result, info } = input;
  const textSize = input.textSize ?? WRITTEN_SIZE;
  const pages: DocPage[] = (info.layer === 'tablet' ? info.tabletPages : info.pages) ?? [];
  const current = new Map(result.flags.map((f) => [f.no, f]));
  // A current comment's stored pins, else its computed place; never an item of a suggestion the grader rejected.
  const shown = (no: number, item: number | undefined) => current.has(no) && !rejectedItem(result.suggestions, no, item);
  const stored = info.marks.filter((m): m is PinMark => m.kind === 'pin' && shown(m.no, m.item));
  // An approved AI suggestion's places are written in red, as a comment from the bank is.
  const pins: { no: number; page: number; x: number; y: number; written?: boolean }[] = [
    ...stored.map(({ no, page, x, y, written, item }) => ({ no, page, x, y, written: written || approvedSuggestion(result.suggestions, no, item) })),
    ...computedPins(info.anchors, stored, shown).map(({ no, page, x, y, item }) => ({ no, page, x, y, written: approvedSuggestion(result.suggestions, no, item) })),
  ];
  const sizes = [...new Set(pages.map((p) => `${p.width}pt ${p.height}pt`))];
  const sizeClass = (p: DocPage) => `s${sizes.indexOf(`${p.width}pt ${p.height}pt`)}`;

  const sections = pages.map((p, i) => {
    const marks = info.marks.filter((m) => m.page === p.page);
    const svg = marks
      .map((m) => (m.kind === 'ink' ? inkSvg(m, p.width, p.height) : m.kind === 'box' && (m.no === undefined || current.has(m.no)) ? boxSvg(m, p.width, p.height) : ''))
      .join('');
    const badges = pins
      .filter((pin) => pin.page === p.page)
      .map((pin) => {
        const f = current.get(pin.no)!;
        if (pin.written) {
          return `<div class="written" dir="auto" style="left: ${pct(pin.x)}; top: ${pct(pin.y)}; font-size: ${Math.round(p.width * textSize * 100) / 100}pt">${escapeHtml(f.text)}</div>`;
        }
        // The callout opens toward the page's middle, so it stays on the page.
        const side = pin.x > 0.5 ? `right: calc(${pct(1 - pin.x)} + 10pt)` : `left: calc(${pct(pin.x)} + 10pt)`;
        return (
          `<div class="pin" style="left: ${pct(pin.x)}; top: ${pct(pin.y)}">${pin.no}</div>` +
          `<div class="callout" dir="rtl" style="${side}; top: ${pct(pin.y)}">(${pin.no}) ${escapeHtml(f.text)}</div>`
        );
      })
      .join('');
    const image = input.images[i] ? `<img src="${escapeHtml(path.basename(input.images[i]))}" alt="">` : '';
    return `<section class="${sizeClass(p)}" style="width: ${p.width}pt; height: ${p.height}pt">${image}<svg viewBox="0 0 ${p.width} ${p.height}" preserveAspectRatio="none">${svg}</svg>${badges}</section>`;
  });
  const first = pages[0] ?? { page: 1, width: 595, height: 842 };
  sections.push(`<section class="feedback ${pages.length ? sizeClass(first) : ''}" style="width: ${first.width}pt; min-height: ${first.height}pt"><pre dir="rtl">${escapeHtml(feedbackText(input.title, result))}</pre></section>`);

  // Each page size is a named page; the default is the first page's size.
  const pageRules = [`@page { size: ${first.width}pt ${first.height}pt }`, ...sizes.map((s, i) => `@page s${i} { size: ${s} } section.s${i} { page: s${i} }`)];
  return `<!DOCTYPE html>
<html lang="he" dir="rtl"><head><meta charset="utf-8"><title>${escapeHtml(input.title)}</title>
<style>${STYLE}${pageRules.join('\n')}</style></head>
<body>${sections.join('\n')}</body></html>
`;
}

/** A group name as a file name. */
const fileName = (name: string) => name.replace(/[^\p{L}\p{N}_-]+/gu, '_').slice(0, 80) || 'submission';

/** The group's annotated PDF, under results/<ex>/annotated/<group>.pdf; its path. */
export async function exportAnnotated(ex: string, id: string): Promise<string> {
  const exercise = exercises[ex];
  const result = applyEdits(readRawResults(ex) ?? [], exercise.comments, loadEdits(ex)).results.find((r) => r.id === id);
  if (!result) throw new HttpError(404, 'אין תוצאה להגשה זו (יש להריץ בדיקה)');
  const base = basePdf(ex, id);
  const doc = await docInfo(ex, id);
  if (!base || !doc.pdf || (base.layer === 'tablet' && !doc.tabletPages)) throw new HttpError(404, 'אין קובץ PDF להגשה זו');
  const info = { ...doc, layer: base.layer };
  const pages = (base.layer === 'tablet' ? info.tabletPages : info.pages) ?? [];
  const dir = renderDir(ex, id);
  const images: string[] = [];
  for (const p of pages) images.push(await renderPage(base.file, dir, base.layer, p.page));

  const unique = `${process.pid}-${Date.now()}`;
  const html = path.join(dir, `export-${unique}.html`);
  const out = path.join(resultsDir(ex), 'annotated', `${fileName(result.group ?? result.id)}.pdf`);
  const temp = `${out}.${unique}.tmp`;
  fs.writeFileSync(html, exportHtml({ title: exercise.title, result, info, images, textSize: loadDocSettings(ex).textSize }));
  fs.mkdirSync(path.dirname(out), { recursive: true });
  const { chromium } = await import('@playwright/test');
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ javaScriptEnabled: false });
    await page.goto(pathToFileURL(html).href, { waitUntil: 'load' });
    await page.pdf({ path: temp, preferCSSPageSize: true, printBackground: true });
    fs.renameSync(temp, out);
  } finally {
    await browser.close();
    fs.rmSync(html, { force: true });
    fs.rmSync(temp, { force: true });
  }
  return out;
}
