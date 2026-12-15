/**
 * The exercise's Moodle tab: the "פרסום למודל" panel (moodle-publish.ts), and the "רשימה להזנה במודל" list of what
 * the grader would otherwise copy by hand into Moodle's quick-grading table (it only displays and copies).
 */
import type { MoodleEntries, MoodleRow } from '../../../grader/moodle/entries';
import { api, ApiError } from '../api';
import { copyText, el, loading, titledList, toast } from '../dom';
import { onEvent } from '../events';
import { publishPanel } from './moodle-publish';

const NOTIFY_BANNER = 'לפני השמירה במודל: בתחתית טבלת הציונים יש לבחור "Notify students: No" (הודעה לסטודנטים: לא). אין להשתמש ב"העלאת גיליון ציונים" – היא שולחת הודעות לסטודנטים.';

const STATUS_LABEL = { graded: '', review: 'לבדיקה', ungraded: 'לא נבדק' } as const;

function copyButton(label: string, k: string, text: string, done: string): HTMLButtonElement {
  return el('button', { class: 'btn small', type: 'button', 'data-k': k, onclick: () => void copyText(text).then(() => toast(done)) }, label);
}

function rowEl(r: MoodleRow): HTMLElement {
  const grade = r.grade === undefined ? '' : String(Math.round(r.grade * 100) / 100);
  return el(
    'tr',
    { 'data-k': 'moodle-row', 'data-status': r.status, 'data-id': r.participantId, class: r.status === 'graded' ? '' : 'row-warn' },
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

function content(data: MoodleEntries, selected: string, select: (dept: string) => void): HTMLElement[] {
  const course = data.courses.find((c) => c.dept === selected) ?? data.courses[0];
  const sections = [
    titledList('לא הגישו', 'no-submission', data.noSubmission.map((s) => `${s.name} · ${s.participantId} · ${s.dept}`)),
    titledList('לא זוהו', 'unmatched', data.unmatched.map((u) => [u.name, u.id, `הגשה ${u.submissionId}`, u.reason].filter(Boolean).join(' · '))),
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
  const body = el('div', { class: 'moodle-page list-page' });
  const publish = publishPanel(ex);
  panel.append(publish.node, el('p', { class: 'error', role: 'note', 'data-k': 'notify-banner' }, NOTIFY_BANNER), body);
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
  const offs = [onEvent('changed', () => void load()), publish.dispose];
  return () => offs.forEach((off) => off());
}
