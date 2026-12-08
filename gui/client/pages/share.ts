/**
 * The tablet app's share page (#/share): a PDF shared to the app (a note from Samsung Notes) becomes a group's tablet
 * copy. The service worker keeps the file in the 'share' cache (gui/public/sw.js); this page uploads it and deletes it.
 */
import type { Focus } from '../../shared/focus';
import type { ExerciseOverview } from '../../status';
import { api, ApiError } from '../api';
import { el, setBusy, toast } from '../dom';
import { followTarget, lastFocus } from '../focus';
import type { GradesResponse } from '../grades/sync';

const SHARE_CACHE = 'share';
const SHARED = '/shared/latest';
/** The name the app gives the PDF it shares (`<ex>-<id>.pdf`); Samsung Notes keeps it and adds the date. */
const NAME = /(ex\d+)-(m?\d{3,9})/;

interface Group {
  id: string;
  name: string;
}

/** The file the service worker kept, if any. */
async function sharedFile(): Promise<{ blob: Blob; name: string } | undefined> {
  if (!('caches' in window)) return undefined;
  const res = await caches.match(SHARED, { cacheName: SHARE_CACHE });
  if (!res) return undefined;
  let name = '';
  try {
    name = decodeURIComponent(res.headers.get('X-Name') ?? '');
  } catch {
    // A name that isn't URI-encoded: shown as missing, and the group is asked for.
  }
  return { blob: await res.blob(), name };
}

const enc = encodeURIComponent;

export async function sharePage(main: HTMLElement): Promise<void | (() => void)> {
  document.title = 'קובץ מהטאבלט · לוח בקרה';
  main.append(el('h1', {}, 'קובץ מהטאבלט'));
  const shared = await sharedFile();
  if (!shared) {
    main.append(el('p', { class: 'placeholder' }, 'אין קובץ ששותף'));
    return;
  }
  const match = NAME.exec(shared.name);
  const { exercises } = await api<{ exercises: ExerciseOverview[] }>('GET', '/api/overview');
  const focus = lastFocus() ?? (await api<{ focus: Focus | null }>('GET', '/api/focus')).focus ?? undefined;
  const ex = match && exercises.some((e) => e.key === match[1]) ? match[1] : (focus?.exercise ?? exercises[0]?.key);
  if (!ex) {
    main.append(el('p', { class: 'placeholder' }, 'אין תרגילים'));
    return;
  }
  const { base } = await api<GradesResponse>('GET', `/api/exercises/${enc(ex)}/grades`);
  const groups: Group[] = base.results.map((r) => ({ id: r.id, name: r.group ?? r.id })).sort((a, b) => a.name.localeCompare(b.name, 'he'));
  const named = match?.[1] === ex ? groups.find((g) => g.id === match[2]) : undefined;

  let pick: () => Group | undefined;
  if (named) {
    main.append(el('p', {}, 'לשמור כעותק מהטאבלט של ', el('bdi', {}, named.name), '?'));
    pick = () => named;
  } else {
    const select = el('select', { class: 'field', 'aria-label': 'הקבוצה' }, groups.map((g) => el('option', { value: g.id }, g.name)));
    const focused = focus?.exercise === ex ? groups.find((g) => g.name === focus.group) : undefined;
    if (focused) select.value = focused.id;
    main.append(el('p', {}, 'לאיזו קבוצה שייך הקובץ?'), select);
    pick = () => groups.find((g) => g.id === select.value);
  }
  if (shared.name) main.append(el('p', { class: 'placeholder', dir: 'ltr' }, shared.name));

  const save = el('button', { class: 'btn primary', type: 'button', 'data-k': 'share-save' }, 'שמירה');
  save.addEventListener('click', async () => {
    const g = pick();
    if (!g) return;
    setBusy(save, true);
    try {
      await api('PUT', `/api/exercises/${enc(ex)}/submissions/${enc(g.id)}/tablet/copy`, new Blob([shared.blob], { type: 'application/pdf' }));
      await caches.delete(SHARE_CACHE);
      location.hash = `#/ex/${enc(ex)}/grades/${enc(g.name)}/doc`;
    } catch (error) {
      toast(error instanceof ApiError ? error.message : 'השמירה נכשלה');
      setBusy(save, false);
    }
  });
  main.append(save);
  // A file waits to be saved: a focus from the PC keeps the app here (gui/client/focus.ts).
  followTarget(() => true);
  return () => followTarget(undefined);
}
