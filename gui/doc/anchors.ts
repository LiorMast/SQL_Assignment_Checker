// Where a comment sits on a submission's page: each place of an AI suggestion by its quote, else at the AI's point; an
// older suggestion by its evidence (a quote, with the page it names); an automatic comment by its detail on its
// section's pages. The text is looked up in the page's word boxes; poppler gives a Hebrew line's words in visual order,
// so a match is a bag of words, not a phrase. No match and no point puts it in the margin.
import type { Anchor } from '../shared/doc';
import type { Line } from './render';

/**
 * One item of a comment to place: its text on pages (the first found wins), else `at` (the AI's point on the first
 * segment's page), else a margin slot. item: its index among the comment's items; label and facts go on the anchor.
 */
export interface AnchorRequest {
  no: number;
  item: number;
  segments: { page: number; text: string }[];
  at?: { x: number; y: number };
  label?: string;
  facts?: string[];
}

/** "עמ' 4:" (also "בעמ' 4"): a page reference inside the AI's evidence. */
const PAGE_MARKER = /[בלמו]?עמ['׳]?\s*(\d+)\s*:?/g;

/**
 * The evidence split by its page references ("עמ' 2: a. עמ' 4: b" → page 2 "a.", page 4 "b") and by "; " (the review
 * joins a repeated comment's evidence with it). Text before any reference gets `page` (else page 1).
 */
export function evidenceSegments(evidence: string, page: number | undefined): { page: number; text: string }[] {
  const parts: { page: number; text: string }[] = [];
  let current = page ?? 1;
  let from = 0;
  const push = (text: string) => {
    for (const piece of text.split(/;\s/)) {
      const t = piece.trim().replace(/[.;]$/, '').trim();
      if (t) parts.push({ page: current, text: t });
    }
  };
  for (const m of evidence.matchAll(PAGE_MARKER)) {
    push(evidence.slice(from, m.index));
    current = Number(m[1]);
    from = m.index! + m[0].length;
  }
  push(evidence.slice(from));
  return parts.length ? parts : [{ page: current, text: '' }];
}

/** Lower-cased runs of letters and digits, quotes inside a word removed (מ"ז → מז), at least 2 characters. */
export function tokens(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/(?<=\p{L})["'׳״](?=\p{L})/gu, '')
    .split(/[^\p{L}\p{N}]+/u)
    .filter((t) => t.length >= 2);
}

const MARGIN_X = 0.97;
const marginY = (k: number) => Math.round((0.05 + 0.07 * k) * 100) / 100;
const MAX_WINDOW = 3;

/** The window of 1–3 consecutive lines holding the most of `wanted` (fewer lines, then the earliest, on a tie). */
function bestWindow(lines: Line[], wanted: Set<string>): { score: number; line: Line } | undefined {
  const lineTokens = lines.map((l) => new Set(l.words.flatMap(tokens)));
  let best: { score: number; size: number; line: Line } | undefined;
  for (let size = 1; size <= MAX_WINDOW; size++) {
    for (let i = 0; i + size <= lines.length; i++) {
      const seen = new Set<string>();
      for (let j = i; j < i + size; j++) for (const t of lineTokens[j]) if (wanted.has(t)) seen.add(t);
      if (!best || seen.size > best.score) {
        const first = lines.slice(i, i + size).find((_, j) => [...lineTokens[i + j]].some((t) => wanted.has(t)));
        if (first) best = { score: seen.size, size, line: first };
      }
    }
  }
  return best;
}

function matchOn(lines: Line[] | undefined, text: string): Line | undefined {
  if (!lines?.length) return undefined;
  const wanted = new Set(tokens(text));
  const best = bestWindow(lines, wanted);
  if (!best) return undefined;
  return best.score >= 2 && best.score >= 0.5 * Math.min(wanted.size, 6) ? best.line : undefined;
}

/** For each request: its first segment found on its page; else its point; else the next free margin slot on its first segment's page. */
export function placeAnchors(requests: AnchorRequest[], linesOf: (page: number) => Line[] | undefined): Record<string, Anchor[]> {
  const anchors: Record<string, Anchor[]> = {};
  const marginUsed = new Map<number, number>();
  for (const r of requests) {
    const extra = { item: r.item, ...(r.label ? { label: r.label } : {}), ...(r.facts?.length ? { facts: r.facts } : {}) };
    const page = r.segments[0]?.page ?? 1;
    let anchor: Anchor | undefined;
    for (const s of r.segments) {
      const hit = matchOn(linesOf(s.page), s.text);
      if (hit) {
        anchor = { page: s.page, x: Math.min(MARGIN_X, Math.round((hit.x1 + 0.01) * 10000) / 10000), y: hit.y0, found: true, ...extra };
        break;
      }
    }
    if (!anchor && r.at) anchor = { page, x: Math.min(MARGIN_X, r.at.x), y: r.at.y, found: false, ...extra };
    if (!anchor) {
      const k = marginUsed.get(page) ?? 0;
      marginUsed.set(page, k + 1);
      anchor = { page, x: MARGIN_X, y: marginY(k), found: false, ...extra };
    }
    (anchors[String(r.no)] ??= []).push(anchor);
  }
  return anchors;
}
