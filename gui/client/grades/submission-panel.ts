// The collapsible "ההגשה" panel of a group: the PDF, its ERD images, the members, the student's files and how the SQL ran.
// Loaded when it is first opened. Everything from the student or the AI (SQL, errors, notes) is shown as text.
import type { SubmissionDetails, SubmissionSql } from '../../shared/submission';
import { api, ApiError } from '../api';
import { el, loading, toast, type Child } from '../dom';

type Statement = SubmissionSql['statements'][number];

const fileUrl = (exercise: string, id: string, rel: string) => `/files/work/${encodeURIComponent(exercise)}/${encodeURIComponent(id)}/${rel.split('/').map(encodeURIComponent).join('/')}`;
const firstLine = (sql: string) => sql.trim().split(/\r?\n/)[0].slice(0, 200);

/** The status cell: ✓ ran, ⟳ ran after a translation from another dialect, ⏱ stopped after 10 seconds, ✗ failed. */
function statusOf(s: Statement): { mark: string; label: string; cls: string } {
  if (s.timedOut) return { mark: '⏱', label: 'לא הסתיימה תוך 10 שניות', cls: 'timeout' };
  if (s.ok && s.dialect) return { mark: `⟳ ${s.dialect}`, label: `הורצה אחרי תרגום מ-${s.dialect}`, cls: 'dialect' };
  if (s.ok) return { mark: '✓', label: 'הורצה', cls: 'ok' };
  return { mark: '✗', label: 'נכשלה', cls: 'fail' };
}

function statementRow(s: Statement): HTMLElement {
  const status = statusOf(s);
  const tags = [s.unverified ? 'לא אומת מול ה-PDF' : '', s.uncounted ? 'לא נספר (DML)' : '', s.retried ? 'הורצה בסבב שני' : ''].filter(Boolean);
  return el(
    'tr',
    { class: `stmt ${status.cls}`, 'data-k': `stmt-${s.index}` },
    el('td', { class: 'num' }, String(s.index + 1)),
    el('td', { class: 'status', title: status.label }, el('span', { 'data-role': 'status' }, status.mark)),
    el(
      'td',
      { class: 'sql' },
      el('code', { dir: 'ltr', title: s.sql }, firstLine(s.sql)),
      tags.map((t) => el('span', { class: 'mark' }, t)),
      // A failed run's translation is information only: the statement still failed.
      s.transpiled ? el('details', {}, el('summary', {}, s.ok ? `התרגום שהורץ (מ-${s.dialect ?? 'תחביר אחר'})` : `ניסיון תרגום מ-${s.dialect ?? 'תחביר אחר'} (נכשל גם הוא)`), el('pre', { dir: 'ltr' }, s.transpiled)) : null,
    ),
    el('td', { class: 'err', dir: 'auto' }, s.error ?? ''),
    el('td', { class: 'cause', dir: 'auto' }, s.cause ?? ''),
  );
}

function sqlSection(sql: SubmissionSql): HTMLElement {
  return el(
    'section',
    { class: 'sub-sql', 'data-k': 'sql' },
    el('h4', {}, 'הרצת ה-SQL'),
    el('p', { class: 'label' }, sql.source ? `מקור ה-SQL: ${sql.source}` : null, sql.removed.length ? ` · הוסרו ${sql.removed.length} פקודות הגדרת מסד נתונים` : null),
    sql.error ? el('p', { class: 'error', role: 'alert', dir: 'auto' }, sql.error) : null,
    sql.statements.length
      ? el(
          'table',
          { class: 'sql-table' },
          el('thead', {}, el('tr', {}, ['#', 'סטטוס', 'פקודה', 'שגיאה', 'סיבה לפי ה-AI'].map((h) => el('th', {}, h)))),
          el('tbody', {}, sql.statements.map(statementRow)),
        )
      : el('p', { class: 'placeholder' }, 'לא הורצו פקודות SQL.'),
  );
}


const REGRADE_HINT = 'החברים עודכנו. הערות הנוהל שתלויות בהרכב ההגשה (למשל גודל הקבוצה) ובדיקות השותפים יתעדכנו רק אחרי בדיקה מחדש.';
const messageOf = (error: unknown, fallback: string) => (error instanceof ApiError ? error.message : fallback);

/** The members of the group as chips (✕ removes one) and an input offering the roster's names; each change saves the whole list (pairs.json replaces the members). */
function membersEditor(exercise: string, id: string, members: SubmissionDetails['members'], reload: (note?: string) => void, note?: string): HTMLElement {
  const url = `/api/exercises/${encodeURIComponent(exercise)}`;
  const current = members.flatMap((m) => (m.participantId ? [m.participantId] : []));
  let roster: Promise<{ participantId: string; name: string; dept: string }[]> | undefined;
  const datalist = el('datalist', { id: `roster-${id}` });
  const input = el('input', { type: 'text', list: datalist.id, placeholder: 'הוספת חבר/ה לפי שם', 'data-k': 'member-input', 'aria-label': 'הוספת חבר/ה להגשה', dir: 'auto' });
  const loadRoster = () =>
    (roster ??= api<{ students: { participantId: string; name: string; dept: string }[] }>('GET', `${url}/roster`).then(
      (r) => {
        datalist.replaceChildren(...r.students.map((s) => el('option', { value: s.name }, `${s.dept} · ${s.participantId}`)));
        return r.students;
      },
      (error: unknown) => {
        roster = undefined;
        throw error;
      },
    ));
  const save = async (ids: string[]): Promise<void> => {
    try {
      const { regrade } = await api<{ regrade: boolean }>('PUT', `${url}/submissions/${encodeURIComponent(id)}/members`, { participantIds: ids });
      toast('חברי ההגשה נשמרו');
      reload(regrade ? REGRADE_HINT : undefined);
    } catch (error) {
      toast(messageOf(error, 'שמירת החברים נכשלה'));
    }
  };
  const add = async (): Promise<void> => {
    const name = input.value.trim();
    if (!name) return;
    let students;
    try {
      students = await loadRoster();
    } catch (error) {
      toast(messageOf(error, 'טעינת רשימת הסטודנטים נכשלה'));
      return;
    }
    const found = students.filter((s) => s.name === name);
    if (found.length !== 1) {
      toast(found.length ? 'יש כמה סטודנטים בשם הזה' : 'השם לא נמצא ברשימת Moodle');
      return;
    }
    if (!current.includes(found[0].participantId)) await save([...current, found[0].participantId]);
    else input.value = '';
  };
  input.addEventListener('focus', () => void loadRoster().catch(() => {}), { once: true });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      void add();
    }
  });
  return el(
    'div',
    { class: 'sub-members', 'data-k': 'members' },
    el('h4', {}, 'חברי ההגשה'),
    members.length
      ? el(
          'ul',
          { class: 'chips' },
          members.map((m) =>
            m.participantId
              ? el(
                  'li',
                  { class: 'chip', 'data-matched': 'true', 'data-id': m.participantId },
                  el('span', { dir: 'auto' }, m.name),
                  el('button', { class: 'btn small ghost', type: 'button', 'data-k': 'member-remove', 'aria-label': `הסרת ${m.name}`, disabled: current.length < 2, onclick: () => void save(current.filter((x) => x !== m.participantId)) }, '✕'),
                )
              : el(
                  'li',
                  { class: 'unmatched', 'data-matched': 'false' },
                  el('span', { dir: 'auto' }, m.name),
                  m.idNumber ? el('span', { class: 'num label' }, ` ${m.idNumber}`) : null,
                  el('span', { class: 'mark' }, 'לא נמצא ברשימת Moodle'),
                ),
          ),
        )
      : el('p', { class: 'label' }, 'אין חברים ידועים'),
    el('div', { class: 'member-add' }, input, datalist, el('button', { class: 'btn small', type: 'button', 'data-k': 'member-add', onclick: () => void add() }, 'הוספה')),
    el('p', { class: 'label' }, 'השמירה מחליפה את כל חברי ההגשה ברשימה שמוצגת (שותפים שלא נמצאו ברשימת Moodle לא נשמרים).'),
    note ? el('p', { class: 'warning', role: 'status', 'data-k': 'regrade-note' }, note) : null,
  );
}

function content(exercise: string, id: string, d: SubmissionDetails, reload: (note?: string) => void, note?: string): Child[] {
  const pdf = d.pdf
    ? el('a', { class: 'btn small', href: fileUrl(exercise, id, 'main.pdf'), target: '_blank', rel: 'noopener', 'data-k': 'open-pdf' }, 'פתיחת ה-PDF')
    : el('span', { class: 'label' }, 'אין קובץ PDF');
  const ocr = d.pages.filter((p) => p.source === 'ocr').length;
  return [
    el('div', { class: 'sub-top' }, pdf, d.pages.length ? el('span', { class: 'label' }, `${d.pages.length} עמודים${ocr ? ` (${ocr} מזוהים מתמונה, OCR)` : ''}`) : null),
    d.notes.length ? el('ul', { class: 'sub-notes' }, d.notes.map((n) => el('li', {}, n))) : null,
    d.images.length
      ? el(
          'div',
          { class: 'thumbs', 'data-k': 'images', 'aria-label': 'תמונות מה-PDF' },
          d.images.map((name) => {
            const url = fileUrl(exercise, id, `images/${name}`);
            return el('a', { href: url, target: '_blank', rel: 'noopener', title: name }, el('img', { src: url, alt: `תמונה ${name}`, loading: 'lazy' }));
          }),
        )
      : null,
    membersEditor(exercise, id, d.members, reload, note),
    d.files.length
      ? el('div', { class: 'sub-files' }, el('h4', {}, 'קבצי הסטודנט'), el('ul', {}, d.files.map((f) => el('li', {}, el('a', { href: fileUrl(exercise, id, f), target: '_blank', rel: 'noopener', dir: 'auto' }, f)))))
      : null,
    d.sql ? sqlSection(d.sql) : null,
  ];
}

/** The panel for submission `id` of `exercise`; it fetches its data the first time it is opened. */
export function submissionPanel(exercise: string, id: string): HTMLElement {
  const body = el('div', { class: 'sub-body' });
  let started = false;
  const panel = el('details', { class: 'submission', 'data-k': 'submission' }, el('summary', {}, 'ההגשה'), body);
  const load = (note?: string) =>
    api<SubmissionDetails>('GET', `/api/exercises/${encodeURIComponent(exercise)}/submissions/${encodeURIComponent(id)}`).then(
      (d) => body.replaceChildren(el('div', { class: 'sub-content' }, content(exercise, id, d, load, note))),
      (error: unknown) => {
        started = false; // closing and opening it again tries again
        body.replaceChildren(el('p', { class: 'error', role: 'alert' }, messageOf(error, 'טעינת פרטי ההגשה נכשלה')));
      },
    );
  panel.addEventListener('toggle', () => {
    if (!panel.open || started) return;
    started = true;
    body.replaceChildren(loading('טוען את פרטי ההגשה…'));
    void load();
  });
  return panel;
}
