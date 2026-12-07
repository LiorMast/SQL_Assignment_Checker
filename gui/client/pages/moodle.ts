/** The exercise's "רשימה להזנה במודל" tab: what the grader copies, by hand, into Moodle's quick-grading table. It only displays and copies. */
import type { MoodleEntries, MoodleRow } from '../../../grader/moodle/entries';
import { api, ApiError } from '../api';
import { copyText, el, loading, toast } from '../dom';
import { onEvent } from '../events';

const NOTIFY_BANNER = 'לפני השמירה במודל: בתחתית טבלת הציונים יש לבחור "Notify students: No" (הודעה לסטודנטים: לא). אין להשתמש ב"העלאת גיליון ציונים" – היא שולחת הודעות לסטודנטים.';

const STATUS_LABEL = { graded: '', review: 'לבדיקה', ungraded: 'לא נבדק' } as const;

function copyButton(label: string, k: string, text: string, done: string): HTMLButtonElement {
  return el('button', { class: 'btn small', type: 'button', 'data-k': k, onclick: () => void copyText(text).then(() => toast(done)) }, label);
}

function rowEl(r: MoodleRow): HTMLElement {
  const grade = r.grade === undefined ? '' : String(Math.round(r.grade * 100) / 100);
  return el(
    'tr',
    { 'data-k': 'moodle-row', 'data-status': r.status, 'data-id': r.participantId, class: r.status === 'graded' ? '' : `moodle-${r.status}` },
    el(
      'td',
      { dir: 'auto' },
      r.name,
      STATUS_LABEL[r.status] ? el('span', { class: 'mark' }, STATUS_LABEL[r.status]) : null,
      r.reason ? el('div', { class: 'reason', 'data-k': 'reason' }, r.reason) : null,
    ),
    el('td', { class: 'num' }, r.participantId),
    el('td', { class: 'num', 'data-k': 'grade' }, grade, grade ? copyButton('העתקה', 'copy-grade', grade, 'הציון הועתק') : null),
    el('td', { class: 'moodle-feedback', 'data-k': 'feedback' }, r.feedback, r.feedback ? copyButton('העתקה', 'copy-feedback', r.feedback, 'המשוב הועתק') : null),
  );
}

function courseTable(rows: MoodleRow[]): HTMLElement {
  return el(
    'table',
    { class: 'table moodle-table' },
    el('thead', {}, el('tr', {}, ['שם', 'מזהה משתתף', 'ציון', 'משוב'].map((h) => el('th', {}, h)))),
    el('tbody', {}, rows.map(rowEl)),
  );
}

function list(title: string, k: string, items: string[]): HTMLElement | null {
  return items.length ? el('section', { 'data-k': k }, el('h3', {}, `${title} (${items.length})`), el('ul', {}, items.map((t) => el('li', { dir: 'auto' }, t)))) : null;
}

function content(data: MoodleEntries, selected: string, select: (dept: string) => void): HTMLElement[] {
  const course = data.courses.find((c) => c.dept === selected) ?? data.courses[0];
  const sections = [
    list('לא הגישו', 'no-submission', data.noSubmission.map((s) => `${s.name} · ${s.participantId} · ${s.dept}`)),
    list('לא זוהו', 'unmatched', data.unmatched.map((u) => [u.name, u.id, `הגשה ${u.submissionId}`, u.reason].filter(Boolean).join(' · '))),
  ];
  return [
    el('div', { class: 'tabs', role: 'tablist', 'aria-label': 'קורסים' }, data.courses.map((c) =>
      el('button', { class: 'tab', type: 'button', role: 'tab', 'aria-selected': String(c === course), 'data-k': 'course-tab', onclick: () => select(c.dept) }, `${c.dept} (${c.rows.length})`),
    )),
    course ? courseTable(course.rows) : el('p', { class: 'placeholder' }, 'עדיין אין ציונים להזנה.'),
    ...sections.filter((s): s is HTMLElement => !!s),
  ];
}

export async function moodleTab(panel: HTMLElement, ex: string): Promise<() => void> {
  const body = el('div', { class: 'moodle-page' });
  panel.append(el('p', { class: 'error', role: 'note', 'data-k': 'notify-banner' }, NOTIFY_BANNER), body);
  let selected = '';
  let data: MoodleEntries | undefined;
  const draw = () => data && body.replaceChildren(...content(data, selected, (dept) => ((selected = dept), draw())));
  const load = async () => {
    try {
      data = await api<MoodleEntries>('GET', `/api/exercises/${encodeURIComponent(ex)}/moodle`);
      draw();
    } catch (error) {
      body.replaceChildren(el('p', { class: 'error', role: 'alert' }, error instanceof ApiError ? error.message : 'טעינת הרשימה נכשלה'));
    }
  };
  body.append(loading('טוען את הרשימה…'));
  await load();
  const offs = [onEvent('changed', () => void load())];
  return () => offs.forEach((off) => off());
}
