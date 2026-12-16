// The grades tab's comments-table dialog (ported from the standalone grades viewer): change a comment's text or points for
// every group (a per-unit comment's points per item and cap), add hand comments (numbered from 201), delete them, and
// list the groups that have a comment.
import { pointsLabel, type Comment } from '../../../grader/comments';
import { NO_COURSE } from '../../../grader/courses';
import { el, fmt, icon, numberValue, plural, swap, toast } from '../dom';
import type { GradesModel } from './model';

type SortKey = 'no' | 'text' | 'points' | 'uses';

export interface PoolOptions {
  model: GradesModel;
  /** Call after an op of the model, with what it returned (true: something changed). */
  changed(didChange: boolean): void;
  /** Closes the dialog and lists the groups that have comment `no`. */
  showGroups(no: number): void;
}

export interface Pool {
  dialog: HTMLDialogElement;
  /** Draws the rows again (after a change, while the dialog is open). */
  render(): void;
  open(): void;
  /** Opens the table on one comment, to change its text or points for every group. */
  editComment(no: number): void;
  close(): void;
}

export function createPool({ model, changed, showGroups }: PoolOptions): Pool {
  let sort: { key: SortKey; dir: number } = { key: 'no', dir: 1 };
  let focus: number | undefined;

  const search = el('input', { class: 'field', type: 'search', id: 'pool-search', placeholder: 'חיפוש הערה: מספר, כמה מספרים (12, 15) או טקסט', 'aria-label': 'חיפוש הערה' });
  const onlyUsed = el('input', { type: 'checkbox', id: 'pool-used' });
  const header = (key: SortKey, label: string, cls?: string) => el('th', { 'data-sort': key, class: cls }, el('button', { type: 'button' }, label));
  const head = el(
    'thead',
    { id: 'pool-head' },
    el('tr', {}, header('no', 'מס׳'), header('text', 'תוכן ההערה'), header('points', 'הורדה'), header('uses', 'בשימוש', 'c-uses-h'), el('th')),
  );
  let rows = el('tbody', { id: 'pool-rows' });
  const newText = el('input', { class: 'field', id: 'pool-new-text', required: true, placeholder: 'תוכן ההערה' });
  const newPoints = el('input', { class: 'field num', id: 'pool-new-points', type: 'number', min: '0', step: 'any', value: '1', required: true });
  const addForm = el(
    'form',
    { class: 'dlg-foot', id: 'pool-add' },
    el('label', {}, 'הערה חדשה', newText),
    el('label', {}, 'הורדה', newPoints),
    el('button', { class: 'btn primary', type: 'submit' }, 'הוספה לטבלה'),
  );
  const dialog = el(
    'dialog',
    { id: 'pool', 'aria-labelledby': 'pool-title' },
    el(
      'div',
      { class: 'dlg' },
      el(
        'div',
        { class: 'dlg-head' },
        el('h2', { id: 'pool-title' }, 'טבלת הערות'),
        el('button', { class: 'icon-btn', type: 'button', id: 'pool-close', 'aria-label': 'סגירה', onclick: () => dialog.close() }, icon('x')),
      ),
      el('div', { class: 'dlg-tools' }, search, el('label', { class: 'btn small ghost' }, onlyUsed, ' רק הערות בשימוש')),
      el('div', { class: 'dlg-body' }, el('table', { class: 'pool' }, head, rows)),
      addForm,
    ),
  );

  /** How many of each course's groups have comment `no`, when the groups come from several courses (ללא קורס only when it has some). */
  function courseUses(no: number): HTMLElement | null {
    const { courses } = model.view;
    if (!courses.length) return null;
    const byCourse = model.view.courseUses.get(no);
    const counts = courses.map((course) => [course, byCourse?.get(course) ?? 0] as const).filter(([course, n]) => n || course !== NO_COURSE);
    return el('ul', { class: 'course-uses', 'data-k': `cu-${no}` }, counts.map(([course, n]) => el('li', {}, `${course}: `, el('span', { class: 'num' }, String(n)))));
  }

  /** A number field for one of a comment's values; a value that isn't a number puts the field back. */
  function pointsField(value: number, k: string, label: string, set: (value: number) => boolean): HTMLInputElement {
    const input = el('input', { class: 'field num', type: 'number', min: '0', step: 'any', value: fmt(value), 'data-k': k, 'aria-label': label });
    input.addEventListener('change', () => {
      const typed = numberValue(input);
      if (typed === undefined || Number.isNaN(typed)) {
        input.value = fmt(value);
        return;
      }
      changed(set(typed));
    });
    return input;
  }

  function row(c: Comment, base: Comment | undefined): HTMLTableRowElement {
    const edit = model.edits.comments?.[c.no];
    const pointsChanged = edit?.points !== undefined || edit?.max !== undefined;
    const isChanged = !base || edit?.text !== undefined || pointsChanged;
    const uses = model.view.uses.get(c.no) ?? 0;
    const text = el('textarea', { class: 'field', rows: '1', 'data-k': `ct-${c.no}`, 'aria-label': `תוכן הערה ${c.no}`, value: c.text });
    text.addEventListener('change', () => {
      const value = text.value.trim();
      if (!value) {
        text.value = c.text;
        return;
      }
      changed(model.ops.setCommentText(c.no, value));
    });
    text.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        text.blur();
      }
    });
    const perItem = pointsField(c.points, `cp-${c.no}`, c.perUnit ? `הורדה לכל פריט בהערה ${c.no}` : `הורדה בהערה ${c.no}`, (v) => model.ops.setCommentPoints(c.no, v));
    // A per-unit comment: its points per item and its cap; each group's deduction counts its own items.
    const points = c.perUnit
      ? el(
          'div',
          { class: 'unit-points', title: 'לכל הקבוצות: ההורדה בכל קבוצה מחושבת לפי מספר הפריטים שלה' },
          el('label', {}, perItem, el('span', {}, 'לכל פריט')),
          c.max !== undefined ? el('label', {}, pointsField(c.max, `cm-${c.no}`, `הורדה מרבית בהערה ${c.no}`, (v) => model.ops.setCommentMax(c.no, v)), el('span', {}, 'לכל היותר')) : null,
        )
      : perItem;
    const original =
      base && isChanged
        ? [edit?.text !== undefined ? `במקור: ${base.text}` : null, pointsChanged ? `הורדה במקור: ${pointsLabel(base)}` : null].filter(Boolean).join(' · ')
        : '';
    const remove = () => {
      if (uses && !confirm(`הערה ${c.no} תוסר גם מ-${plural(uses, 'קבוצה אחת', 'קבוצות')}. למחוק?`)) return;
      changed(model.ops.deleteComment(c.no));
    };
    return el(
      'tr',
      { class: `${isChanged ? 'changed' : ''} ${focus === c.no ? 'focus' : ''}`.trim() },
      el('td', { class: 'c-no num' }, String(c.no)),
      el('td', {}, text, original ? el('span', { class: 'orig' }, original) : null, !base ? el('span', { class: 'orig' }, 'נוספה ידנית') : null),
      el('td', {}, points),
      el(
        'td',
        { class: 'uses' },
        uses
          ? [
              el('button', { class: 'btn small ghost', type: 'button', title: 'הצגת הקבוצות', onclick: () => showGroups(c.no) }, plural(uses, 'קבוצה אחת', 'קבוצות')),
              courseUses(c.no),
            ]
          : el('span', { class: 'label' }, '—'),
      ),
      el(
        'td',
        { class: 'row-actions' },
        base && isChanged
          ? el('button', { class: 'icon-btn', type: 'button', title: 'החזרת הנוסח וההורדה המקוריים', 'aria-label': `שחזור הערה ${c.no}`, 'data-k': `cr-${c.no}`, onclick: () => changed(model.ops.resetComment(c.no)) }, icon('reset'))
          : null,
        !base ? el('button', { class: 'icon-btn danger', type: 'button', title: 'מחיקה מהטבלה', 'aria-label': `מחיקת הערה ${c.no}`, onclick: remove }, icon('trash')) : null,
      ),
    );
  }

  function render(): void {
    const q = search.value.trim().toLowerCase();
    const baseByNo = new Map(Object.values(model.base.comments).map((c) => [c.no, c]));
    const { key, dir } = sort;
    const value = (c: Comment): string | number => (key === 'uses' ? (model.view.uses.get(c.no) ?? 0) : c[key]);
    const compare = (a: Comment, b: Comment) => {
      const x = value(a);
      const y = value(b);
      return dir * (typeof x === 'string' ? x.localeCompare(String(y), 'he') : x - Number(y)) || a.no - b.no;
    };
    for (const th of head.querySelectorAll<HTMLElement>('th[data-sort]')) {
      if (th.dataset.sort === key) th.setAttribute('aria-sort', dir > 0 ? 'ascending' : 'descending');
      else th.removeAttribute('aria-sort');
    }
    const list = model.view.comments
      .filter((c) => {
        if (onlyUsed.checked && !model.view.uses.get(c.no)) return false;
        if (!q) return true;
        // "12, 15" (as in the "מספרי הערות" column) is exactly those comments.
        if (/^[#\d\s,]+$/.test(q) && q.includes(',')) return q.split(',').some((n) => n.replace(/[#\s]/g, '') === String(c.no));
        // "#12" is exactly comment 12, "12" every number that starts with it.
        if (/^#\s*\d+$/.test(q)) return c.no === Number(q.replace(/[#\s]/g, ''));
        return /^\d+$/.test(q) ? String(c.no).startsWith(q) : c.text.toLowerCase().includes(q);
      })
      .sort(compare)
      .map((c) => row(c, baseByNo.get(c.no)));
    const next = el('tbody', { id: 'pool-rows' }, list.length ? list : el('tr', {}, el('td', { colspan: '5', class: 'empty' }, 'אין הערות שמתאימות לחיפוש.')));
    swap(rows, next);
    rows = next;
  }

  function open(): void {
    render();
    if (!dialog.open) dialog.showModal();
    search.focus();
  }

  function editComment(no: number): void {
    search.value = `#${no}`;
    onlyUsed.checked = false;
    focus = no;
    render();
    if (!dialog.open) dialog.showModal();
    const text = rows.querySelector<HTMLTextAreaElement>(`[data-k="ct-${no}"]`);
    text?.focus();
    text?.select();
  }

  head.addEventListener('click', (e) => {
    const th = (e.target as Element).closest<HTMLElement>('th[data-sort]');
    if (!th) return;
    const key = th.dataset.sort as SortKey;
    // Numbers sort from the largest on the first click (most deducted, most used); number and text from the start.
    const first = key === 'points' || key === 'uses' ? -1 : 1;
    sort = sort.key === key ? { key, dir: -sort.dir } : { key, dir: first };
    render();
  });
  search.addEventListener('input', render);
  onlyUsed.addEventListener('change', render);
  // Opened on one comment: the next opening shows the whole table again.
  dialog.addEventListener('close', () => {
    if (focus !== undefined) search.value = '';
    focus = undefined;
  });
  dialog.addEventListener('click', (e) => {
    if (e.target === dialog) dialog.close();
  });
  addForm.addEventListener('submit', (e) => {
    e.preventDefault();
    const text = newText.value.trim();
    const points = numberValue(newPoints);
    if (!text || points === undefined || Number.isNaN(points)) return;
    const no = model.ops.addComment(text, points);
    changed(true);
    newText.value = '';
    toast(`הערה ${no} נוספה לטבלה`);
  });

  return { dialog, render, open, editComment, close: () => dialog.close() };
}
