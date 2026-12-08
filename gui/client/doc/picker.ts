// The document view's comment picker: which comment a pin or a box is for. The group's comments come first, then its
// pending AI suggestions (placing one never accepts it), then a search of the comments table.
import type { Comment } from '../../../grader/comments';
import { el, fmt, num } from '../dom';
import { searchComments } from '../grades/group-body';
import type { GroupView } from '../grades/model';

export interface PickerOptions {
  g: GroupView;
  comments: Comment[];
  /** Comment numbers left out of the group's lists (those that already have a pin). */
  placed: Set<number>;
  /** Offer "ללא הערה" (a box needs no comment). */
  allowNone: boolean;
  onPick(no: number | undefined): void;
}

let close: (() => void) | undefined;

export function closePicker(): void {
  close?.();
}

export function openPicker(at: DOMRect, opts: PickerOptions): void {
  closePicker();
  const { g } = opts;
  const pending = g.suggestions.filter((s) => s.status === 'pending');
  const onGroup = new Set([...g.r.flags.map((f) => f.no), ...pending.map((s) => s.no)]);

  const pick = (no: number | undefined) => {
    closePicker();
    opts.onPick(no);
  };
  const option = (no: number, text: string, side: string) =>
    el('li', {}, el('button', { type: 'button', class: 'pick', 'data-k': `pick-${no}`, onclick: () => pick(no) }, num(no, 'no'), el('span', { class: 'pick-text', dir: 'auto' }, text), el('span', { class: 'num pick-side' }, side)));
  const list = (title: string, items: HTMLLIElement[]) => (items.length ? [el('p', { class: 'pick-title' }, title), el('ul', { class: 'pick-list' }, ...items)] : []);

  const results = el('ul', { class: 'pick-list' });
  const search = el('input', { class: 'field', type: 'search', 'data-k': 'pick-search', placeholder: 'חיפוש בטבלת ההערות: מספר או טקסט', 'aria-label': 'חיפוש הערה', autocomplete: 'off' });
  search.addEventListener('input', () => {
    const found = searchComments(opts.comments, search.value, onGroup);
    results.replaceChildren(...found.map((c) => option(c.no, c.text, c.perUnit ? `${fmt(c.points)} לפריט` : `−${fmt(c.points)}`)));
    if (search.value.trim() && !found.length) results.append(el('li', { class: 'o-none' }, 'אין הערה כזו (או שהיא כבר קיימת בקבוצה)'));
  });

  const box = el(
    'div',
    { class: 'picker', role: 'dialog', 'aria-label': 'בחירת הערה' },
    el('strong', {}, 'לאיזו הערה?'),
    ...list('הערות הקבוצה', g.r.flags.filter((f) => !opts.placed.has(f.no)).map((f) => option(f.no, f.text, `−${fmt(f.points)}`))),
    ...list('הצעות AI שלא אושרו (המיקום בלבד)', pending.filter((s) => !opts.placed.has(s.no)).map((s) => option(s.no, s.text, 'AI'))),
    search,
    results,
    el(
      'div',
      { class: 'card-actions' },
      opts.allowNone ? el('button', { class: 'btn small', type: 'button', 'data-k': 'pick-none', onclick: () => pick(undefined) }, 'ללא הערה') : null,
      el('button', { class: 'btn small ghost', type: 'button', 'data-k': 'pick-cancel', onclick: closePicker }, 'ביטול'),
    ),
  );
  document.body.append(box);
  const width = Math.min(380, innerWidth - 16);
  box.style.width = `${width}px`;
  box.style.left = `${Math.max(8, Math.min(innerWidth - width - 8, at.left + at.width / 2 - width / 2))}px`;
  const below = at.bottom + 8;
  box.style.top = `${below + box.offsetHeight > innerHeight - 8 ? Math.max(8, at.top - box.offsetHeight - 8) : below}px`;
  // A keyboard comes with a fine pointer; on the tablet the on-screen keyboard would cover the page.
  if (matchMedia('(pointer: fine)').matches) search.focus();

  const onOutside = (e: Event) => {
    if (!box.contains(e.target as Node)) closePicker();
  };
  const onEscape = (e: KeyboardEvent) => {
    if (e.key === 'Escape') closePicker();
  };
  document.addEventListener('pointerdown', onOutside, true);
  document.addEventListener('keydown', onEscape, true);
  close = () => {
    close = undefined;
    box.remove();
    document.removeEventListener('pointerdown', onOutside, true);
    document.removeEventListener('keydown', onEscape, true);
  };
}
