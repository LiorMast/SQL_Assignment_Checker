import { itemsOf, pointsFor, sectionOf, type Comment } from './comments';
import type { Flag, StudentResult, Suggestion } from './types';

/**
 * Hand edits of the grader, made in the GUI's grades tab and saved as
 * manual-submissions/<exercise>/grade-edits.json. They are a layer on top of the automatic
 * results (results.json is never changed), applied whenever the reports are written.
 * The grades tab applies them in the browser with this same module (gui/client/grades/model.ts).
 */
export interface GradeEdits {
  version: 1;
  /** By comment number: text/points (and a per-unit comment's cap) overrides of the exercise's comments, and hand-added comments (201+). */
  comments?: Record<string, CommentEdit>;
  /** By group name (or student ID for a submission without a group). */
  groups?: Record<string, GroupEdits>;
}

export interface CommentEdit {
  text?: string;
  /** A per-unit comment's points per item. */
  points?: number;
  /** A per-unit comment's cap (its `max`). */
  max?: number;
}

export interface GroupEdits {
  /** By comment number: null = the comment does not apply; an object = it applies, with these values. */
  flags?: Record<string, FlagEdit | null>;
  /**
   * Points the grader added to the grade (negative: took off), on top of 100 minus the deductions: the grade still
   * follows the comments and their points. Typing a grade stores its difference from the computed grade.
   */
  adjust?: number;
  /** An ungraded submission gets its grade from its comments. */
  graded?: boolean;
  /** Manual-review reasons the grader settled, by text (a new reason after a re-grade still shows). */
  dismissed?: string[];
  /** Manual-review reasons added by the grader. */
  notes?: string[];
  /** By comment number: the grader's decision on an AI suggestion. */
  suggestions?: Record<string, 'accepted' | 'rejected'>;
  /**
   * By comment number, then by the index of the suggestion's place: the grader's decision on one item of a suggestion
   * with several. A rejected item drops out of what accepting the suggestion gives; `suggestions` settles once every
   * item is decided.
   */
  suggestionItems?: Record<string, Record<string, 'accepted' | 'rejected'>>;
  /** The grader marked the group as checked (a status: it changes nothing in the grade). */
  checked?: boolean;
}

export interface FlagEdit {
  points?: number;
  detail?: string;
}

/** Hand-added comments are numbered from here: above the exercise table (1+) and the procedure table (101+). */
export const FIRST_MANUAL_NO = 201;

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const isPoints = (value: unknown) => typeof value === 'number' && Number.isFinite(value) && value >= 0;
const isTexts = (value: unknown) => Array.isArray(value) && value.every((v) => typeof v === 'string');

/** What is wrong with an edits file's content; undefined when it is valid. */
export function editsProblem(data: unknown): string | undefined {
  if (!isObject(data)) return 'expected an object';
  if (data.version !== 1) return `unsupported version ${JSON.stringify(data.version)} (expected 1)`;
  const { comments = {}, groups = {} } = data;
  if (!isObject(comments)) return '"comments" must be an object';
  if (!isObject(groups)) return '"groups" must be an object';
  for (const [no, c] of Object.entries(comments)) {
    const at = `comments.${no}`;
    if (!/^\d+$/.test(no)) return `${at}: the key must be a comment number`;
    if (!isObject(c)) return `${at} must be an object`;
    if (c.text !== undefined && typeof c.text !== 'string') return `${at}.text must be a string`;
    if (c.points !== undefined && !isPoints(c.points)) return `${at}.points must be a number, 0 or more`;
    if (c.max !== undefined && !isPoints(c.max)) return `${at}.max must be a number, 0 or more`;
  }
  for (const [group, g] of Object.entries(groups)) {
    const at = `groups.${group}`;
    if (!isObject(g)) return `${at} must be an object`;
    if (g.grade !== undefined) return `${at}.grade is no longer used: a hand grade is stored as "adjust" (points on top of the computed grade)`;
    if (g.adjust !== undefined && !(typeof g.adjust === 'number' && Number.isFinite(g.adjust) && Math.abs(g.adjust) <= 100)) return `${at}.adjust must be a number from -100 to 100`;
    if (g.graded !== undefined && typeof g.graded !== 'boolean') return `${at}.graded must be true or false`;
    if (g.checked !== undefined && typeof g.checked !== 'boolean') return `${at}.checked must be true or false`;
    if (g.dismissed !== undefined && !isTexts(g.dismissed)) return `${at}.dismissed must be a list of strings`;
    if (g.notes !== undefined && !isTexts(g.notes)) return `${at}.notes must be a list of strings`;
    if (g.suggestions !== undefined) {
      if (!isObject(g.suggestions)) return `${at}.suggestions must be an object`;
      for (const [no, v] of Object.entries(g.suggestions)) {
        if (!/^\d+$/.test(no)) return `${at}.suggestions.${no}: the key must be a comment number`;
        if (v !== 'accepted' && v !== 'rejected') return `${at}.suggestions.${no} must be "accepted" or "rejected"`;
      }
    }
    if (g.suggestionItems !== undefined) {
      if (!isObject(g.suggestionItems)) return `${at}.suggestionItems must be an object`;
      for (const [no, items] of Object.entries(g.suggestionItems)) {
        if (!/^\d+$/.test(no)) return `${at}.suggestionItems.${no}: the key must be a comment number`;
        if (!isObject(items)) return `${at}.suggestionItems.${no} must be an object`;
        for (const [item, v] of Object.entries(items)) {
          if (!/^\d+$/.test(item)) return `${at}.suggestionItems.${no}.${item}: the key must be an item number`;
          if (v !== 'accepted' && v !== 'rejected') return `${at}.suggestionItems.${no}.${item} must be "accepted" or "rejected"`;
        }
      }
    }
    if (g.flags === undefined) continue;
    if (!isObject(g.flags)) return `${at}.flags must be an object`;
    for (const [no, f] of Object.entries(g.flags)) {
      if (!/^\d+$/.test(no)) return `${at}.flags.${no}: the key must be a comment number`;
      if (f === null) continue;
      if (!isObject(f)) return `${at}.flags.${no} must be null or an object`;
      if (f.points !== undefined && !isPoints(f.points)) return `${at}.flags.${no}.points must be a number, 0 or more`;
      if (f.detail !== undefined && typeof f.detail !== 'string') return `${at}.flags.${no}.detail must be a string`;
    }
  }
  return undefined;
}

const hasEdits = (g: GroupEdits | undefined) =>
  !!g && (Object.keys(g.flags ?? {}).length > 0 || Object.keys(g.suggestions ?? {}).length > 0 || Object.keys(g.suggestionItems ?? {}).length > 0 || !!g.adjust || !!g.graded || !!g.dismissed?.length || !!g.notes?.length);

export interface AppliedEdits {
  /** The results with the hand edits; the automatic results are not changed. */
  results: StudentResult[];
  /** The comments table with the overrides and the hand-added comments (at the end). */
  comments: Record<string, Comment>;
  /** Edits that could not be applied (English, for the console). */
  warnings: string[];
}

/** The comments table after the hand edits: text/points/cap overrides, and new comments appended by number. */
function editedComments(comments: Record<string, Comment>, edits: GradeEdits, warnings: string[]): Record<string, Comment> {
  const keyOf = new Map(Object.values(comments).map((c) => [c.no, c.key]));
  const table: Record<string, Comment> = {};
  for (const [key, c] of Object.entries(comments)) {
    const edit = edits.comments?.[c.no];
    if (edit?.max !== undefined && !c.perUnit) warnings.push(`comment ${c.no} is not per unit: its cap is ignored`);
    const max = c.perUnit ? (edit?.max ?? c.max) : c.max;
    table[key] = { ...c, text: edit?.text ?? c.text, points: edit?.points ?? c.points, ...(max !== undefined ? { max } : {}) };
  }
  const added = Object.keys(edits.comments ?? {}).map(Number).filter((no) => !keyOf.has(no));
  for (const no of added.sort((a, b) => a - b)) {
    const edit = edits.comments![no];
    if (!edit.text) warnings.push(`hand-added comment ${no} has no text`);
    table[`MANUAL_${no}`] = { key: `MANUAL_${no}`, no, text: edit.text ?? '', points: edit.points ?? 0 };
  }
  return table;
}

/** The decision on each place of a suggestion: its own, else the whole suggestion's, else pending. Empty with no places. */
export function itemStatuses(s: Pick<Suggestion, 'no' | 'places'>, g: GroupEdits | undefined): ('pending' | 'accepted' | 'rejected')[] {
  return (s.places ?? []).map((_, i) => g?.suggestionItems?.[s.no]?.[i] ?? g?.suggestions?.[s.no] ?? 'pending');
}

/** A per-unit flag with its count of items (`comment`: the code's table), for a table change of the comment to count with. */
function counted<F extends Flag>(flag: F, comment: Comment | undefined): F {
  return comment?.perUnit && flag.times === undefined ? { ...flag, times: itemsOf(flag, comment) } : flag;
}

/**
 * What accepting a suggestion gives, after its rejected items drop out: a per-unit comment counts the items kept, and
 * the detail names them. With no rejected item (or no comment to count with), the suggestion as the AI gave it.
 * `comment`: the code's table.
 */
function keptSuggestion<S extends Suggestion>(s: S, g: GroupEdits | undefined, comment: Comment | undefined): S {
  const items = g?.suggestionItems?.[s.no];
  const kept = (s.places ?? []).filter((_, i) => items?.[i] !== 'rejected');
  // Nothing rejected, or everything (the suggestion is rejected): it shows as the AI gave it.
  if (!kept.length || kept.length === (s.places?.length ?? 0)) return counted(s, comment);
  const details = kept.map((p) => p.detail).filter(Boolean);
  return {
    ...s,
    ...(comment?.perUnit ? { points: pointsFor(comment, kept.length), times: kept.length } : {}),
    ...(details.length ? { detail: details.join('; ') } : {}),
  };
}

/**
 * The flags an edit starts from: the automatic ones plus the AI suggestions the grader accepted (in the group's edits
 * `g`). An accepted suggestion is a flag like an automatic one, without the items the grader rejected. `comments`, the
 * code's comments table, counts a per-unit comment's items.
 */
export function autoFlagsOf(r: Pick<StudentResult, 'flags' | 'suggestions'>, g: GroupEdits | undefined, comments?: Record<string, Comment>): Flag[] {
  const table = Object.values(comments ?? {});
  const commentOf = (no: number) => table.find((c) => c.no === no);
  const accepted = (r.suggestions ?? [])
    .filter((s) => g?.suggestions?.[s.no] === 'accepted' && !r.flags.some((f) => f.no === s.no))
    .map((s) => keptSuggestion(s, g, commentOf(s.no)))
    .map(({ evidence, page, places, reason, status, items, ...flag }): Flag => flag);
  return [...r.flags.map((f) => counted(f, commentOf(f.no))), ...accepted];
}

/** The AI suggestions of a result that still wait for the grader's decision. */
export const pendingSuggestions = (r: Pick<StudentResult, 'suggestions'>): number => (r.suggestions ?? []).filter((s) => s.status !== 'accepted' && s.status !== 'rejected').length;

/** The grader has nothing left to look at in the result (after the edits): they marked it checked, or it was graded with no open review reason. */
export const settled = (r: Pick<StudentResult, 'checked' | 'graded' | 'review'>): boolean => !!r.checked || (r.graded && !r.review.length);

/**
 * The points a table-wide change of the comment gives a flag (`comment`: the table after the hand edits); undefined
 * when the table changes neither the comment's points nor its cap. A per-unit comment counts the flag's items.
 */
export function tablePoints(flag: Pick<Flag, 'no' | 'times'>, comment: Comment | undefined, edits: GradeEdits): number | undefined {
  const edit = edits.comments?.[flag.no];
  if (!comment || (edit?.points === undefined && edit?.max === undefined)) return undefined;
  if (comment.perUnit) return pointsFor(comment, flag.times ?? 1);
  return edit?.points;
}

/** A flag as the comments table and the group's own edit give it: the table's text; points from the own edit, else a table-wide change, else its own. */
export function appliedFlag(flag: Flag, comment: Comment | undefined, edits: GradeEdits, own?: FlagEdit | null): Flag {
  const detail = own?.detail ?? flag.detail;
  return { ...flag, text: comment?.text ?? flag.text, points: own?.points ?? tablePoints(flag, comment, edits) ?? flag.points, detail: detail || undefined };
}

/** Applies the grader's hand edits to the automatic results. Pure: nothing is read or changed. */
export function applyEdits(results: StudentResult[], comments: Record<string, Comment>, edits?: GradeEdits): AppliedEdits {
  if (!edits) return { results, comments, warnings: [] };
  const warnings: string[] = [];
  const table = editedComments(comments, edits, warnings);
  const byNo = new Map(Object.values(table).map((c) => [c.no, c]));
  const codeByNo = new Map(Object.values(comments).map((c) => [c.no, c]));
  const names = new Set(results.map((r) => r.group ?? r.id));
  for (const name of Object.keys(edits.groups ?? {})) {
    if (!names.has(name)) warnings.push(`hand edits for ${name}, which has no result`);
  }

  const edited = results.map((r): StudentResult => {
    const name = r.group ?? r.id;
    const g = edits.groups?.[name];
    // Every suggestion shows what accepting it gives: the table's text and points, and the group's own values once accepted.
    const suggestions: Suggestion[] | undefined = r.suggestions?.map((s) => {
      const status = g?.suggestions?.[s.no] ?? 'pending';
      const kept = keptSuggestion(s, g, codeByNo.get(s.no));
      const items = itemStatuses(s, g);
      return { ...kept, ...appliedFlag(kept, byNo.get(s.no), edits, status === 'accepted' ? g?.flags?.[s.no] : undefined), status, ...(items.length ? { items } : {}) };
    });
    const automaticFlags = autoFlagsOf(r, g, comments);
    const flags: Flag[] = [];
    for (const flag of automaticFlags) {
      const edit = g?.flags?.[flag.no];
      if (edit === null) continue;
      flags.push(appliedFlag(flag, byNo.get(flag.no), edits, edit));
    }
    const automatic = new Set(automaticFlags.map((f) => f.no));
    const added = Object.keys(g?.flags ?? {}).map(Number).filter((no) => g!.flags![no] !== null && !automatic.has(no));
    for (const no of added.sort((a, b) => a - b)) {
      const comment = byNo.get(no);
      const edit = g!.flags![no]!;
      if (!comment) {
        warnings.push(`${name}: comment ${no} is not in the comments table`);
        continue;
      }
      flags.push({ key: comment.key, no, text: comment.text, points: edit.points ?? comment.points, detail: edit.detail || undefined, ...sectionOf(comment) });
    }
    flags.sort((a, b) => a.no - b.no);
    const review = [...r.review.filter((reason) => !g?.dismissed?.includes(reason)), ...(g?.notes ?? [])];
    return {
      ...r,
      graded: r.graded || !!g?.graded || !!g?.adjust,
      flags,
      ...(suggestions ? { suggestions } : {}),
      review,
      ...(g?.adjust ? { adjustment: g.adjust } : {}),
      ...(hasEdits(g) ? { edited: true } : {}),
      ...(g?.checked ? { checked: true } : {}),
    };
  });
  return { results: edited, comments: table, warnings };
}
