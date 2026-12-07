/** The exercise page: its title and the tabs; each tab's content is its own module. */
import { el } from '../dom';
import { renderGradesTab } from '../grades/page';
import { reportsTab } from './reports';
import { stepsPage } from './steps';

export const EXERCISE_TABS = [
  { key: 'steps', label: 'שלבים' },
  { key: 'grades', label: 'ציונים' },
  { key: 'moodle', label: 'רשימה להזנה במודל' },
  { key: 'reports', label: 'דוחות' },
];

type TabPage = (panel: HTMLElement, ex: string, group?: string) => void | (() => void) | Promise<void | (() => void)>;

/** Tabs that are not built yet show a line of text. */
const pending =
  (label: string): TabPage =>
  (panel) => {
    panel.classList.add('placeholder');
    panel.append(`${label}: בקרוב`);
  };

const TAB_PAGES: Record<string, TabPage> = {
  steps: stepsPage,
  grades: renderGradesTab,
  moodle: pending('רשימה להזנה במודל'),
  reports: reportsTab,
};

/** Renders the tabs for `tab` and the tab's content; false when there is no such tab. */
/** `group` is the deep link of the grades tab (#/ex/<ex>/grades/<group>): that group opens. */
export function exercisePage(main: HTMLElement, ex: string, tab: string, group?: string): ReturnType<TabPage> | false {
  const current = EXERCISE_TABS.find((t) => t.key === tab);
  if (!current) return false;
  document.title = `${ex} · ${current.label} · לוח בקרה`;
  const panel = el('section', { role: 'tabpanel' });
  main.append(
    el('h1', {}, ex),
    el(
      'div',
      { class: 'tabs', role: 'tablist', 'aria-label': `תרגיל ${ex}` },
      EXERCISE_TABS.map((t) =>
        el('a', { class: 'tab', role: 'tab', href: `#/ex/${encodeURIComponent(ex)}/${t.key}`, 'aria-selected': String(t.key === tab) }, t.label),
      ),
    ),
    panel,
  );
  return TAB_PAGES[tab](panel, ex, group);
}
