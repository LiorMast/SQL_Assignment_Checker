// What the document view (and the export) knows about a submission: its pages, which layer to show, the grader's
// marks, and where each AI suggestion and automatic comment sits on the pages.
import fs from 'node:fs';
import path from 'node:path';
import { exercises } from '../../exercises/registry';
import { loadExtract } from '../../grader/ai/extract';
import { loadFacts } from '../../grader/ai/facts';
import { loadReview } from '../../grader/ai/review';
import { tabletCopyFile, workDir } from '../../grader/paths';
import { readRawResults } from '../../grader/results';
import type { StudentResult } from '../../grader/types';
import type { Anchor, DocInfo, DocPage, FactCheck, Layer } from '../shared/doc';
import { evidenceSegments, placeAnchors, type AnchorRequest } from './anchors';
import { loadMarks } from './marks';
import { pageLines, pdfPages, renderDir, type Line } from './render';

/** The comments table's section → the extract's part of the document that section grades. */
const SECTION_PART: Record<string, string> = { erd: 'erd', nf: 'tables', constraints: 'constraints', ddl: 'ddl' };

export const mainPdf = (ex: string, id: string) => path.join(workDir(ex), id, 'main.pdf');

/** The file a layer shows: the tablet copy or main.pdf; undefined when it doesn't exist. */
export function layerPdf(ex: string, id: string, layer: Layer): string | undefined {
  const file = layer === 'tablet' ? tabletCopyFile(ex, id) : mainPdf(ex, id);
  return fs.existsSync(file) ? file : undefined;
}

/** The pages the student gets back: the tablet copy when one was pulled, else main.pdf. */
export function basePdf(ex: string, id: string): { file: string; layer: Layer } | undefined {
  const tablet = layerPdf(ex, id, 'tablet');
  if (tablet) return { file: tablet, layer: 'tablet' };
  const main = layerPdf(ex, id, 'main');
  return main ? { file: main, layer: 'main' } : undefined;
}

/** A PDF's pages, or undefined when poppler can't read it (prepare leaves a broken main.pdf in place when extraction failed). */
export async function readablePages(file: string): Promise<DocPage[] | undefined> {
  try {
    return await pdfPages(file);
  } catch {
    return undefined;
  }
}

/** The submission's automatic result (results.json), or undefined before the first grade run. */
export function automaticResult(ex: string, id: string): StudentResult | undefined {
  try {
    return readRawResults(ex)?.find((r) => r.id === id);
  } catch {
    return undefined;
  }
}

/**
 * Anchor requests: the automatic flags of a section by their detail on its pages; then each place of the AI's
 * suggestions by its quote and point, or a suggestion from before places by its evidence.
 */
function anchorRequests(ex: string, id: string, result: StudentResult | undefined): AnchorRequest[] {
  if (!result) return [];
  const extract = loadExtract(ex, id) as { sections?: { kind: string; pages: number[] }[] } | undefined;
  const partPages = (section: string) => (extract?.sections ?? []).filter((s) => s.kind === SECTION_PART[section]).flatMap((s) => s.pages);
  const flags = result.flags
    .filter((f) => f.section && SECTION_PART[f.section])
    .map((f): AnchorRequest => {
      const pages = partPages(f.section!);
      const text = f.detail ?? f.text;
      return { no: f.no, item: 0, segments: (pages.length ? pages : [1]).map((page) => ({ page, text })) };
    });
  const suggestions = (result.suggestions ?? []).flatMap((s): AnchorRequest[] =>
    s.places?.length
      ? s.places.map((p, item) => ({ no: s.no, item, segments: [{ page: p.page, text: p.quote ?? '' }], at: { x: p.x, y: p.y }, label: p.detail, facts: p.facts }))
      : [{ no: s.no, item: 0, segments: evidenceSegments(s.evidence, s.page) }],
  );
  return [...flags, ...suggestions];
}

async function anchorsFor(ex: string, id: string, pdf: string, pageCount: number): Promise<Record<string, Anchor[]>> {
  const requests = anchorRequests(ex, id, automaticResult(ex, id));
  const wanted = new Set(requests.flatMap((r) => r.segments.map((s) => s.page)).filter((p) => p >= 1 && p <= pageCount));
  const lines = new Map<number, Line[]>();
  for (const page of wanted) {
    try {
      lines.set(page, await pageLines(pdf, renderDir(ex, id), 'main', page));
    } catch {
      /* no words for that page: its comments go in the margin */
    }
  }
  return placeAnchors(requests, (page) => lines.get(page));
}

/** The fact sheet with what the submission's AI review found of each fact; undefined without a sheet or a checklist. */
function factChecks(ex: string, id: string): FactCheck[] | undefined {
  const sheet = loadFacts(ex);
  const review = loadReview(ex, id);
  const checklist = review?.ai ? (review.checklist ?? []) : [];
  if (!sheet || !checklist.length) return undefined;
  const found = new Map(checklist.map((c) => [c.fact, c]));
  return sheet.facts.flatMap((f) => {
    const c = found.get(f.id);
    return c ? [{ id: f.id, part: f.part, text: f.text, status: c.status, note: c.note, ...(c.page ? { page: c.page } : {}) }] : [];
  });
}

export async function docInfo(ex: string, id: string): Promise<DocInfo> {
  if (!exercises[ex]) throw new Error(`unknown exercise ${ex}`);
  const { marks, tablet } = loadMarks(ex, id);
  const main = layerPdf(ex, id, 'main');
  const pages = main && (await readablePages(main));
  if (!main || !pages) return { pdf: false, layer: 'main', pages: [], marks, ...(tablet ? { tablet } : {}), anchors: {} };
  const tabletFile = layerPdf(ex, id, 'tablet');
  const tabletPages = tabletFile ? await readablePages(tabletFile) : undefined;
  const facts = factChecks(ex, id);
  return {
    pdf: true,
    layer: tabletPages ? 'tablet' : 'main',
    pages,
    ...(tabletPages ? { tabletPages } : {}),
    marks,
    ...(tablet ? { tablet } : {}),
    anchors: await anchorsFor(ex, id, main, pages.length),
    ...(facts ? { facts } : {}),
  };
}
