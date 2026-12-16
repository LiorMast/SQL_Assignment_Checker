export interface CommentDef {
  /** Hebrew text shown to the student (and in the xlsx comments table). */
  text: string;
  /** Points deducted; 0 = note only. With `perUnit`, points per unit (e.g. per missing box). */
  points: number;
  perUnit?: boolean;
  /** Upper limit for `perUnit` comments. */
  max?: number;
  /** Rubric section (key of the exercise's sections); its deductions are capped at the section's points. */
  section?: string;
  /** Who decides: 'auto' (default) by the checks, 'ai' the AI may suggest it, 'hand' only the grader. */
  by?: 'auto' | 'ai' | 'hand';
}

export interface Comment extends CommentDef {
  key: string;
  /** Number in the comments table, as used in the "מספרי הערות" column. */
  no: number;
  /** The section's points (copied from the sections table). */
  sectionPoints?: number;
}

/**
 * Numbers the comments in the order they are written (1, 2, 3..., or from `firstNo`).
 * Once grading has started, only append new comments so existing numbers stay stable.
 */
export function defineComments<K extends string>(defs: Record<K, CommentDef>, firstNo = 1, sections?: Record<string, { title: string; points: number }>): Record<K, Comment> {
  const table = {} as Record<K, Comment>;
  (Object.keys(defs) as K[]).forEach((key, i) => {
    const def = defs[key];
    const sectionPoints = def.section ? sections?.[def.section]?.points : undefined;
    table[key] = { key, no: firstNo + i, ...def, ...(sectionPoints !== undefined ? { sectionPoints } : {}) };
  });
  return table;
}

export function pointsFor(comment: Comment, times = 1): number {
  const points = comment.perUnit ? comment.points * times : comment.points;
  return comment.max === undefined ? points : Math.min(points, comment.max);
}

/** The item count a flag of `comment` records: per-unit comments only. */
export const itemCount = (comment: Comment, times = 1): { times?: number } => (comment.perUnit ? { times } : {});

/**
 * How many items a flag of the per-unit `comment` (the code's table) counted: its recorded count, else its places, else
 * worked out from its points (a flag from before the count was recorded). A flag that hit the cap gets the fewest items
 * that reach it.
 */
export function itemsOf(flag: { points: number; times?: number; places?: unknown[] }, comment: Comment): number {
  if (flag.times !== undefined) return flag.times;
  if (flag.places?.length) return flag.places.length;
  return comment.points > 0 ? Math.max(1, Math.ceil(flag.points / comment.points - 1e-9)) : 1;
}

/** The comment's section and the section's points, as a flag carries them (absent when the comment has none). */
export const sectionOf = (c: Comment): { section?: string; sectionPoints?: number } => ({
  ...(c.section ? { section: c.section } : {}),
  ...(c.sectionPoints !== undefined ? { sectionPoints: c.sectionPoints } : {}),
});

/** Value for the "ניקוד להפחתה" column of the comments table. */
export function pointsLabel(comment: Comment): string | number {
  if (!comment.perUnit) return comment.points;
  return `${comment.points} לכל פריט` + (comment.max === undefined ? '' : ` (עד ${comment.max})`);
}
