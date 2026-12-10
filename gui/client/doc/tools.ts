// The document view's marking tools: pointer input on the pages. A pen or a mouse draws; a finger scrolls (while a
// drawing tool is active the sheet takes no native touch gestures, so the scrolling is done here). The S Pen's side
// button erases. What is being drawn shows on the page's live layer until it is handed over; a pen stroke draws on a
// low-latency canvas instead, with a tail through the browser's predicted points (drawn, never saved).
import type { BoxMark, InkMark } from '../../shared/doc';
import type { PagesView, PinView } from './pages';

export type Tool = 'pin' | 'box' | 'pen' | 'eraser';

export interface ToolOptions {
  tool(): Tool;
  color(): string;
  /** A tap with the pin tool. */
  onPinAt(at: { page: number; x: number; y: number }, screen: DOMRect): void;
  onBox(box: Omit<BoxMark, 'id' | 'kind' | 'no'>, screen: DOMRect): void;
  onInk(ink: Omit<InkMark, 'id' | 'kind'>): void;
  onErase(markId: string): void;
  onPinMove(pin: PinView, to: { page: number; x: number; y: number }): void;
  /** The last gesture ended: nothing is being drawn, dragged or scrolled. */
  onIdle(): void;
  /** The current zoom (1 = the sheet fits the width). */
  zoom(): number;
  /** Two fingers pinched: zoom to `z`, keeping the point under (clientX, clientY) where it is. */
  onZoom(z: number, clientX: number, clientY: number): void;
  /** The S Pen's side button was clicked. */
  onSideButton(): void;
}

export interface ToolsHandle {
  detach(): void;
  /** A gesture is in progress. */
  busy(): boolean;
  /** Stops the pages gliding after a flick (another document is shown). */
  stopFling(): void;
}

/** A stroke's width, as a fraction of the page width. */
export const INK_WIDTH = 0.003;
/** px: a pointer that moved less is a tap. */
const TAP = 10;
/** px: how near a stroke the eraser takes it. */
const ERASE_REACH = 12;
/** A point nearer than this (fraction of the page) to the one before is dropped. */
const MIN_STEP = 0.002;
const MAX_POINTS = 10_000;
/** A box smaller than this (fraction of the page) is a slip, not a box. */
const MIN_BOX = 0.005;
/** ms: the finger's speed at release is measured over this much of its last movement. */
const FLING_WINDOW = 100;
/** Per 16 ms frame: how much of its speed a fling keeps. */
const FLING_FRICTION = 0.95;
/** px/ms: a fling slower than this stops (and a release slower than this does not fling). */
const FLING_MIN = 0.02;

const round4 = (n: number) => Math.round(n * 10_000) / 10_000;
const clamp = (n: number) => Math.min(1, Math.max(0, n));
const moved = (a: { x: number; y: number }, e: PointerEvent) => Math.hypot(e.clientX - a.x, e.clientY - a.y);
/**
 * A click of the S Pen's side button. Chrome on the Galaxy tablet never shows a page that the button is held (the pen
 * sends no pointer events meanwhile); each click arrives only as a contextmenu from a "mouse" without a button (-1).
 * A finger's long press (touch) and a real right-click (button 2) are not it.
 */
const sideButtonClick = (e: MouseEvent) => (e as PointerEvent).pointerType !== 'touch' && e.button !== 2;

interface Pinch {
  kind: 'pinch';
  /** Where each of the two fingers is. */
  at: Map<number, { x: number; y: number }>;
  /** The fingers' distance and the zoom when the pinch started. */
  d0: number;
  z0: number;
  /** The fingers' midpoint at the last move. */
  mx: number;
  my: number;
}

type Gesture =
  | { kind: 'scroll'; x: number; y: number; samples: { t: number; x: number; y: number }[] }
  | Pinch
  | { kind: 'tap'; x: number; y: number }
  | { kind: 'pin'; x: number; y: number; cx: number; cy: number; pin: PinView; button: HTMLElement; dragging: boolean }
  | { kind: 'ink'; page: number; points: number[]; ctx: CanvasRenderingContext2D }
  | { kind: 'box'; page: number; x0: number; y0: number; x: number; y: number; rect: SVGRectElement }
  | { kind: 'erase'; erased: Set<string> };

/** Listens on the pages; returns what stops it and whether a gesture is in progress. */
export function attachTools(pages: PagesView, opts: ToolOptions): ToolsHandle {
  const root = pages.element;
  const gestures = new Map<number, Gesture>();
  /** The fingers (touch pointers) that are down. */
  const fingers = new Set<number>();
  let fling = 0;
  const stopFling = () => {
    if (fling) cancelAnimationFrame(fling);
    fling = 0;
  };
  /** Keeps the pages moving at the finger's release speed (px/ms), slowing down each frame. */
  const startFling = (vx: number, vy: number) => {
    let last = performance.now();
    const step = (now: number) => {
      const dt = Math.min(50, now - last);
      last = now;
      root.scrollLeft -= vx * dt;
      root.scrollTop -= vy * dt;
      const keep = FLING_FRICTION ** (dt / 16);
      vx *= keep;
      vy *= keep;
      fling = Math.hypot(vx, vy) < FLING_MIN ? 0 : requestAnimationFrame(step);
    };
    fling = requestAnimationFrame(step);
  };
  const scrollFrom = (e: PointerEvent): Gesture => ({ kind: 'scroll', x: e.clientX, y: e.clientY, samples: [{ t: e.timeStamp, x: e.clientX, y: e.clientY }] });
  const idleCheck = () => {
    if (!gestures.size) opts.onIdle();
  };

  const capture = (e: PointerEvent) => {
    try {
      root.setPointerCapture(e.pointerId);
    } catch {
      // Not an active pointer (a synthetic event): the events still come while it stays over the pages.
    }
  };
  const fraction = (page: number, p: { clientX: number; clientY: number }) => {
    const r = pages.pageBox(page)!;
    return { x: clamp((p.clientX - r.left) / r.width), y: clamp((p.clientY - r.top) / r.height) };
  };
  const coalesced = (e: PointerEvent): PointerEvent[] => {
    const list = e.getCoalescedEvents?.();
    return list?.length ? list : [e];
  };
  /** A box being dragged, on the page's live layer. */
  const liveRect = (page: number, attrs: Record<string, string>): SVGRectElement => {
    const node = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
    for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
    pages.live(page)!.append(node);
    return node;
  };
  const erase = (e: PointerEvent, erased: Set<string>) => {
    for (const c of coalesced(e)) {
      const id = pages.markAt(c.clientX, c.clientY, ERASE_REACH);
      if (id && !erased.has(id)) {
        erased.add(id);
        opts.onErase(id);
      }
    }
  };
  /** A palm resting on the screen while the pen draws must not scroll the page under it. */
  const drawing = () => [...gestures.values()].some((g) => g.kind === 'ink' || g.kind === 'box' || g.kind === 'erase');
  const boxOf = (g: Extract<Gesture, { kind: 'box' }>) => ({
    page: g.page,
    x: round4(Math.min(g.x0, g.x)),
    y: round4(Math.min(g.y0, g.y)),
    w: round4(Math.abs(g.x - g.x0)),
    h: round4(Math.abs(g.y - g.y0)),
  });

  /**
   * A finger: it moves the pages (a tap with the pin tool places a pin), and a second finger makes the two a pinch.
   * Fingers do nothing while the pen draws (a palm), and a third finger is ignored.
   */
  function fingerDown(e: PointerEvent, tap: boolean): void {
    fingers.add(e.pointerId);
    if (drawing()) return;
    const other = [...gestures.entries()].find(([id]) => fingers.has(id) && id !== e.pointerId);
    if (other) {
      const [id, g] = other;
      if (g.kind === 'pinch' || (g.kind !== 'scroll' && g.kind !== 'tap')) return;
      const first = { x: g.x, y: g.y };
      const pinch: Pinch = {
        kind: 'pinch',
        at: new Map([[id, first], [e.pointerId, { x: e.clientX, y: e.clientY }]]),
        d0: Math.max(1, Math.hypot(e.clientX - first.x, e.clientY - first.y)),
        z0: opts.zoom(),
        mx: (e.clientX + first.x) / 2,
        my: (e.clientY + first.y) / 2,
      };
      gestures.set(id, pinch);
      gestures.set(e.pointerId, pinch);
    } else {
      gestures.set(e.pointerId, tap ? { kind: 'tap', x: e.clientX, y: e.clientY } : scrollFrom(e));
    }
    e.preventDefault();
  }

  function down(e: PointerEvent): void {
    // A finger that stops the pages gliding only stops them: it is no tap.
    const stopped = fling !== 0;
    stopFling();
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    const tool = opts.tool();
    const draws = e.pointerType === 'pen' || e.pointerType === 'mouse';
    const pinButton = (e.target as Element).closest?.('.pin');
    // A finger on a pin moves the pages too, except with the pin tool (which drags pins); a tap still opens its card.
    if (e.pointerType === 'touch' && !(pinButton && tool === 'pin')) {
      fingerDown(e, !stopped && tool === 'pin' && !pinButton && !!pages.pageAt(e.clientX, e.clientY));
      return;
    }
    if (pinButton) {
      // The pin tool drags pins; otherwise (and on a tap) the pin's click opens its card.
      const pin = pages.pinOf(pinButton);
      if (tool === 'pin' && pin) {
        const r = pinButton.getBoundingClientRect();
        gestures.set(e.pointerId, { kind: 'pin', x: e.clientX, y: e.clientY, cx: r.left + r.width / 2, cy: r.top + r.height / 2, pin, button: pinButton as HTMLElement, dragging: false });
      }
      return;
    }
    const hit = pages.pageAt(e.clientX, e.clientY);
    if (e.pointerType === 'pen' && e.buttons & 2 && tool !== 'pin') {
      gestures.set(e.pointerId, { kind: 'erase', erased: new Set() });
    } else if (tool === 'pin') {
      if (hit) gestures.set(e.pointerId, { kind: 'tap', x: e.clientX, y: e.clientY });
      return; // a mouse scrolls natively and clicks
    } else if (!draws) {
      if (!drawing()) gestures.set(e.pointerId, scrollFrom(e));
      return;
    } else if (tool === 'eraser') {
      gestures.set(e.pointerId, { kind: 'erase', erased: new Set() });
    } else if (!hit) {
      return;
    } else if (tool === 'pen') {
      const ctx = pages.inkCanvas(hit.page);
      if (!ctx) return;
      const points = [hit.x, hit.y, e.pressure || 0.5];
      gestures.set(e.pointerId, { kind: 'ink', page: hit.page, points, ctx });
      paintInk(ctx, points, opts.color());
    } else {
      const rect = liveRect(hit.page, { x: String(hit.x), y: String(hit.y), width: '0', height: '0', class: 'live-box', 'vector-effect': 'non-scaling-stroke' });
      gestures.set(e.pointerId, { kind: 'box', page: hit.page, x0: hit.x, y0: hit.y, x: hit.x, y: hit.y, rect });
    }
    for (const id of fingers) gestures.delete(id); // a palm that landed first
    const g = gestures.get(e.pointerId);
    if (g?.kind === 'erase') erase(e, g.erased);
    capture(e);
    e.preventDefault();
  }

  function move(e: PointerEvent): void {
    const g = gestures.get(e.pointerId);
    if (!g) return;
    switch (g.kind) {
      case 'scroll':
        root.scrollTop -= e.clientY - g.y;
        root.scrollLeft -= e.clientX - g.x;
        g.x = e.clientX;
        g.y = e.clientY;
        g.samples.push({ t: e.timeStamp, x: e.clientX, y: e.clientY });
        while (g.samples.length > 2 && g.samples[0].t < e.timeStamp - FLING_WINDOW) g.samples.shift();
        return;
      case 'pinch': {
        g.at.set(e.pointerId, { x: e.clientX, y: e.clientY });
        const [a, b] = [...g.at.values()];
        const mx = (a.x + b.x) / 2;
        const my = (a.y + b.y) / 2;
        opts.onZoom((g.z0 * Math.hypot(a.x - b.x, a.y - b.y)) / g.d0, g.mx, g.my);
        root.scrollLeft -= mx - g.mx;
        root.scrollTop -= my - g.my;
        g.mx = mx;
        g.my = my;
        return;
      }
      case 'tap':
        if (moved(g, e) > TAP) {
          // A finger that moves is moving the pages; another pointer's tap just ends.
          if (fingers.has(e.pointerId)) gestures.set(e.pointerId, scrollFrom(e));
          else {
            gestures.delete(e.pointerId);
            idleCheck();
          }
        }
        return;
      case 'pin':
        if (!g.dragging && moved(g, e) > TAP) {
          g.dragging = true;
          capture(e);
        }
        if (g.dragging) g.button.style.translate = `${e.clientX - g.x}px ${e.clientY - g.y}px`;
        return;
      case 'ink': {
        for (const c of coalesced(e)) {
          const f = fraction(g.page, c);
          g.points.push(f.x, f.y, c.pressure || 0.5);
        }
        const last = g.points[g.points.length - 1];
        const tail = (e.getPredictedEvents?.() ?? []).flatMap((c) => {
          const f = fraction(g.page, c);
          return [f.x, f.y, c.pressure || last];
        });
        paintInk(g.ctx, tail.length ? [...g.points, ...tail] : g.points, opts.color());
        return;
      }
      case 'box': {
        const f = fraction(g.page, e);
        g.x = f.x;
        g.y = f.y;
        const b = boxOf(g);
        g.rect.setAttribute('x', String(b.x));
        g.rect.setAttribute('y', String(b.y));
        g.rect.setAttribute('width', String(b.w));
        g.rect.setAttribute('height', String(b.h));
        return;
      }
      case 'erase':
        erase(e, g.erased);
    }
  }

  function up(e: PointerEvent): void {
    fingers.delete(e.pointerId);
    const g = gestures.get(e.pointerId);
    if (!g) return;
    gestures.delete(e.pointerId);
    if (g.kind === 'pinch') {
      // The finger left on the screen goes on moving the pages.
      for (const [id, p] of g.at) {
        if (id === e.pointerId || gestures.get(id) !== g) continue;
        gestures.set(id, { kind: 'scroll', x: p.x, y: p.y, samples: [{ t: e.timeStamp, x: p.x, y: p.y }] });
      }
    } else finish(g, e);
    idleCheck();
  }

  /** Hands over what a gesture made, at the pointer's release. */
  function finish(g: Gesture, e: PointerEvent): void {
    switch (g.kind) {
      case 'scroll': {
        const first = g.samples[0];
        const dt = e.timeStamp - first.t;
        if (dt <= 0) return;
        const vx = (e.clientX - first.x) / dt;
        const vy = (e.clientY - first.y) / dt;
        if (Math.hypot(vx, vy) >= FLING_MIN && e.timeStamp - g.samples[g.samples.length - 1].t < FLING_WINDOW) startFling(vx, vy);
        return;
      }
      case 'tap': {
        const hit = pages.pageAt(e.clientX, e.clientY);
        if (hit && moved(g, e) <= TAP) opts.onPinAt(hit, new DOMRect(e.clientX - 1, e.clientY - 1, 2, 2));
        return;
      }
      case 'pin': {
        if (!g.dragging) return;
        g.button.style.translate = '';
        swallowClick();
        const to = pages.pageAt(g.cx + e.clientX - g.x, g.cy + e.clientY - g.y);
        if (to) opts.onPinMove(g.pin, { page: to.page, x: round4(to.x), y: round4(to.y) });
        return;
      }
      case 'ink': {
        pages.clearInk(g.page);
        const points = simplify(g.points);
        if (points.length) opts.onInk({ page: g.page, color: opts.color(), width: INK_WIDTH, points });
        return;
      }
      case 'box': {
        const screen = g.rect.getBoundingClientRect();
        g.rect.remove();
        const box = boxOf(g);
        if (box.w >= MIN_BOX && box.h >= MIN_BOX) opts.onBox(box, screen);
      }
    }
  }

  function cancel(e: PointerEvent): void {
    fingers.delete(e.pointerId);
    const g = gestures.get(e.pointerId);
    gestures.delete(e.pointerId);
    if (g?.kind === 'pinch') for (const id of g.at.keys()) gestures.delete(id);
    if (g?.kind === 'ink') pages.clearInk(g.page);
    if (g?.kind === 'box') g.rect.remove();
    if (g?.kind === 'pin') g.button.style.translate = '';
    if (g) idleCheck();
  }

  /** On the window: the click counts wherever the pen hovers (the pages or the panel), while the pages show. */
  function menu(e: MouseEvent): void {
    if (!sideButtonClick(e) || !root.checkVisibility()) return;
    e.preventDefault();
    opts.onSideButton();
  }

  root.addEventListener('pointerdown', down);
  root.addEventListener('pointermove', move);
  root.addEventListener('pointerup', up);
  root.addEventListener('pointercancel', cancel);
  window.addEventListener('contextmenu', menu);
  return {
    detach() {
      stopFling();
      window.removeEventListener('contextmenu', menu);
      root.removeEventListener('pointerdown', down);
      root.removeEventListener('pointermove', move);
      root.removeEventListener('pointerup', up);
      root.removeEventListener('pointercancel', cancel);
    },
    busy: () => gestures.size > 0,
    stopFling,
  };
}

/**
 * Draws a stroke (x, y, pressure triples, fractions of the page) on a blank canvas. Each segment's width follows the
 * pressure as the saved stroke's does (shared/doc.ts inkSvg), so the line does not change when it is handed over.
 */
function paintInk(ctx: CanvasRenderingContext2D, p: number[], color: string): void {
  const { width: W, height: H } = ctx.canvas;
  ctx.clearRect(0, 0, W, H);
  ctx.strokeStyle = color;
  ctx.lineCap = 'round';
  const segment = (a: number, b: number) => {
    ctx.lineWidth = INK_WIDTH * W * (0.4 + (p[a + 2] + p[b + 2]) / 2);
    ctx.beginPath();
    ctx.moveTo(p[a] * W, p[a + 1] * H);
    ctx.lineTo(p[b] * W, p[b + 1] * H);
    ctx.stroke();
  };
  if (p.length === 3) segment(0, 0);
  for (let i = 3; i < p.length; i += 3) segment(i - 3, i);
}

/** Drops points too near the one before, rounds to 4 decimals and caps the length. */
function simplify(raw: number[]): number[] {
  const out: number[] = [];
  for (let i = 0; i < raw.length && out.length < MAX_POINTS * 3; i += 3) {
    const n = out.length;
    if (n && Math.hypot(raw[i] - out[n - 3], raw[i + 1] - out[n - 2]) < MIN_STEP) continue;
    out.push(round4(raw[i]), round4(raw[i + 1]), round4(clamp(raw[i + 2])));
  }
  return out;
}

/** After a drag, the click that follows the pointer's release is not a tap on what lies under it. */
function swallowClick(): void {
  const stop = (e: Event) => {
    e.stopPropagation();
    e.preventDefault();
  };
  window.addEventListener('click', stop, { capture: true, once: true });
  setTimeout(() => window.removeEventListener('click', stop, { capture: true }), 0);
}
