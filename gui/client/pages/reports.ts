/** The exercise's דוחות tab: the generated files that exist, with their times, opening in a new tab. */
import { api } from '../api';
import { el } from '../dom';
import { onEvent } from '../events';

const LABEL: Record<string, string> = {
  'summary.html': 'סיכום הציונים',
  'grades.xlsx': 'ציונים (grades.xlsx)',
  'playwright-report/index.html': 'דוח Playwright',
};

const when = (ms: number) => new Date(ms).toLocaleString('he-IL', { timeZone: 'Asia/Jerusalem', dateStyle: 'short', timeStyle: 'short' });

export async function reportsTab(panel: HTMLElement, ex: string): Promise<() => void> {
  const list = el('ul', { class: 'reports' });
  panel.append(list);
  const load = async () => {
    const { files } = await api<{ files: { name: string; mtime: number }[] }>('GET', `/api/exercises/${encodeURIComponent(ex)}/reports`);
    if (!files.length) {
      list.replaceChildren(el('li', { class: 'placeholder' }, 'עדיין אין דוחות. הם נוצרים בבדיקה.'));
      return;
    }
    list.replaceChildren(
      ...files.map((f) =>
        el(
          'li',
          {},
          el('a', { href: `/files/results/${encodeURIComponent(ex)}/${f.name.split('/').map(encodeURIComponent).join('/')}`, target: '_blank', rel: 'noopener' }, LABEL[f.name] ?? f.name),
          ' ',
          el('span', { class: 'sub' }, when(f.mtime)),
        ),
      ),
    );
  };
  await load();
  const refresh = () => void load().catch(() => {});
  const offs = [onEvent('changed', refresh), onEvent('job', refresh)];
  return () => offs.forEach((off) => off());
}
