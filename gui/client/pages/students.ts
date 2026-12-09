/**
 * The students page: every exercise's groups, from the names and ID numbers in the submissions' PDFs, with what
 * conflicts or is missing at the top. It only displays: each problem links to its group in the grades tab, where the
 * members editor fixes it.
 */
import type { GroupMember, StudentGroup, StudentIssue, StudentsOverview, SubmissionRef } from '../../../grader/students';
import { api, ApiError } from '../api';
import { el, loading, titledList } from '../dom';
import { onEvent } from '../events';
import type { Page } from '../main';

const same = (a: SubmissionRef, b: SubmissionRef) => a.exercise === b.exercise && a.submissionId === b.submissionId;

const groupLink = (r: SubmissionRef): HTMLAnchorElement =>
  el('a', { href: `#/ex/${encodeURIComponent(r.exercise)}/grades/${encodeURIComponent(r.submissionId)}/doc`, 'data-k': 'group-link', class: 'num' }, `${r.exercise} · ${r.submissionId}`);

function memberEl(m: GroupMember): HTMLElement {
  const details = [m.dept, m.idNumbers.length ? `ת״ז ${m.idNumbers.join(', ')}` : 'אין ת״ז', m.pdfNames.length ? `במסמך: ${m.pdfNames.join(', ')}` : ''].filter(Boolean);
  return el(
    'div',
    { class: 'member', 'data-k': 'member' },
    el('span', { dir: 'auto' }, m.name),
    m.inRoster ? null : el('span', { class: 'mark' }, 'לא ברשימת Moodle'),
    el('div', { class: 'placeholder', dir: 'auto' }, details.join(' · ')),
  );
}

function groupRow(g: StudentGroup, issues: StudentIssue[]): HTMLElement {
  const own = issues.filter((i) => i.refs.some((r) => g.submissions.some((s) => same(r, s))));
  return el(
    'tr',
    { 'data-k': 'group-row', 'data-id': g.submissions.map((s) => s.submissionId).join(' '), class: own.length ? 'row-warn' : '' },
    el('td', {}, g.members.length ? g.members.map(memberEl) : el('span', { class: 'placeholder' }, 'אין חברים'), own.map((i) => el('div', { class: 'reason', 'data-k': 'reason', dir: 'auto' }, i.text))),
    el('td', { class: 'num' }, g.members.length),
    el('td', {}, g.submissions.map((s) => el('span', { class: 'sub' }, groupLink(s)))),
  );
}

function content(data: StudentsOverview): (HTMLElement | null)[] {
  const people = data.groups.reduce((n, g) => n + g.members.length, 0);
  return [
    el('p', { class: 'placeholder', 'data-k': 'summary' }, `${data.groups.length} קבוצות · ${people} סטודנטים`),
    data.issues.length
      ? titledList('בעיות', 'issues', data.issues.map((i) => [el('span', { dir: 'auto' }, i.text), el('span', { class: 'refs' }, i.refs.map(groupLink))]))
      : el('p', { 'data-k': 'no-issues' }, 'לא נמצאו בעיות בשמות ובת״ז.'),
    data.groups.length
      ? el(
          'section',
          {},
          el('h3', {}, 'קבוצות'),
          el(
            'table',
            { class: 'table students-table' },
            el('thead', {}, el('tr', {}, ['חברי הקבוצה', 'מספר', 'הגשות'].map((h) => el('th', {}, h)))),
            el('tbody', {}, data.groups.map((g) => groupRow(g, data.issues))),
          ),
        )
      : el('p', { class: 'placeholder' }, 'עדיין אין הגשות.'),
    ...data.noSubmission.map((x) => titledList(`לא הגישו – ${x.exercise}`, 'no-submission', x.students.map((s) => `${s.name} · ${s.participantId} · ${s.dept}`))),
  ];
}

export const studentsPage: Page = async (main) => {
  document.title = 'סטודנטים · לוח בקרה';
  const body = el('div', { class: 'students-page list-page' });
  main.append(el('h1', {}, 'סטודנטים'), body);
  const load = async () => {
    try {
      const data = await api<StudentsOverview>('GET', '/api/students');
      body.replaceChildren(...content(data).filter((x): x is HTMLElement => !!x));
    } catch (error) {
      body.replaceChildren(el('p', { class: 'error', role: 'alert' }, error instanceof ApiError ? error.message : 'טעינת רשימת הסטודנטים נכשלה'));
    }
  };
  body.append(loading('טוען את רשימת הסטודנטים…'));
  await load();
  const off = onEvent('changed', (e) => e.what === 'submissions' && void load());
  return off;
};
