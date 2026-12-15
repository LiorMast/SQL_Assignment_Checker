// A group's row bits shared by the list and the document view's groups pane: the status tags, the grade and the
// "checked" box.
import { MEMBERS_CHANGED } from '../../../grader/moodle/result-members';
import { el, fmt, icon, num } from '../dom';
import { REVIEW } from './group-body';
import type { GroupView } from './model';

const gradeClass = (grade: number | undefined) => (grade === undefined ? '' : grade >= 90 ? 'good' : grade >= 70 ? 'mid' : 'low');

/** A submission by one student: a warning when the staff's approval to submit alone wasn't found (GROUP_SIZE, unless
 *  the grader removed it). Nothing when the members are unknown. */
function soloTag(g: GroupView): HTMLElement | null {
  if (g.r.memberNames?.length !== 1) return null;
  return g.r.flags.some((f) => f.key === 'GROUP_SIZE')
    ? el('span', { class: 'tag', 'data-k': 'solo', title: 'לא נמצא אישור מהמרצה להגשה ביחיד' }, 'ביחיד ללא אישור')
    : el('span', { class: 'tag info', 'data-k': 'solo' }, 'ביחיד');
}

/** The group's status tags: checked, needs review, submitted alone, stale members, edited. */
export function groupTags(g: GroupView): HTMLElement[] {
  return [
    g.checked ? el('span', { class: 'tag done' }, 'נבדק') : null,
    g.needsReview ? el('span', { class: 'tag' }, REVIEW) : null,
    soloTag(g),
    g.stale ? el('span', { class: 'tag', 'data-k': 'stale', title: MEMBERS_CHANGED }, 'נדרשת בדיקה מחדש') : null,
    g.edited ? el('span', { class: 'tag edit' }, 'נערך') : null,
  ].filter((t): t is HTMLSpanElement => t !== null);
}

/** The grade, coloured by its range ('–' when there is none); outlined when the grader adjusted it. */
export const gradeNum = (g: GroupView): HTMLSpanElement =>
  num(g.grade === undefined ? '–' : fmt(g.grade), `grade ${gradeClass(g.grade)} ${g.r.adjustment ? 'manual' : ''}`);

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
