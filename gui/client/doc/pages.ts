// The document view's pages: each page's image (rendered on the server), an SVG layer with the grader's ink and
// boxes, and the comment pins on top. Positions are fractions of the page, so zooming only changes the sheet's width.
import { approvedSuggestion, boxSvg, computedPins, inkSvg, rejectedItem, type DocInfo, type DocPage, type Layer, type Mark, type PinMark } from '../../shared/doc';
import { el } from '../dom';
import type { GroupView } from '../grades/model';

/**
 * A pin on the page: a comment's place. pending = an AI suggestion not decided yet; faded = its comment is no longer on
 * the group. written: the comment's text, shown written in red instead of the number (PinMark.written, or the place of
 * an approved AI suggestion).
 */
export interface PinView {
  no: number;
  page: number;
  x: number;
  y: number;
  state: 'pending' | 'flag' | 'faded';
  markId?: string;
  written?: string;
  /** The computed place's item (Anchor.item), kept on the pin when it is dragged. */
  item?: number;
  /** The item, when the comment has several (an AI suggestion's place). */
  label?: string;
  /** The fact sheet's facts the pin is about. */
  facts?: string[];
}

export interface PagesView {
  /** The scroll container. */
  element: HTMLElement;
  setDoc(exercise: string, id: string, info: DocInfo, layer: Layer): void;
  /** A message instead of the pages (no PDF, or loading failed). */
  setMessage(text: string): void;
  setPins(pins: PinView[]): void;
  setMarks(marks: Mark[]): void;
  /** The written comments' font size, a fraction of the page's width (DocSettings.textSize). */
  setTextSize(size: number): void;
  /**
   * Zooms the sheet to `z` (1 = it fits the container's width), keeping the point under (clientX, clientY) where it
   * is. Past SHARP_FROM the pages switch to their sharper images once the zoom has settled.
   */
  zoomAt(z: number, clientX: number, clientY: number): void;
  /** The page under a screen point, and the point as fractions of that page. */
  pageAt(clientX: number, clientY: number): { page: number; x: number; y: number } | undefined;
  /** A page's box on the screen. */
  pageBox(page: number): DOMRect | undefined;
  /** A page's layer for what is being drawn right now (viewBox 0 0 1 1, not touched by setMarks). */
  live(page: number): SVGSVGElement | undefined;
  /**
   * A canvas over the page for the pen stroke being drawn, sized to the page's box in device pixels. Made on first use.
   * A plain 2D context: a desynchronized one showed its transparent pixels black on the tablet (the page went black).
   */
  inkCanvas(page: number): CanvasRenderingContext2D | undefined;
  /** Blanks the page's ink canvas. */
  clearInk(page: number): void;
  /** The ink stroke within `tolerance` px of a screen point (the nearest), else a box containing it. */
  markAt(clientX: number, clientY: number, tolerance: number): string | undefined;
  /** The pin a pin button shows. */
  pinOf(button: Element): PinView | undefined;
  onPinTap?: (pin: PinView, at: DOMRect) => void;
}

/**
 * The pins to show: the stored pins, plus the computed place of each current comment and pending AI suggestion without
 * one. Rejected suggestions show none, and neither do the rejected items of a suggestion; an accepted item of one still
 * pending shows as a comment. An approved suggestion's places are written in red.
 */
export function pinsFor(g: GroupView, info: DocInfo, marks: Mark[], textOf: (no: number) => string): PinView[] {
  const flags = new Set(g.r.flags.map((f) => f.no));
  const pending = new Map(g.suggestions.filter((s) => s.status === 'pending').map((s) => [s.no, s]));
  const stateOf = (no: number, item?: number): PinView['state'] | undefined => {
    if (rejectedItem(g.suggestions, no, item)) return undefined;
    if (flags.has(no)) return 'flag';
    const s = pending.get(no);
    if (!s) return undefined;
    return item !== undefined && s.items?.[item] === 'accepted' ? 'flag' : 'pending';
  };
  const pins: PinView[] = [];
  const stored = marks.filter((m): m is PinMark => m.kind === 'pin');
  // A pin dragged from a computed place keeps that place's label and facts.
  const anchorOf = (m: PinMark) => (m.item === undefined ? undefined : info.anchors[m.no]?.find((a) => a.item === m.item));
  for (const m of stored) {
    const a = anchorOf(m);
    const state = stateOf(m.no, m.item) ?? 'faded';
    pins.push({
      no: m.no,
      page: m.page,
      x: m.x,
      y: m.y,
      state,
      markId: m.id,
      ...(m.written || (state === 'flag' && approvedSuggestion(g.suggestions, m.no, m.item)) ? { written: textOf(m.no) } : {}),
      ...(m.item !== undefined ? { item: m.item } : {}),
      ...(a?.label ? { label: a.label } : {}),
      ...(a?.facts ? { facts: a.facts } : {}),
    });
  }
  for (const a of computedPins(info.anchors, stored, (no, item) => stateOf(no, item) !== undefined)) {
    const state = stateOf(a.no, a.item)!;
    const written = state === 'flag' && approvedSuggestion(g.suggestions, a.no, a.item);
    pins.push({ no: a.no, page: a.page, x: a.x, y: a.y, state, item: a.item, ...(written ? { written: textOf(a.no) } : {}), ...(a.label ? { label: a.label } : {}), ...(a.facts ? { facts: a.facts } : {}) });
  }
  return pins;
}

/** Zoom above which the pages show their 400-dpi images (`@2x`), for reading small text. */
export const SHARP_FROM = 2;
/** ms the zoom must stay still before the images switch. */
const SHARP_SETTLE = 300;

export function createPagesView(): PagesView {
  const sheet = el('div', { class: 'doc-sheet' });
  const element = el('div', { class: 'doc-pages', tabindex: '-1' }, sheet);
  let pageNodes: { page: DocPage; node: HTMLElement; svg: SVGSVGElement; live: SVGSVGElement; pins: HTMLElement; ink?: HTMLCanvasElement }[] = [];
  let shown: Mark[] = [];
  const pinOf = new WeakMap<Element, PinView>();
  const svg = (cls: string, viewBox: string) => {
    const node = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    node.setAttribute('class', cls);
    node.setAttribute('viewBox', viewBox);
    node.setAttribute('preserveAspectRatio', 'none');
    return node;
  };
  const nodeOf = (page: number) => pageNodes.find((p) => p.page.page === page);
  /** The shown document's page image address, without the page's file name. */
  let base = '';
  let sharp = false;
  let settle: ReturnType<typeof setTimeout> | undefined;
  const src = (page: number) => `${base}/${page}${sharp ? '@2x' : ''}.png`;

  const view: PagesView = {
    element,
    setDoc(exercise, id, info, layer) {
      const pages = (layer === 'tablet' ? info.tabletPages : info.pages) ?? [];
      base = `/api/exercises/${encodeURIComponent(exercise)}/submissions/${encodeURIComponent(id)}/pages/${layer}`;
      pageNodes = pages.map((page) => {
        const overlay = svg('doc-overlay', `0 0 ${page.width} ${page.height}`);
        const live = svg('doc-live', '0 0 1 1');
        const pins = el('div', { class: 'doc-pins' });
        const node = el(
          'div',
          { class: 'doc-page', 'data-page': String(page.page), style: `aspect-ratio: ${page.width} / ${page.height}` },
          el('img', { src: src(page.page), alt: `עמוד ${page.page}`, loading: page.page <= 2 ? 'eager' : 'lazy', draggable: 'false' }),
          overlay,
          live,
          pins,
        );
        return { page, node, svg: overlay, live, pins };
      });
      sheet.replaceChildren(...pageNodes.map((p) => p.node));
      element.scrollTop = 0;
    },
    setMessage(text) {
      pageNodes = [];
      sheet.replaceChildren(el('p', { class: 'placeholder doc-message' }, text));
    },
    setTextSize(size) {
      sheet.style.setProperty('--written-size', String(size));
    },
    setMarks(marks) {
      shown = marks;
      for (const p of pageNodes) {
        const { width: W, height: H } = p.page;
        // Only numbers and ids from validated marks go into this markup.
        p.svg.innerHTML = marks
          .filter((m) => m.page === p.page.page)
          .map((m) => (m.kind === 'ink' ? inkSvg(m, W, H) : m.kind === 'box' ? boxSvg(m, W, H) : ''))
          .join('');
      }
    },
    setPins(pins) {
      for (const p of pageNodes) {
        p.pins.replaceChildren(
          ...pins
            .filter((pin) => pin.page === p.page.page)
            .map((pin) => {
              const written = pin.written !== undefined;
              const button = el(
                'button',
                {
                  class: `pin ${written ? 'written' : ''} ${pin.state === 'flag' ? '' : pin.state}`.replace(/\s+/g, ' ').trim(),
                  type: 'button',
                  'data-no': String(pin.no),
                  ...(pin.markId ? { 'data-mark': pin.markId } : {}),
                  // A written comment's size follows the page's width (--written-size, in cqw of .doc-pins), as in the export.
                  style: `left: ${pin.x * 100}%; top: ${pin.y * 100}%`,
                  'aria-label': `הערה ${pin.no}${pin.state === 'pending' ? ' (הצעת AI)' : ''}`,
                  ...(written ? { dir: 'auto' } : {}),
                },
                written ? pin.written : String(pin.no),
                pin.state === 'pending' ? el('span', { class: 'pin-ai' }, 'AI') : null,
              );
              button.addEventListener('click', () => view.onPinTap?.(pin, button.getBoundingClientRect()));
              pinOf.set(button, pin);
              return button;
            }),
        );
      }
    },
    zoomAt(z, clientX, clientY) {
      const before = sheet.getBoundingClientRect();
      const fx = (clientX - before.left) / (before.width || 1);
      const fy = (clientY - before.top) / (before.height || 1);
      sheet.style.width = `${Math.round(z * 1000) / 10}%`;
      const after = sheet.getBoundingClientRect();
      element.scrollLeft += after.left + fx * after.width - clientX;
      element.scrollTop += after.top + fy * after.height - clientY;
      clearTimeout(settle);
      settle = setTimeout(() => {
        if (sharp === z > SHARP_FROM) return;
        sharp = z > SHARP_FROM;
        for (const p of pageNodes) p.node.querySelector('img')!.src = src(p.page.page);
      }, SHARP_SETTLE);
    },
    pageAt(clientX, clientY) {
      for (const p of pageNodes) {
        const r = p.node.getBoundingClientRect();
        if (clientX >= r.left && clientX <= r.right && clientY >= r.top && clientY <= r.bottom) {
          return { page: p.page.page, x: (clientX - r.left) / r.width, y: (clientY - r.top) / r.height };
        }
      }
      return undefined;
    },
    pageBox: (page) => nodeOf(page)?.node.getBoundingClientRect(),
    live: (page) => nodeOf(page)?.live,
    inkCanvas(page) {
      const p = nodeOf(page);
      if (!p) return undefined;
      if (!p.ink) {
        p.ink = document.createElement('canvas');
        p.ink.className = 'doc-ink';
        p.node.insertBefore(p.ink, p.pins);
      }
      const r = p.node.getBoundingClientRect();
      const dpr = window.devicePixelRatio || 1;
      const width = Math.round(r.width * dpr);
      const height = Math.round(r.height * dpr);
      if (p.ink.width !== width || p.ink.height !== height) {
        p.ink.width = width;
        p.ink.height = height;
      }
      return p.ink.getContext('2d') ?? undefined;
    },
    clearInk(page) {
      const canvas = nodeOf(page)?.ink;
      canvas?.getContext('2d')?.clearRect(0, 0, canvas.width, canvas.height);
    },
    markAt(clientX, clientY, tolerance) {
      const hit = view.pageAt(clientX, clientY);
      const r = hit && view.pageBox(hit.page);
      if (!hit || !r) return undefined;
      const px = hit.x * r.width;
      const py = hit.y * r.height;
      let nearest: string | undefined;
      let best = tolerance;
      for (const m of shown) {
        if (m.page !== hit.page || m.kind !== 'ink') continue;
        const p = m.points;
        for (let i = 0; i < p.length; i += 3) {
          const j = Math.max(0, i - 3);
          const d = segmentDistance(px, py, p[j] * r.width, p[j + 1] * r.height, p[i] * r.width, p[i + 1] * r.height);
          if (d <= best) {
            best = d;
            nearest = m.id;
          }
        }
      }
      return nearest ?? shown.find((m) => m.page === hit.page && m.kind === 'box' && hit.x >= m.x && hit.x <= m.x + m.w && hit.y >= m.y && hit.y <= m.y + m.h)?.id;
    },
    pinOf: (button) => pinOf.get(button),
  };
  return view;
}

/** The distance from (px, py) to the segment (ax, ay)–(bx, by). */
function segmentDistance(px: number, py: number, ax: number, ay: number, bx: number, by: number): number {
  const dx = bx - ax;
  const dy = by - ay;
  const t = dx || dy ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy))) : 0;
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}
