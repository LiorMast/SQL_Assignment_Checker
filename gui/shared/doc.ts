// The document view's data, shared by the server and the browser (no node: imports): the grader's marks on a
// submission's pages, where comments sit on the pages, and the SVG of ink and boxes (the page view and the export).
// Coordinates are fractions (0..1) of the page's width and height; pages are numbered from 1.

export type Layer = 'main' | 'tablet';

/**
 * A comment's place on a page (any comment number: the exercise's, the procedure's or a hand-added one). written: the
 * comment's text is written there in red (dropped from the comment bank), centred on (x, y), instead of a numbered pin.
 */
export interface PinMark { id: string; kind: 'pin'; page: number; x: number; y: number; no: number; written?: true }
/** A highlighted area, optionally tied to a comment. */
export interface BoxMark { id: string; kind: 'box'; page: number; x: number; y: number; w: number; h: number; no?: number }
/** points: flattened x,y,pressure triples (0..1 each), 4 decimals. width: stroke width as a fraction of the page width. */
export interface InkMark { id: string; kind: 'ink'; page: number; color: string; width: number; points: number[] }
export type Mark = PinMark | BoxMark | InkMark;

/** When the submission was sent to the tablet, and when (and which) copy came back. */
export interface TabletState { pushedAt: string; pulledAt?: string; sha256?: string }
/** manual-submissions/<ex>/annotations/<id>.json */
export interface MarksFile { version: 1; tablet?: TabletState; marks: Mark[] }

/** Where a comment sits on the page; found = its text was found there (else a margin slot). */
export interface Anchor { page: number; x: number; y: number; found: boolean }
/** A page's size in PDF points. */
export interface DocPage { page: number; width: number; height: number }

/** GET /api/exercises/:ex/submissions/:id/doc */
export interface DocInfo {
  /** main.pdf exists. */
  pdf: boolean;
  /** The layer shown first: the tablet copy once one was pulled. */
  layer: Layer;
  /** main.pdf's pages. */
  pages: DocPage[];
  /** The tablet copy's pages, when there is one. */
  tabletPages?: DocPage[];
  marks: Mark[];
  tablet?: TabletState;
  /** By comment number: where each AI suggestion and automatic comment sits. */
  anchors: Record<string, Anchor>;
}

/** GET /api/tablet: whether adb is installed and what it sees. */
export interface DeviceState {
  adb: boolean;
  state: 'none' | 'one' | 'unauthorized' | 'several';
  /** The connected tablet's model, when there is one. */
  model?: string;
}

export const MARK_ID = /^[a-z0-9]{8,32}$/;
export const INK_COLORS = ['#d9480f', '#1c7ed6', '#2b8a3e'] as const;
export const BOX_COLOR = '#f59f00';
/** A written comment (PinMark.written): its colour, and its font size as a fraction of the page's width. */
export const WRITTEN_COLOR = '#e03131';
export const WRITTEN_SIZE = 0.016;

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isFraction = (v: unknown) => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 1;
const isPositiveInt = (v: unknown) => typeof v === 'number' && Number.isInteger(v) && v >= 1;

/** What is wrong with a mark; undefined when it is valid. */
export function markProblem(value: unknown): string | undefined {
  if (!isObject(value)) return 'expected an object';
  const m = value;
  if (typeof m.id !== 'string' || !MARK_ID.test(m.id)) return 'id: 8–32 lowercase letters or digits';
  if (!isPositiveInt(m.page)) return 'page: a whole number from 1';
  if (m.kind === 'pin') {
    if (!isFraction(m.x) || !isFraction(m.y)) return 'x and y: fractions 0..1';
    if (!isPositiveInt(m.no)) return 'no: a comment number';
    if (m.written !== undefined && m.written !== true) return 'written: true or absent';
    return undefined;
  }
  if (m.kind === 'box') {
    if (![m.x, m.y, m.w, m.h].every(isFraction)) return 'x, y, w and h: fractions 0..1';
    if (m.no !== undefined && !isPositiveInt(m.no)) return 'no: a comment number';
    return undefined;
  }
  if (m.kind === 'ink') {
    if (!(INK_COLORS as readonly unknown[]).includes(m.color)) return `color: one of ${INK_COLORS.join(', ')}`;
    if (typeof m.width !== 'number' || !(m.width > 0 && m.width <= 0.05)) return 'width: a fraction of the page width, up to 0.05';
    const p = m.points;
    if (!Array.isArray(p) || p.length < 3 || p.length % 3 !== 0 || p.length > 30_000 || !p.every(isFraction)) return 'points: x,y,pressure triples of fractions';
    return undefined;
  }
  return 'kind: pin, box or ink';
}

const r = (n: number) => Math.round(n * 100) / 100;

/** SVG markup of a stroke in a W×H viewBox: round-capped segments, each as wide as width·W·(0.4 + its mean pressure). */
export function inkSvg(mark: InkMark, W: number, H: number): string {
  const p = mark.points;
  const lines: string[] = [];
  if (p.length === 3) {
    // A dot: one point, drawn as a zero-length segment (a round cap shows it).
    lines.push(`<line x1="${r(p[0] * W)}" y1="${r(p[1] * H)}" x2="${r(p[0] * W)}" y2="${r(p[1] * H)}" stroke-width="${r(mark.width * W * (0.4 + p[2]))}"/>`);
  }
  for (let i = 3; i < p.length; i += 3) {
    const width = mark.width * W * (0.4 + (p[i - 1] + p[i + 2]) / 2);
    lines.push(`<line x1="${r(p[i - 3] * W)}" y1="${r(p[i - 2] * H)}" x2="${r(p[i] * W)}" y2="${r(p[i + 1] * H)}" stroke-width="${r(width)}"/>`);
  }
  return `<g class="ink" data-id="${mark.id}" stroke="${mark.color}" stroke-linecap="round" fill="none">${lines.join('')}</g>`;
}

/** SVG markup of a highlight box in a W×H viewBox. */
export function boxSvg(mark: BoxMark, W: number, H: number): string {
  return `<rect class="box" data-id="${mark.id}" x="${r(mark.x * W)}" y="${r(mark.y * H)}" width="${r(mark.w * W)}" height="${r(mark.h * H)}" fill="${BOX_COLOR}" fill-opacity="0.18" stroke="${BOX_COLOR}" stroke-width="${r(W * 0.002)}"/>`;
}
