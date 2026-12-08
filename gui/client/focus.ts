import { api } from './api';
import { isApp } from './app-mode';

const DEBOUNCE_MS = 300;
let timer: ReturnType<typeof setTimeout> | undefined;

/**
 * Tells the server which group the PC has open, for the tablet app to follow. Quick steps (several rows opened within
 * 300 ms) send only the last one. The app itself never announces. Following is best effort: a failure is ignored.
 */
export function announceFocus(exercise: string, group: string): void {
  if (isApp()) return;
  clearTimeout(timer);
  timer = setTimeout(() => {
    api('PUT', '/api/focus', { exercise, group }).catch(() => {});
  }, DEBOUNCE_MS);
}
