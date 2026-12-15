// The document view's data, shared by the server and the browser (no node: imports): the grader's marks on a
// submission's pages, where comments sit on the pages, and the SVG of ink and boxes (the page view and the export).
// Coordinates are fractions (0..1) of the page's width and height; pages are numbered from 1.

export type Layer = 'main' | 'tablet';

/**
 * A comment's place on a page (any comment number: the exercise's, the procedure's or a hand-added one). written: the
 * comment's text is written there in red (dropped from the comment bank), centred on (x, y), instead of a numbered pin.
 * deducts: writing it deducted the comment (added it to the group, or once more), so deleting it gives the points back.
 * item: the computed place this pin was dragged from (Anchor.item), which it replaces; without it the pin replaces
 * every computed place of its comment.
 */
export interface PinMark { id: string; kind: 'pin'; page: number; x: number; y: number; no: number; written?: true; deducts?: true; item?: number }
/** A highlighted area, optionally tied to a comment. */
export interface BoxMark { id: string; kind: 'box'; page: number; x: number; y: number; w: number; h: number; no?: number }
/** points: flattened x,y,pressure triples (0..1 each), 4 decimals. width: stroke width as a fraction of the page width. */
export interface InkMark { id: string; kind: 'ink'; page: number; color: string; width: number; points: number[] }
export type Mark = PinMark | BoxMark | InkMark;

/** When the submission was sent to the tablet, and when (and which) copy came back. */
export interface TabletState { pushedAt: string; pulledAt?: string; sha256?: string }
/** manual-submissions/<ex>/annotations/<id>.json */
export interface MarksFile { version: 1; tablet?: TabletState; marks: Mark[] }

/**
 * Where an item of a comment sits on the page (a comment has one item, an AI suggestion one per place). found = its
 * text was found there, else the AI's point or a margin slot. label: the item (Hebrew); facts: the fact sheet's ids.
 */
export interface Anchor { page: number; x: number; y: number; found: boolean; item: number; label?: string; facts?: string[] }

/** What the review found of one fact of the exercise's fact sheet. */
export interface FactCheck {
  id: string;
  /** The exercise's section the fact belongs to, and its title (the checklist is grouped by them). */
  part: string;
  partTitle: string;
  text: string;
  status: 'done' | 'missing' | 'wrong' | 'unclear';
  note: string;
  page?: number;
}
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
  /** By comment number: where each item of each AI suggestion and automatic comment sits. */
  anchors: Record<string, Anchor[]>;
  /** The fact sheet as the AI review found it in this submission; absent without a sheet or a review. */
  facts?: FactCheck[];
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
/**
 * A written comment (PinMark.written, or an approved AI suggestion's place): its colour, and its font size as a
 * fraction of the page's width. The size is one setting of the exercise (DocSettings), from these steps.
 */
export const WRITTEN_COLOR = '#e03131';
export const WRITTEN_SIZE = 0.016;
export const WRITTEN_SIZES = [0.008, 0.01, 0.012, 0.014, 0.016, 0.019, 0.022, 0.026, 0.03, 0.036] as const;

/** The document view's settings of an exercise, the same on every device and in the export. */
export interface DocSettings {
  /** The written comments' font size, a fraction of the page's width. */
  textSize: number;
}
export const DEFAULT_DOC_SETTINGS: DocSettings = { textSize: WRITTEN_SIZE };
export const isTextSize = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= WRITTEN_SIZES[0] && v <= WRITTEN_SIZES[WRITTEN_SIZES.length - 1];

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
    if (m.deducts !== undefined && m.deducts !== true) return 'deducts: true or absent';
    if (m.item !== undefined && !(typeof m.item === 'number' && Number.isInteger(m.item) && m.item >= 0)) return 'item: a whole number from 0, or absent';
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

/** The grader rejected item `item` of the AI suggestion `no` (an item of a suggestion with several, decided alone). */
export const rejectedItem = (suggestions: { no: number; items?: string[] }[] | undefined, no: number, item: number | undefined): boolean =>
  item !== undefined && suggestions?.find((s) => s.no === no)?.items?.[item] === 'rejected';

/**
 * The grader approved the AI suggestion `no`, or this item of it (`item`, a place). Its places are written on the page
 * in red, as a comment from the bank is.
 */
export function approvedSuggestion(suggestions: { no: number; status?: string; items?: string[] }[] | undefined, no: number, item: number | undefined): boolean {
  const s = suggestions?.find((x) => x.no === no);
  return !!s && (s.status === 'accepted' || (item !== undefined && s.items?.[item] === 'accepted'));
}

/**
 * The computed places still to show: each item of each anchored comment that `show` keeps, unless a stored pin
 * replaces it (a pin with the item's number, or a pin of the comment without one).
 */
export function computedPins(anchors: Record<string, Anchor[]>, stored: PinMark[], show: (no: number, item: number) => boolean): (Anchor & { no: number })[] {
  return Object.entries(anchors).flatMap(([key, items]) => {
    const no = Number(key);
    const pins = stored.filter((m) => m.no === no);
    if (pins.some((m) => m.item === undefined)) return [];
    return items.filter((a) => show(no, a.item) && !pins.some((m) => m.item === a.item)).map((a) => ({ no, ...a }));
  });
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
