/**
 * The control panel's browser entry: the top bar (navigation plus a slot for the running job) and a
 * hash router over the page table below. Pages live in gui/client/pages/ and are added to ROUTES.
 */
import type { Focus } from '../shared/focus';
import type { ExerciseOverview } from '../status';
import { api } from './api';
import { startAppMode } from './app-mode';
import { $, el } from './dom';
import { startFollowing } from './focus';
import { startJobIndicator } from './job-indicator';
import { exercisePage as renderExercise } from './pages/exercise';
import { semesterPage } from './pages/semester';
import { settingsPage } from './pages/settings';
import { sharePage } from './pages/share';
import { studentsPage } from './pages/students';

/** Renders a page into its own `main` element; may return a cleanup that runs when the route changes. */
export type Page = (main: HTMLElement, params: Record<string, string>) => void | (() => void) | Promise<void | (() => void)>;

type Section = 'semester' | 'students' | 'settings';

const NAV: { section: Section; label: string; href: string }[] = [
  { section: 'semester', label: 'תרגילים', href: '#/' },
  { section: 'students', label: 'סטודנטים', href: '#/students' },
  { section: 'settings', label: 'הגדרות', href: '#/settings' },
];

const APP_NAME = 'לוח בקרה';
const setTitle = (title: string) => (document.title = `${title} · ${APP_NAME}`);

const notFound: Page = (main) => {
  setTitle('הדף לא נמצא');
  main.append(el('h1', {}, 'הדף לא נמצא'), el('p', { class: 'placeholder' }, el('a', { href: '#/' }, 'חזרה לתרגילים')));
};

const exercisePage: Page = (main, { ex, tab, group, view }) => {
  const result = renderExercise(main, ex, tab, group, view);
  return result === false ? notFound(main, {}) : result;
};

/** The app's start page (the manifest's start_url): the PC's group, else the first exercise's grades. */
const tabletPage: Page = async () => {
  const { focus } = await api<{ focus: Focus | null }>('GET', '/api/focus');
  if (focus) {
    location.replace(`#/ex/${encodeURIComponent(focus.exercise)}/grades/${encodeURIComponent(focus.group)}/doc`);
    return;
  }
  const { exercises } = await api<{ exercises: ExerciseOverview[] }>('GET', '/api/overview');
  location.replace(exercises[0] ? `#/ex/${encodeURIComponent(exercises[0].key)}/grades` : '#/');
};

interface Route {
  pattern: string;
  section: Section;
  page: Page;
}

/** The page table: `:name` matches one segment of the hash path. The first match wins. */
const ROUTES: Route[] = [
  { pattern: '/', section: 'semester', page: semesterPage },
  { pattern: '/ex/:ex', section: 'semester', page: (_main, { ex }) => location.replace(`#/ex/${encodeURIComponent(ex)}/steps`) },
  { pattern: '/ex/:ex/:tab', section: 'semester', page: exercisePage },
  { pattern: '/ex/:ex/:tab/:group', section: 'semester', page: exercisePage },
  // #/ex/<ex>/grades/<group>/doc: the grades tab's document view.
  { pattern: '/ex/:ex/:tab/:group/:view', section: 'semester', page: exercisePage },
  { pattern: '/students', section: 'students', page: studentsPage },
  { pattern: '/settings', section: 'settings', page: settingsPage },
  { pattern: '/tablet', section: 'semester', page: tabletPage },
  // A PDF shared to the tablet app (gui/public/sw.js keeps it for this page).
  { pattern: '/share', section: 'semester', page: sharePage },
];

function matchRoute(hash: string): { route?: Route; params: Record<string, string> } {
  let segments: string[];
  try {
    segments = hash.replace(/^#/, '').split('/').filter(Boolean).map(decodeURIComponent);
  } catch {
    return { params: {} };
  }
  for (const route of ROUTES) {
    const parts = route.pattern.split('/').filter(Boolean);
    if (parts.length !== segments.length) continue;
    if (!parts.every((part, i) => part.startsWith(':') || part === segments[i])) continue;
    const params: Record<string, string> = {};
    parts.forEach((part, i) => {
      if (part.startsWith(':')) params[part.slice(1)] = segments[i];
    });
    return { route, params };
  }
  return { params: {} };
}

function topBar(): HTMLElement {
  return el(
    'header',
    { class: 'topbar' },
    el('a', { class: 'brand', href: '#/' }, APP_NAME),
    el('nav', { class: 'nav', 'aria-label': 'ניווט ראשי' }, NAV.map((n) => el('a', { href: n.href, 'data-section': n.section }, n.label))),
    // Filled by the jobs code: the running job and its state.
    el('div', { class: 'job-indicator', id: 'job-indicator', 'aria-live': 'polite' }),
  );
}

let cleanup: (() => void) | undefined;

function render(): void {
  const { route, params } = matchRoute(location.hash);
  cleanup?.();
  cleanup = undefined;
  for (const link of document.querySelectorAll<HTMLAnchorElement>('.nav a')) {
    if (route && link.dataset.section === route.section) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  }
  // A fresh element per route: a slow page that finishes after the route changed writes into a detached node.
  const main = el('main', { id: 'main', class: 'wrap' });
  $('main').replaceWith(main);
  window.scrollTo(0, 0);
  const done = (result: void | (() => void)) => {
    if (typeof result !== 'function') return;
    // A slow page that finished after the route changed is already gone: clean it up now, so its listeners don't leak.
    if (main.isConnected) cleanup = result;
    else result();
  };
  try {
    const result = (route?.page ?? notFound)(main, params);
    if (result instanceof Promise) {
      main.setAttribute('aria-busy', 'true');
      result
        .then(done, (error) => showError(main, error))
        .finally(() => main.removeAttribute('aria-busy'));
    } else done(result);
  } catch (error) {
    showError(main, error);
  }
}

function showError(main: HTMLElement, error: unknown): void {
  console.error(error);
  main.append(el('p', { class: 'error', role: 'alert' }, error instanceof Error ? error.message : String(error)));
}

document.body.append(topBar(), el('main', { id: 'main', class: 'wrap' }));
window.addEventListener('hashchange', render);
startJobIndicator();
startAppMode();
startFollowing();
render();
