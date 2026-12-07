/** The overview page: one card per exercise (counts, the grader's open work, a link to the grades tab). */
import type { ExerciseOverview } from '../../status';
import { api } from '../api';
import { el } from '../dom';
import { onEvent } from '../events';

const href = (key: string, tab: string) => `#/ex/${encodeURIComponent(key)}/${tab}`;

const when = (iso: string) => new Date(iso).toLocaleString('he-IL', { timeZone: 'Asia/Jerusalem', dateStyle: 'short', timeStyle: 'short' });

function count(label: string, value: number): HTMLElement {
  return el('div', { class: 'stat' }, el('b', { class: 'num' }, value), el('span', {}, label));
}

export function card(e: ExerciseOverview): HTMLElement {
  const empty = !e.submissions && !e.graded;
  return el(
    'article',
    { class: 'card', 'data-ex': e.key },
    el('h2', {}, el('a', { href: href(e.key, 'steps') }, e.title)),
    e.gradedAt && el('p', { class: 'sub' }, `נבדק ב-${when(e.gradedAt)}`),
    e.error && el('p', { class: 'error', role: 'alert' }, e.error),
    e.error
      ? null
      : empty
      ? el('p', { class: 'placeholder' }, 'אין עדיין נתונים')
      : el(
          'div',
          { class: 'stats' },
          count('הגשות', e.submissions),
          count('נבדקו', e.graded),
          count('לבדיקה ידנית', e.review),
          count('אושרו', e.checked),
          count('הצעות AI ממתינות', e.aiPending),
        ),
    !e.error && e.graded > 0 && el('a', { class: 'btn primary small', href: href(e.key, 'grades') }, 'לציונים'),
  );
}

export async function semesterPage(main: HTMLElement): Promise<() => void> {
  document.title = 'תרגילים · לוח בקרה';
  const list = el('div', { class: 'cards' });
  main.append(el('h1', {}, 'תרגילים'), list);
  const load = async () => {
    const { exercises } = await api<{ exercises: ExerciseOverview[] }>('GET', '/api/overview');
    list.replaceChildren(...exercises.map(card));
  };
  await load();
  const refresh = () => void load().catch(() => {});
  const offs = [onEvent('changed', refresh), onEvent('job', refresh)];
  return () => offs.forEach((off) => off());
}
