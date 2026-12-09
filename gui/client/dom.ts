/** DOM helpers for the app's pages (ported from the standalone grades viewer). Browser only: no `node:` imports. */

/** The element with this id; throws when the page has none. */
export function $<T extends HTMLElement = HTMLElement>(id: string): T {
  const node = document.getElementById(id);
  if (!node) throw new Error(`#${id} not found`);
  return node as T;
}

export type Child = Node | string | number | null | undefined | false | Child[];

/** Attributes: `class`, `value`, `on<event>` listeners, `true` for an empty attribute; null/undefined/false are skipped. */
export type Attrs = Record<string, unknown>;

export function el<K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Attrs = {}, ...children: Child[]): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (value === null || value === undefined || value === false) continue;
    if (key === 'class') node.className = String(value);
    else if (key.startsWith('on') && typeof value === 'function') node.addEventListener(key.slice(2), value as EventListener);
    else if (key === 'value' && 'value' in node) (node as HTMLInputElement).value = String(value);
    else node.setAttribute(key, value === true ? '' : String(value));
  }
  node.append(...flatten(children));
  return node;
}

function flatten(children: Child[]): (Node | string)[] {
  const out: (Node | string)[] = [];
  for (const child of children) {
    if (child === null || child === undefined || child === false) continue;
    if (Array.isArray(child)) out.push(...flatten(child));
    else out.push(typeof child === 'number' ? String(child) : child);
  }
  return out;
}

/** A number (or numeric text) laid out left to right with tabular digits. */
export const num = (text: string | number, cls = ''): HTMLSpanElement => el('span', { class: `num ${cls}`.trim() }, String(text));

/** "הערה אחת" for one, else "<n> הערות". */
export const plural = (n: number, one: string, many: string): string => (n === 1 ? one : `${n} ${many}`);

/** Points and grades with at most two decimals. */
export const fmt = (n: number): string => String(Math.round(n * 100) / 100);

const ICONS = {
  chevron: 'M5 7.5l5 5 5-5',
  external: 'M11 3h6v6M17 3l-8 8M14 12v4H4V6h4',
  x: 'M5 5l10 10M15 5L5 15',
  trash: 'M4 6h12M8 6V4h4v2M6 6l1 10h6l1-10',
  undo: 'M8 5L4 9l4 4M4 9h8a4 4 0 010 8h-2',
  redo: 'M12 5l4 4-4 4M16 9H8a4 4 0 000 8h2',
  reset: 'M4 10a6 6 0 106-6H7M7 1L4 4l3 3',
  copy: 'M7 7h9v9H7zM4 13V4h9',
  plus: 'M10 4v12M4 10h12',
  pen: 'M13 3l4 4-9 9H4v-4zM11 5l4 4',
  check: 'M4 10l4 4 8-8',
  download: 'M10 3v10M6 9l4 4 4-4M4 16h12',
  upload: 'M10 13V3M6 7l4-4 4 4M4 16h12',
} as const;

export type IconName = keyof typeof ICONS;

/** A 20×20 line icon in the current text color. */
export function icon(name: IconName, cls?: string): SVGSVGElement {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 20 20');
  svg.setAttribute('aria-hidden', 'true');
  if (cls) svg.setAttribute('class', cls);
  const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  path.setAttribute('d', ICONS[name]);
  path.setAttribute('fill', 'none');
  path.setAttribute('stroke', 'currentColor');
  path.setAttribute('stroke-width', '1.8');
  path.setAttribute('stroke-linecap', 'round');
  path.setAttribute('stroke-linejoin', 'round');
  svg.append(path);
  return svg;
}

/** Reads a number field: undefined when empty, NaN when invalid (negative or above `max`). */
export function numberValue(input: HTMLInputElement, max = Infinity): number | undefined {
  if (input.value.trim() === '') return undefined;
  const n = Number(input.value);
  return Number.isFinite(n) && n >= 0 && n <= max ? n : NaN;
}

/**
 * Renders are deferred a tick, so a change event that moves the focus (Tab) is finished first. A
 * function scheduled several times in the same tick runs once, in the order first scheduled.
 */
const pending = new Set<() => void>();
export function scheduleRender(fn: () => void): void {
  if (!pending.size) {
    setTimeout(() => {
      const fns = [...pending];
      pending.clear();
      for (const f of fns) f();
    });
  }
  pending.add(fn);
}

/**
 * Replaces a node, keeping the focus on the field with the same data-k (and its caret). A field marked
 * `data-keep` holds text that is not in the data yet (a note being written): its text is kept too.
 */
export function swap(old: Element, next: Element): void {
  const active = document.activeElement as HTMLElement | null;
  const k = active && old.contains(active) ? active.dataset?.k : undefined;
  const field = active as HTMLInputElement | HTMLTextAreaElement | null;
  const caret = k && field && 'selectionStart' in field ? [field.selectionStart, field.selectionEnd] : null;
  const kept = k && field && 'keep' in field.dataset ? field.value : undefined;
  old.replaceWith(next);
  if (!k) return;
  const target = next.querySelector<HTMLInputElement | HTMLTextAreaElement>(`[data-k="${CSS.escape(k)}"]`);
  if (!target) return;
  if (kept !== undefined) target.value = kept;
  target.focus({ preventScroll: true });
  try {
    if (caret && caret[0] !== null && caret[1] !== null) target.setSelectionRange(caret[0], caret[1]);
  } catch {
    /* number fields have no caret */
  }
}

/** A titled list with its count ("<title> (n)"), or null when there is nothing to list. */
export function titledList(title: string, k: string, items: Child[]): HTMLElement | null {
  return items.length ? el('section', { 'data-k': k }, el('h3', {}, `${title} (${items.length})`), el('ul', {}, items.map((item) => el('li', { dir: 'auto' }, item)))) : null;
}

/** A line saying something is loading, with the spinner (replaced by the content when it arrives). */
export const loading = (text: string): HTMLParagraphElement => el('p', { class: 'placeholder loading', role: 'status' }, el('span', { class: 'spinner', 'aria-hidden': 'true' }), text);

/** Shows that `button`'s action is running: disabled, with a spinner in place of its icon (app.css `[aria-busy]`). */
export function setBusy(button: HTMLButtonElement, on: boolean): void {
  button.disabled = on;
  if (on) button.setAttribute('aria-busy', 'true');
  else button.removeAttribute('aria-busy');
}

/** Where a floating element (a toast, a picker) goes: inside the full-screen element if there is one, since only it shows then. */
export const overlayRoot = (): Element => document.fullscreenElement ?? document.body;

let toastTimer: ReturnType<typeof setTimeout> | undefined;

/** A short message at the bottom of the screen (the element is created on first use). */
export function toast(text: string): void {
  let t = document.getElementById('toast');
  if (!t) {
    t = el('div', { class: 'toast', id: 'toast', role: 'status' });
  }
  if (t.parentElement !== overlayRoot()) overlayRoot().append(t);
  const node = t;
  node.textContent = text;
  node.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (node.hidden = true), 2600);
}

/** Puts `text` on the clipboard (the clipboard API needs HTTPS or localhost, so plain HTTP on the LAN uses a hidden textarea). Nothing leaves the browser. */
export async function copyText(text: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    const area = el('textarea', { class: 'offscreen' }, text);
    document.body.append(area);
    area.select();
    document.execCommand('copy');
    area.remove();
  }
}
