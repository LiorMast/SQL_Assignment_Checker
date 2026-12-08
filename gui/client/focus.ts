// The group open on the PC, and the tablet app following it. The PC announces the group it opens (gui/api/focus.ts);
// the app (`?app=1`) hears it as a 'focus' event and shows that group's document view. Following is best effort.
import type { Focus } from '../shared/focus';
import { api } from './api';
import { isApp } from './app-mode';
import { onEvent, onReconnect } from './events';

const DEBOUNCE_MS = 300;
const FOLLOW_KEY = 'grader.followPc';

let timer: ReturnType<typeof setTimeout> | undefined;
/** The newest focus heard of. */
let latest: Focus | undefined;
/** The focus last offered to the page: a catch-up that finds the same one leaves the page where the grader took it. */
let applied: string | undefined;
/** What a page did with a focus: showed it (or kept the grader where they are), can't show it, or not now. */
export type Followed = boolean | 'later';
let target: ((f: Focus) => Followed) | undefined;
/** A focus the page answered 'later' to: offered again when the grader is free. */
let waiting: Focus | undefined;

const keyOf = (f: Focus) => JSON.stringify([f.exercise, f.group]);

/**
 * Tells the server which group the PC has open, for the tablet app to follow. Quick steps (several rows opened within
 * 300 ms) send only the last one. The app itself never announces. A failure is ignored.
 */
export function announceFocus(exercise: string, group: string): void {
  if (isApp()) return;
  clearTimeout(timer);
  timer = setTimeout(() => {
    api('PUT', '/api/focus', { exercise, group }).catch(() => {});
  }, DEBOUNCE_MS);
}

/** Whether the app follows the PC (kept on this device; on unless turned off). */
export function followEnabled(): boolean {
  try {
    return localStorage.getItem(FOLLOW_KEY) !== '0';
  } catch {
    return true;
  }
}

/** Turns following on or off; turned on, it goes to the PC's group at once. */
export function setFollow(on: boolean): void {
  try {
    localStorage.setItem(FOLLOW_KEY, on ? '1' : '0');
  } catch {
    // Storage refused: following stays on.
  }
  if (on) void catchUp(true);
}

/**
 * The page that takes a focus in place (the grades tab, while mounted). It returns false for a focus it can't show
 * (another exercise; the app then changes the address), or 'later' while the grader is in the middle of something
 * (writing in a field, drawing): the focus is offered again when a field is left, or on `followWaiting`.
 */
export function followTarget(fn: ((f: Focus) => Followed) | undefined): void {
  target = fn;
  waiting = undefined;
}

/** The grader is free again (a stroke ended): offers the focus that had to wait, if any. */
export function followWaiting(): void {
  if (waiting) offer(waiting);
}

/** A field in `scope` has the focus: the grader is writing there (a note, a detail, a search). */
export function typingIn(scope: Element): boolean {
  const active = document.activeElement;
  return !!active && scope.contains(active) && active.matches('input, textarea, [contenteditable]:not([contenteditable="false"])');
}

/** The newest focus heard of, if any. */
export function lastFocus(): Focus | undefined {
  return latest;
}

function offer(f: Focus): void {
  latest = f;
  waiting = undefined;
  if (!followEnabled()) return;
  const followed = target?.(f);
  if (followed === 'later') {
    waiting = f;
    return;
  }
  applied = keyOf(f);
  if (followed) return;
  location.hash = `#/ex/${encodeURIComponent(f.exercise)}/grades/${encodeURIComponent(f.group)}/doc`;
}

/** Asks the server for the focus (after a reconnect, on coming back, or when following is turned on). */
async function catchUp(force: boolean): Promise<void> {
  let focus: Focus | null;
  try {
    ({ focus } = await api<{ focus: Focus | null }>('GET', '/api/focus'));
  } catch {
    return;
  }
  if (!focus) return;
  if (force || keyOf(focus) !== applied) offer(focus);
  else latest = focus;
}

/** In the app: follows the PC's focus from now on. Elsewhere (the PC's own tab) it does nothing. */
export function startFollowing(): void {
  if (!isApp()) return;
  onEvent('focus', (e) => offer({ exercise: e.exercise, group: e.group, at: new Date().toISOString() }));
  onReconnect(() => void catchUp(false));
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') void catchUp(false);
  });
  // Leaving a field (the check waits for the focus to land: a redraw puts it back on the same field).
  document.addEventListener('focusout', () => setTimeout(followWaiting, 0));
}
