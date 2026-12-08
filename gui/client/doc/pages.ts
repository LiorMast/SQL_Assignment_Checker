// The document view's pages: each page's image (rendered on the server), an SVG layer with the grader's ink and
// boxes, and the comment pins on top. Positions are fractions of the page, so zooming only changes the sheet's width.
import { boxSvg, inkSvg, type DocInfo, type DocPage, type Layer, type Mark } from '../../shared/doc';
import { el } from '../dom';
import type { GroupView } from '../grades/model';

/** A pin on the page: a comment's place. pending = an AI suggestion not decided yet; faded = its comment is no longer on the group. */
export interface PinView { no: number; page: number; x: number; y: number; state: 'pending' | 'flag' | 'faded'; markId?: string }

export interface PagesView {
  /** The scroll container. */
  element: HTMLElement;
  setDoc(exercise: string, id: string, info: DocInfo, layer: Layer): void;
  /** A message instead of the pages (no PDF, or loading failed). */
  setMessage(text: string): void;
  setPins(pins: PinView[]): void;
  setMarks(marks: Mark[]): void;
  /** 1 = the sheet fits the container's width. */
  setZoom(z: number): void;
  /** The page under a screen point, and the point as fractions of that page. */
  pageAt(clientX: number, clientY: number): { page: number; x: number; y: number } | undefined;
  onPinTap?: (pin: PinView, at: DOMRect) => void;
}

/** The pins to show: the stored pins, plus the computed place of each current comment and pending AI suggestion without one. Rejected suggestions show none. */
export function pinsFor(g: GroupView, info: DocInfo, marks: Mark[]): PinView[] {
  const flags = new Set(g.r.flags.map((f) => f.no));
  const pending = new Set(g.suggestions.filter((s) => s.status === 'pending').map((s) => s.no));
  const stateOf = (no: number): PinView['state'] | undefined => (flags.has(no) ? 'flag' : pending.has(no) ? 'pending' : undefined);
  const pins: PinView[] = [];
  const placed = new Set<number>();
  for (const m of marks) {
    if (m.kind !== 'pin') continue;
    placed.add(m.no);
    pins.push({ no: m.no, page: m.page, x: m.x, y: m.y, state: stateOf(m.no) ?? 'faded', markId: m.id });
  }
  for (const [key, a] of Object.entries(info.anchors)) {
    const no = Number(key);
    const state = stateOf(no);
    if (state && !placed.has(no)) pins.push({ no, page: a.page, x: a.x, y: a.y, state });
  }
  return pins;
}

export function createPagesView(): PagesView {
  const sheet = el('div', { class: 'doc-sheet' });
  const element = el('div', { class: 'doc-pages', tabindex: '-1' }, sheet);
  let pageNodes: { page: DocPage; node: HTMLElement; svg: SVGSVGElement; pins: HTMLElement }[] = [];

  const view: PagesView = {
    element,
    setDoc(exercise, id, info, layer) {
      const pages = (layer === 'tablet' ? info.tabletPages : info.pages) ?? [];
      const base = `/api/exercises/${encodeURIComponent(exercise)}/submissions/${encodeURIComponent(id)}/pages/${layer}`;
      pageNodes = pages.map((page) => {
        const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
        svg.setAttribute('class', 'doc-overlay');
        svg.setAttribute('viewBox', `0 0 ${page.width} ${page.height}`);
        svg.setAttribute('preserveAspectRatio', 'none');
        const pins = el('div', { class: 'doc-pins' });
        const node = el(
          'div',
          { class: 'doc-page', 'data-page': String(page.page), style: `aspect-ratio: ${page.width} / ${page.height}` },
          el('img', { src: `${base}/${page.page}.png`, alt: `עמוד ${page.page}`, loading: page.page <= 2 ? 'eager' : 'lazy', draggable: 'false' }),
          svg,
          pins,
        );
        return { page, node, svg, pins };
      });
      sheet.replaceChildren(...pageNodes.map((p) => p.node));
      element.scrollTop = 0;
    },
    setMessage(text) {
      pageNodes = [];
      sheet.replaceChildren(el('p', { class: 'placeholder doc-message' }, text));
    },
    setMarks(marks) {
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
              const button = el(
                'button',
                {
                  class: `pin ${pin.state === 'flag' ? '' : pin.state}`.trim(),
                  type: 'button',
                  'data-no': String(pin.no),
                  ...(pin.markId ? { 'data-mark': pin.markId } : {}),
                  style: `left: ${pin.x * 100}%; top: ${pin.y * 100}%`,
                  'aria-label': `הערה ${pin.no}${pin.state === 'pending' ? ' (הצעת AI)' : ''}`,
                },
                String(pin.no),
                pin.state === 'pending' ? el('span', { class: 'pin-ai' }, 'AI') : null,
              );
              button.addEventListener('click', () => view.onPinTap?.(pin, button.getBoundingClientRect()));
              return button;
            }),
        );
      }
    },
    setZoom(z) {
      sheet.style.width = `${Math.round(z * 100)}%`;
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
  };
  return view;
}
