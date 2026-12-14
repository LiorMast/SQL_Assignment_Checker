// The document view's comment bank: the whole comments table (with the hand edits and the hand-added comments) under
// the group's panel. + adds a comment to the group, ✎ opens the comments-table dialog on it, and its grip drags it onto
// a page as a pin. A tap on its text selects it, for the next tap on a page to place it there. Built once and kept
// across redraws, so its search box keeps its text and focus.
import { pointsLabel, type Comment } from '../../../grader/comments';
import { el, icon, num, overlayRoot } from '../dom';
import { searchComments } from '../grades/group-body';
import type { GradesModel, GroupView } from '../grades/model';
import type { Pool } from '../grades/pool';

export interface BankOptions {
  model: GradesModel;
  pool: Pool;
  /** + : the comment goes on the shown group. */
  add(no: number): void;
  /** A comment dropped at a screen point (a pin there, if it is on a page). */
  dropAt(no: number, clientX: number, clientY: number): void;
  /** A tap on a comment's text selected it (or undefined: unselected it). */
  onSelect(no: number | undefined): void;
}

export interface Bank {
  element: HTMLElement;
  /** Draws the rows again for the group shown (after any change of the model). */
  render(g: GroupView | undefined): void;
  /** The comment selected to be placed on the next tap on a page. */
  selected(): number | undefined;
  select(no: number | undefined): void;
}

const GROUPS: { title: string; from: number; to: number }[] = [
  { title: 'הערות התרגיל', from: 1, to: 100 },
  { title: 'הערות נוהל', from: 101, to: 200 },
  { title: 'הערות שנוספו ידנית', from: 201, to: Infinity },
];
/** px: a grip that moved less was not dragged. */
const DRAG = 10;

export function createBank(opts: BankOptions): Bank {
  let shown: GroupView | undefined;
  let selected: number | undefined;
  const search = el('input', { class: 'field', type: 'search', 'data-k': 'bank-search', placeholder: 'חיפוש: מספר או טקסט', 'aria-label': 'חיפוש בטבלת ההערות', autocomplete: 'off' });
  const list = el('div', { class: 'bank-list' });
  const element = el(
    'section',
    { class: 'bank', 'aria-label': 'טבלת ההערות' },
    el('div', { class: 'bank-head' }, el('h3', {}, 'טבלת ההערות'), el('button', { class: 'btn small', type: 'button', 'data-k': 'bank-table', onclick: () => opts.pool.open() }, icon('pen'), 'עריכת הטבלה')),
    search,
    list,
  );

  function row(c: Comment, g: GroupView | undefined): HTMLElement {
    const flagged = !!g?.r.flags.some((f) => f.no === c.no);
    const pending = !flagged && !!g?.suggestions.some((s) => s.no === c.no && s.status === 'pending');
    const grip = el('button', { class: 'bank-grip', type: 'button', 'data-k': `bank-grip-${c.no}`, 'aria-label': `גרירת הערה ${c.no} לעמוד`, title: 'גרירה לעמוד' }, '⠿');
    dragFrom(grip, c);
    const points = pointsLabel(c);
    const on = selected === c.no;
    return el(
      'li',
      { class: `bank-row${on ? ' selected' : ''}`, 'data-k': `bank-${c.no}` },
      grip,
      el(
        'button',
        { class: 'bank-pick', type: 'button', 'data-k': `bank-pick-${c.no}`, 'aria-pressed': String(on), title: on ? 'ביטול הבחירה' : 'בחירה, ואז הקשה על הדף למיקום', onclick: () => pickRow(c.no) },
        num(c.no, 'no'),
        el('span', { class: 'bank-text', dir: 'auto' }, c.text),
      ),
      el('span', { class: 'num bank-points' }, typeof points !== 'number' ? points : points ? `−${points}` : '0'),
      flagged || pending ? el('span', { class: 'bank-on' }, flagged ? 'בקבוצה' : 'הצעת AI') : null,
      g && !flagged && !pending
        ? el('button', { class: 'icon-btn', type: 'button', 'data-k': `bank-add-${c.no}`, 'aria-label': `הוספת הערה ${c.no} לקבוצה`, title: 'הוספה לקבוצה', onclick: () => opts.add(c.no) }, icon('plus'))
        : null,
      el('button', { class: 'icon-btn', type: 'button', 'data-k': `bank-edit-${c.no}`, 'aria-label': `עריכת הערה ${c.no}`, title: 'עריכה בטבלה', onclick: () => opts.pool.editComment(c.no) }, '✎'),
    );
  }

  /** The grip drags a copy of the comment; let go over a page, it becomes a pin there. */
  function dragFrom(grip: HTMLElement, c: Comment): void {
    grip.addEventListener('pointerdown', (down) => {
      if (down.pointerType === 'mouse' && down.button !== 0) return;
      down.preventDefault();
      try {
        grip.setPointerCapture(down.pointerId);
      } catch {
        // Not an active pointer (a synthetic event): the events still come to the grip.
      }
      let ghost: HTMLElement | undefined;
      const move = (e: PointerEvent) => {
        if (e.pointerId !== down.pointerId) return;
        if (!ghost && Math.hypot(e.clientX - down.clientX, e.clientY - down.clientY) > DRAG) {
          ghost = el('div', { class: 'bank-ghost', dir: 'auto' }, num(c.no, 'no'), ` ${c.text}`);
          overlayRoot().append(ghost);
        }
        if (ghost) ghost.style.translate = `${e.clientX}px ${e.clientY}px`;
      };
      const end = (e: PointerEvent) => {
        if (e.pointerId !== down.pointerId) return;
        removeEventListener('pointermove', move);
        removeEventListener('pointerup', end);
        removeEventListener('pointercancel', end);
        const dragged = !!ghost;
        ghost?.remove();
        if (dragged && e.type === 'pointerup') opts.dropAt(c.no, e.clientX, e.clientY);
      };
      // On the window: a redraw of the bank may take the grip away in the middle of the drag.
      addEventListener('pointermove', move);
      addEventListener('pointerup', end);
      addEventListener('pointercancel', end);
    });
  }

  /** A tap on a row's text selects it; a tap on the selected one unselects it. */
  function pickRow(no: number): void {
    select(selected === no ? undefined : no);
    opts.onSelect(selected);
  }

  function select(no: number | undefined): void {
    if (no === selected) return;
    selected = no;
    render(shown);
  }

  function render(g: GroupView | undefined): void {
    shown = g;
    const comments = opts.model.view.comments;
    const q = search.value.trim();
    const matching = q ? searchComments(comments, q, new Set(), comments.length) : [...comments].sort((a, b) => a.no - b.no);
    list.replaceChildren(
      ...GROUPS.flatMap(({ title, from, to }) => {
        const rows = matching.filter((c) => c.no >= from && c.no <= to);
        return rows.length ? [el('p', { class: 'bank-group-title' }, title), el('ul', { class: 'bank-rows' }, rows.map((c) => row(c, g)))] : [];
      }),
    );
    if (!list.childElementCount) list.append(el('p', { class: 'label' }, 'אין הערה כזו'));
  }
  search.addEventListener('input', () => render(shown));

  return { element, render, selected: () => selected, select };
}
