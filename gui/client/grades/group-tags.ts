// A group's row bits shared by the list and the document view's groups pane: the status tags, the grade and the
// "checked" box.
import { MEMBERS_CHANGED } from '../../../grader/moodle/result-members';
import { el, fmt, icon, num } from '../dom';
import { REVIEW } from './group-body';
import type { GroupView } from './model';

const gradeClass = (grade: number | undefined) => (grade === undefined ? '' : grade >= 90 ? 'good' : grade >= 70 ? 'mid' : 'low');

/** The group's status tags: checked, needs review, stale members, edited. */
export function groupTags(g: GroupView): HTMLElement[] {
  return [
    g.checked ? el('span', { class: 'tag done' }, 'נבדק') : null,
    g.needsReview ? el('span', { class: 'tag' }, REVIEW) : null,
    g.stale ? el('span', { class: 'tag', 'data-k': 'stale', title: MEMBERS_CHANGED }, 'נדרשת בדיקה מחדש') : null,
    g.edited ? el('span', { class: 'tag edit' }, 'נערך') : null,
  ].filter((t): t is HTMLSpanElement => t !== null);
}

/** The grade, coloured by its range ('–' when there is none); outlined when set by hand. */
export const gradeNum = (g: GroupView): HTMLSpanElement =>
  num(g.grade === undefined ? '–' : fmt(g.grade), `grade ${gradeClass(g.grade)} ${g.r.manualGrade !== undefined ? 'manual' : ''}`);

/** The "checked" box: `toggle` gets the new state. */
export const checkButton = (g: GroupView, toggle: (on: boolean) => void): HTMLButtonElement =>
  el(
    'button',
    {
      class: 'check',
      type: 'button',
      'data-k': 'check',
      'aria-pressed': String(g.checked),
      title: g.checked ? 'ביטול הסימון "נבדק"' : 'סימון כנבדק',
      'aria-label': `${g.name}: נבדק`,
      onclick: () => toggle(!g.checked),
    },
    el('span', { class: 'box' }, icon('check')),
  );
