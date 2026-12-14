// A group's panel in the grades tab: the submission panel, the manual-review reasons, the AI's suggestions, the
// comments with their points and details, the adder, the grade and the group's actions. Used by the list (an open row)
// and by the document view.
import type { Comment } from '../../../grader/comments';
import { feedbackText } from '../../../grader/grade';
import { MEMBERS_CHANGED } from '../../../grader/moodle/result-members';
import { copyText, el, fmt, icon, num, numberValue, toast, type Child } from '../dom';
import type { GradesModel, GroupView } from './model';
import type { Pool } from './pool';
import { suggestionsSection } from './suggestions';

export const REVIEW = 'לבדיקה ידנית';

export interface GroupBodyDeps {
  model: GradesModel;
  ops: GradesModel['ops'];
  /** Call with what an op returned (true: something changed) and the group's name (none: redraw everything). */
  after(changed: boolean, name?: string): void;
  pool: Pool;
  checkAndNext(name: string): void;
  /** One submission panel per submission id, kept across redraws. */
  panelFor(g: GroupView): HTMLElement;
  /** Opens the group in the document view (the list's rows offer it; the document view itself doesn't). */
  openDoc?(name: string): void;
}

/**
 * The comments matching `query`: a number ("12" or "#12") matches by number prefix, the exact number first; text matches
 * anywhere in the comment's text. Comments in `exclude` are left out; at most `limit`.
 */
export function searchComments(comments: Comment[], query: string, exclude: Set<number>, limit = 12): Comment[] {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  const exact = /^#?\d+$/.test(q) ? Number(q.replace('#', '')) : null;
  return comments
    .filter((c) => !exclude.has(c.no) && (exact !== null ? String(c.no).startsWith(String(exact)) : c.text.toLowerCase().includes(q)))
    .sort((a, b) => (exact !== null ? (a.no === exact ? -1 : b.no === exact ? 1 : a.no - b.no) : a.no - b.no))
    .slice(0, limit);
}

export function groupBody(g: GroupView, deps: GroupBodyDeps): HTMLElement {
  const { ops, after } = deps;
  const body = el('div', { class: 'body' }, deps.panelFor(g));
  const reviewBox = reviewSection(g, deps);
  if (reviewBox) body.append(reviewBox);
  const suggestions = suggestionsSection(g, ops, after);
  if (suggestions) body.append(suggestions);

  const rows = [...g.r.flags.map((f) => flagRow(g, f, deps)), ...g.removed.map((f) => removedRow(g, f, deps))];
  if (rows.length) body.append(el('ul', { class: 'flags' }, rows));
  else if (g.r.graded) body.append(el('p', { class: 'clean' }, 'לא נמצאו הערות.'));

  body.append(adder(g, deps), gradeLine(g, deps));
  body.append(
    el(
      'div',
      { class: 'group-actions' },
      g.checked
        ? null
        : el('button', { class: 'btn small primary', type: 'button', 'data-k': 'check-next', onclick: () => deps.checkAndNext(g.name) }, icon('check'), 'סימון כנבדק ומעבר לקבוצה הבאה'),
      deps.openDoc ? el('button', { class: 'btn small', type: 'button', 'data-k': 'open-doc', onclick: () => deps.openDoc!(g.name) }, icon('pen'), 'בדיקה על הקובץ') : null,
      el('button', { class: 'btn small ghost', type: 'button', 'data-k': 'copy', onclick: () => void copyFeedback(g, deps.model) }, icon('copy'), 'העתקת משוב לסטודנט'),
      g.edited
        ? el('button', { class: 'btn small ghost danger', type: 'button', 'data-k': 'reset', onclick: () => after(ops.resetGroup(g.name), g.name) }, icon('reset'), 'שחזור לבדיקה האוטומטית')
        : null,
    ),
  );
  return body;
}

function reviewSection(g: GroupView, deps: GroupBodyDeps): HTMLElement {
  const { ops, after } = deps;
  const automatic = g.auto.review;
  const dismissed = g.ge?.dismissed ?? [];
  const notes = g.ge?.notes ?? [];
  const open = automatic.filter((r) => !dismissed.includes(r));
  const ungraded = !g.r.graded;
  if (!automatic.length && !notes.length && !ungraded && !g.stale) {
    return el('details', { class: 'reviews quiet' }, el('summary', {}, 'הוספת הערה לבודק'), noteRow(g, deps));
  }
  return el(
    'div',
    { class: 'reviews' },
    el('strong', {}, ungraded ? 'לא נוצר ציון אוטומטי' : open.length || notes.length || g.stale ? REVIEW : 'הבדיקה הידנית הושלמה'),
    el(
      'ul',
      {},
      // Derived, so it can't be marked as handled: it goes away when a grade run makes the result agree with the members.
      g.stale ? el('li', {}, el('span', { dir: 'auto' }, MEMBERS_CHANGED)) : null,
      automatic.map((reason, i) => {
        const done = dismissed.includes(reason);
        return el(
          'li',
          { class: done ? 'done' : '' },
          el('span', { dir: 'auto' }, reason),
          el('button', { class: 'btn small', type: 'button', 'data-k': `rv-${i}`, onclick: () => after(ops.dismiss(g.name, reason, !done), g.name) }, done ? 'החזרה' : [icon('check'), 'טופל']),
        );
      }),
      notes.map((note, i) =>
        el(
          'li',
          {},
          el('span', { dir: 'auto' }, el('span', { class: 'note-tag' }, 'הערת בודק:'), note),
          el('button', { class: 'icon-btn', type: 'button', 'aria-label': 'מחיקת ההערה', 'data-k': `note-${i}`, onclick: () => after(ops.removeNote(g.name, i), g.name) }, icon('x')),
        ),
      ),
    ),
    noteRow(g, deps),
    el(
      'div',
      { class: 'review-actions' },
      ungraded ? el('button', { class: 'btn small', type: 'button', 'data-k': 'graded', onclick: () => after(ops.setGraded(g.name), g.name) }, 'קביעת ציון לפי ההערות') : null,
      open.length + notes.length > 1 || (open.length && notes.length)
        ? el('button', { class: 'btn small', type: 'button', 'data-k': 'all-done', onclick: () => after(ops.dismissAll(g.name), g.name) }, icon('check'), 'סימון הכול כנבדק')
        : null,
    ),
  );
}

function noteRow(g: GroupView, { ops, after }: GroupBodyDeps): HTMLElement {
  const input = el('input', { class: 'field', 'data-k': 'note', 'data-keep': true, placeholder: 'הערה לבודק (לא מופיעה במשוב לסטודנט)', 'aria-label': 'הערה לבודק' });
  const add = () => {
    const note = input.value.trim();
    if (!note) return;
    input.value = '';
    after(ops.addNote(g.name, note), g.name);
  };
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      add();
    }
  });
  return el('div', { class: 'note-row' }, input, el('button', { class: 'btn small', type: 'button', onclick: add }, 'הוספה'));
}

function flagRow(g: GroupView, f: GroupView['r']['flags'][number], { model, ops, after, pool }: GroupBodyDeps): HTMLElement {
  const auto = g.autoFlags.find((a) => a.no === f.no);
  const fromAi = g.suggestions.some((x) => x.no === f.no && x.status === 'accepted');
  const own = g.ge?.flags?.[f.no];
  const comment = model.view.comments.find((c) => c.no === f.no);
  const changed = !auto || own?.points !== undefined || own?.detail !== undefined;
  const points = el('input', { type: 'number', min: '0', step: 'any', class: 'num', value: fmt(f.points), 'data-k': `pts-${f.no}`, 'aria-label': `הורדה בהערה ${f.no}` });
  points.addEventListener('change', () => {
    const value = numberValue(points);
    if (value === undefined || Number.isNaN(value)) {
      points.value = fmt(f.points);
      return;
    }
    after(ops.setPoints(g.name, f.no, value), g.name);
  });
  const detail = el('textarea', { class: 'detail', rows: '1', 'data-k': `detail-${f.no}`, placeholder: 'פירוט (לא חובה)', 'aria-label': `פירוט להערה ${f.no}`, value: f.detail ?? '' });
  detail.addEventListener('change', () => after(ops.setDetail(g.name, f.no, detail.value.trim()), g.name));
  detail.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      detail.blur();
    }
  });
  const marks: Child[] = [];
  if (!auto) marks.push('נוספה ידנית');
  if (fromAi) marks.push('מהצעת AI');
  if (auto && own?.points !== undefined && own.points !== auto.points) marks.push(['במקור ', num(`−${fmt(auto.points)}`)]);
  if (comment?.perUnit && comment.points) marks.push(`${fmt(comment.points)} לכל פריט${comment.max !== undefined ? `, עד ${fmt(comment.max)}` : ''}`);
  return el(
    'li',
    { class: `flag ${f.points ? '' : 'note'} ${changed ? 'changed' : ''}` },
    num(f.no, 'no'),
    el(
      'div',
      { class: 'text' },
      el('button', { class: 'ctext', type: 'button', title: 'עריכת ההערה בטבלת ההערות (לכל הקבוצות)', 'data-k': `ce-${f.no}`, onclick: () => pool.editComment(f.no) }, f.text, icon('pen', 'pen')),
      marks.map((m) => el('span', { class: 'mark' }, m)),
      detail,
    ),
    el('label', { class: 'pts-field' }, '−', points),
    el(
      'button',
      { class: 'icon-btn danger', type: 'button', title: 'הסרת ההערה', 'aria-label': `הסרת הערה ${f.no}`, 'data-k': `toggle-${f.no}`, onclick: () => after(ops.remove(g.name, f.no), g.name) },
      icon('trash'),
    ),
  );
}

function removedRow(g: GroupView, f: GroupView['removed'][number], { model, ops, after }: GroupBodyDeps): HTMLElement {
  return el(
    'li',
    { class: 'flag removed' },
    num(f.no, 'no'),
    el('div', { class: 'text' }, el('span', {}, model.view.comments.find((c) => c.no === f.no)?.text ?? f.text), el('span', { class: 'mark' }, 'הוסרה')),
    el('span', { class: 'gone num' }, `−${fmt(f.points)}`),
    el('button', { class: 'btn small', type: 'button', 'data-k': `toggle-${f.no}`, onclick: () => after(ops.restore(g.name, f.no), g.name) }, 'החזרה'),
  );
}

/** "Add a comment": search the comments table by number or text, or write a new comment. */
function adder(g: GroupView, { model, ops, after }: GroupBodyDeps): HTMLElement {
  type Option = { no: number; text: string; points: number; perUnit?: boolean } | { no?: undefined; text: string };
  const wrap = el('div', { class: 'adder' });
  const input = el('input', {
    class: 'field',
    'data-k': 'add',
    'data-keep': true,
    placeholder: '+ הוספת הערה: מספר או חיפוש בטקסט',
    'aria-label': 'הוספת הערה',
    role: 'combobox',
    'aria-expanded': 'false',
    autocomplete: 'off',
  });
  const options = el('ul', { class: 'options', role: 'listbox', hidden: true });
  let choices: Option[] = [];
  let active = 0;
  // A comment the AI suggested and the grader has not decided on is accepted from the suggestions, not added here.
  const have = new Set([...g.r.flags.map((f) => f.no), ...g.suggestions.filter((s) => s.status === 'pending').map((s) => s.no)]);

  const showNewForm = (text: string) => {
    const textInput = el('input', { class: 'field', value: text, required: true, 'data-k': 'new-text', 'aria-label': 'תוכן ההערה' });
    const pointsInput = el('input', { class: 'field num', type: 'number', min: '0', step: 'any', value: '1', required: true, 'data-k': 'new-pts', 'aria-label': 'הורדה' });
    const form = el(
      'form',
      { class: 'new-comment' },
      el('label', {}, 'הערה חדשה (תתווסף גם לטבלת ההערות)', textInput),
      el('label', {}, 'הורדה', pointsInput),
      el('button', { class: 'btn primary small', type: 'submit' }, 'הוספה'),
      el('button', { class: 'btn small ghost', type: 'button', onclick: () => form.replaceWith(wrap) }, 'ביטול'),
    );
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      const value = numberValue(pointsInput);
      if (!textInput.value.trim() || value === undefined || Number.isNaN(value)) return;
      after(ops.addNew(g.name, textInput.value.trim(), value));
    });
    wrap.replaceWith(form);
    textInput.focus();
    textInput.select();
  };
  const choose = (option: Option | undefined) => {
    if (!option) return;
    if (option.no === undefined) return showNewForm(option.text);
    input.value = '';
    after(ops.add(g.name, option.no), g.name);
  };
  const show = () => {
    const q = input.value.trim();
    if (!q) {
      options.hidden = true;
      input.setAttribute('aria-expanded', 'false');
      return;
    }
    choices = searchComments(model.view.comments, q, have);
    if (!/^#?\d+$/.test(q)) choices.push({ text: q });
    active = 0;
    options.replaceChildren(
      ...choices.map((o, i) =>
        el(
          'li',
          { role: 'option' },
          el(
            'button',
            { type: 'button', tabindex: '-1', class: `${o.no === undefined ? 'o-new' : ''} ${i === active ? 'active' : ''}`.trim(), onmousedown: (e: Event) => e.preventDefault(), onclick: () => choose(o) },
            o.no === undefined
              ? `+ הערה חדשה: "${o.text}"`
              : [el('span', { class: 'o-no num' }, String(o.no)), el('span', {}, o.text), el('span', { class: 'o-pts num' }, o.perUnit ? `${fmt(o.points)} לפריט` : `−${fmt(o.points)}`)],
          ),
        ),
      ),
    );
    if (!choices.length) options.append(el('li', { class: 'o-none' }, 'אין הערה כזו (או שהיא כבר קיימת בקבוצה)'));
    options.hidden = false;
    input.setAttribute('aria-expanded', 'true');
  };
  const highlight = (i: number) => {
    active = (i + choices.length) % choices.length;
    const buttons = [...options.querySelectorAll('button')];
    buttons.forEach((b, j) => b.classList.toggle('active', j === active));
    buttons[active]?.scrollIntoView({ block: 'nearest' });
  };
  input.addEventListener('input', show);
  input.addEventListener('focus', show);
  input.addEventListener('blur', () => {
    options.hidden = true;
    input.setAttribute('aria-expanded', 'false');
  });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown' && choices.length) {
      e.preventDefault();
      highlight(active + 1);
    } else if (e.key === 'ArrowUp' && choices.length) {
      e.preventDefault();
      highlight(active - 1);
    } else if (e.key === 'Enter') {
      e.preventDefault();
      if (!options.hidden) choose(choices[active]);
    } else if (e.key === 'Escape') {
      input.value = '';
      show();
    }
  });
  wrap.append(input, options);
  return wrap;
}

/** The group's grade field: empty follows the deductions, a number is a grade set by hand (outlined). */
export function gradeInput(g: GroupView, { ops, after }: Pick<GroupBodyDeps, 'ops' | 'after'>, k = 'grade'): HTMLInputElement {
  const manual = g.r.manualGrade !== undefined;
  const { computed } = g;
  const input = el('input', {
    class: `field num ${manual ? 'manual' : ''}`.trim(),
    type: 'number',
    min: '0',
    max: '100',
    step: 'any',
    'data-k': k,
    'aria-label': 'ציון',
    value: g.grade === undefined ? '' : fmt(g.grade),
    placeholder: g.r.graded ? fmt(computed) : '–',
  });
  input.addEventListener('change', () => {
    const value = numberValue(input, 100);
    if (Number.isNaN(value)) {
      input.value = g.grade === undefined ? '' : fmt(g.grade);
      return;
    }
    if (value === undefined) return after(ops.setGrade(g.name, undefined), g.name);
    // Typing the computed grade on a graded group means "follow the deductions".
    after(ops.setGrade(g.name, g.r.graded && !manual && value === computed ? undefined : value), g.name);
  });
  return input;
}

/**
 * The grade field with arrows beside it that step the grade by one point (to whole numbers, within 0–100), from the
 * grade shown. A step that lands on the computed grade of a graded group follows the deductions again.
 */
export function gradeStepper(g: GroupView, deps: Pick<GroupBodyDeps, 'ops' | 'after'>, k = 'grade'): HTMLElement {
  const { ops, after } = deps;
  const step = (dir: 1 | -1) => {
    const from = g.grade ?? g.computed;
    const value = Math.min(100, Math.max(0, dir > 0 ? Math.floor(from) + 1 : Math.ceil(from) - 1));
    after(ops.setGrade(g.name, g.r.graded && value === g.computed ? undefined : value), g.name);
  };
  const arrow = (dir: 1 | -1) =>
    el(
      'button',
      { class: `grade-step-btn ${dir > 0 ? 'up' : ''}`.trim(), type: 'button', 'data-k': `${k}-${dir > 0 ? 'up' : 'down'}`, 'aria-label': dir > 0 ? 'העלאת הציון' : 'הורדת הציון', onclick: () => step(dir) },
      icon('chevron'),
    );
  return el('span', { class: 'grade-stepper' }, gradeInput(g, deps, k), el('span', { class: 'grade-steps' }, arrow(1), arrow(-1)));
}

function gradeLine(g: GroupView, deps: GroupBodyDeps): HTMLElement {
  const { ops, after } = deps;
  const manual = g.r.manualGrade !== undefined;
  const { computed } = g;
  const input = gradeInput(g, deps);
  return el(
    'div',
    { class: 'total' },
    el('span', {}, 'סך ההורדות: ', el('b', {}, num(fmt(g.deducted)))),
    el(
      'span',
      { class: 'grade-edit' },
      el('span', { class: 'formula' }, manual ? el('span', { class: 'tag edit' }, 'ציון ידני') : g.r.graded ? num(`100 − ${fmt(g.deducted)} =`) : 'ציון:'),
      input,
      manual ? el('button', { class: 'btn small ghost', type: 'button', 'data-k': 'grade-auto', onclick: () => after(ops.setGrade(g.name, undefined), g.name) }, `חזרה לחישוב (${fmt(computed)})`) : null,
    ),
  );
}

/** Copies the student's feedback, as in feedback/<id>.txt. */
async function copyFeedback(g: GroupView, model: GradesModel): Promise<void> {
  const text = feedbackText(model.base.meta.title, g.r);
  await copyText(text);
  toast(`המשוב של ${g.name} הועתק`);
}
