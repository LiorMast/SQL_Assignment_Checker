import type { ExerciseInfo } from '../exercises/registry';
import { applyEdits, autoFlagsOf, editsProblem, FIRST_MANUAL_NO, type GradeEdits } from './apply-edits';
import type { Comment } from './comments';
import { adjustmentFor, computedGradeOf, gradeOf } from './grade';
import type { StudentResult } from './types';

/**
 * Compares a grades sheet (grades.xlsx edited in Excel, ) with the data it should show,
 * and turns the differences into hand edits. Pure: the callers read the sheet into a grid.
 */

/** A cell's plain value: text, a number, or nothing. */
export type Cell = string | number | undefined;
/** The sheet's values by row (index 0 is the sheet's row 1), each row by column (index 0 is column A). */
export type Grid = Cell[][];

export interface SheetGroupChange {
  name: string;
  removed: number[];
  added: number[];
  /** A grade typed in the sheet; it is kept as `adjust`, its difference from the grade the sheet's comments give. */
  grade?: number;
  adjust?: number;
  /** The typed grade is on a submission that had no automatic grade: it now gets one. */
  graded?: true;
  /** The sheet's grade follows the deductions again: the grader's adjustment is dropped. */
  clearAdjust?: true;
}

export interface SheetCommentChange {
  no: number;
  text?: string;
  points?: number;
  /** A comment the sheet has and the local table doesn't (hand-added there, 201+). */
  added?: true;
}

export interface SheetChanges {
  groups: SheetGroupChange[];
  comments: SheetCommentChange[];
  /** Hebrew, shown to the grader. */
  warnings: string[];
  /**
   * The warnings about sheet content that has no local form (a group whose students differ, a number that is no
   * comment, a grade out of range): writing the local data over the sheet would lose it. Absent when there are none.
   */
  blocking?: string[];
}

/** What the sheet is compared with: results, the comments table (by key, before the edits) and the edits. */
export interface SheetBase {
  automatic: StudentResult[];
  comments: Record<string, Comment>;
  edits: GradeEdits | undefined;
}

interface SheetRow {
  numbers: number[];
  grade: number | undefined;
}

const textOf = (v: Cell) => (v === undefined ? '' : String(v).trim());

const numberOf = (v: Cell): number | undefined => {
  if (typeof v === 'number') return v;
  if (typeof v === 'string' && /^\s*\d+(\.\d+)?\s*$/.test(v)) return Number(v);
  return undefined;
};

const sameRow = (a: SheetRow, b: SheetRow) => a.grade === b.grade && a.numbers.length === b.numbers.length && a.numbers.every((n, i) => n === b.numbers[i]);

export const isEmptyChanges = (c: SheetChanges) => c.groups.length === 0 && c.comments.length === 0;

/**
 * Lists what the sheet changed relative to `base` (what the sheet was written from, or the current data). Rows are found
 * by the group column when the sheet has one, else by each student's ID (a group's rows must agree). Numbers on the sheet
 * that the table lacks are new comments when they are hand-added ones (201+). `current` decides what can be applied: a
 * change for a group that has no result now, or for a comment that is no longer in the table, is a warning and skipped.
 *
 * A grade on the sheet that differs from what its comments give is a typed grade. In Excel, a grade the grader left as
 * it was (still the current one) follows the comments instead, since a changed comment rarely gets its grade cell
 * updated by hand.
 */
export function compareSheet(
  grid: Grid,
  exercise: ExerciseInfo,
  base: SheetBase,
  current: Omit<SheetBase, 'comments'>,
): SheetChanges {
  const warnings: string[] = [];
  const blocking: string[] = [];
  const block = (message: string) => {
    warnings.push(message);
    blocking.push(message);
  };
  const cols: Record<string, number> = {};
  (grid[1] ?? []).forEach((cell, col) => {
    const t = textOf(cell);
    const find = (name: string, match: boolean) => match && cols[name] === undefined && (cols[name] = col);
    find('id', t === 'זהות');
    find('grade', t.startsWith('ציון'));
    find('numbers', t.startsWith('מספרי הערות'));
    find('group', t === 'קבוצה');
    find('no', t === 'מספר הערה');
    find('text', t === 'תוכן הערה');
    find('points', t === 'ניקוד להפחתה');
  });
  for (const [name, label] of [['id', 'זהות'], ['grade', 'ציון'], ['numbers', 'מספרי הערות']] as const) {
    if (cols[name] === undefined) return { groups: [], comments: [], warnings: [`העמודה "${label}" לא נמצאה בגיליון`] };
  }
  const at = (row: Cell[], name: string): Cell => (cols[name] === undefined ? undefined : row[cols[name]]);

  const applied = applyEdits(base.automatic, base.comments, base.edits);
  const table = new Map(Object.values(applied.comments).map((c) => [c.no, c]));

  const rows = new Map<string, SheetRow>();
  const comments: SheetCommentChange[] = [];
  /** Points of the comments the sheet adds (by number). */
  const addedPoints = new Map<number, number>();
  for (const row of grid.slice(2)) {
    const key = textOf(at(row, 'group')) || textOf(at(row, 'id'));
    if (key) {
      const numbers: number[] = [];
      for (const part of textOf(at(row, 'numbers')).split(',').map((p) => p.trim()).filter(Boolean)) {
        const n = Number(part);
        if (Number.isInteger(n) && n > 0) numbers.push(n);
        else block(`${key}: "${part}" אינו מספר הערה תקין`);
      }
      const sheetRow = { numbers: [...new Set(numbers)].sort((a, b) => a - b), grade: numberOf(at(row, 'grade')) };
      const earlier = rows.get(key);
      if (!earlier) rows.set(key, sheetRow);
      else if (!sameRow(earlier, sheetRow)) block(`${key}: שורות שונות לאותה קבוצה – נקראה רק הראשונה`);
    }
    const commentNo = numberOf(at(row, 'no'));
    if (commentNo === undefined) continue;
    const text = textOf(at(row, 'text'));
    const points = numberOf(at(row, 'points'));
    const comment = table.get(commentNo);
    // A workbook with a sheet per course repeats the table on each: the first sheet that changes a comment wins.
    if (comment && comments.some((c) => c.no === comment.no)) continue;
    if (comment) {
      const change: SheetCommentChange = { no: comment.no };
      if (text && text !== comment.text.trim()) change.text = text;
      if (!comment.perUnit && points !== undefined && points !== comment.points) change.points = points;
      if (change.text !== undefined || change.points !== undefined) comments.push(change);
    } else if (Number.isInteger(commentNo) && commentNo >= FIRST_MANUAL_NO && text && !addedPoints.has(commentNo)) {
      if (points === undefined && textOf(at(row, 'points'))) warnings.push(`הערה ${commentNo}: הניקוד "${textOf(at(row, 'points'))}" אינו מספר – נקבע 0`);
      addedPoints.set(commentNo, points ?? 0);
      comments.push({ no: commentNo, text, points: points ?? 0, added: true });
    }
  }

  /** Points the sheet's table gives a comment, where they differ from the local table (never per-unit ones). */
  const newPoints = new Map(comments.filter((c) => c.points !== undefined).map((c) => [c.no, c.points!]));
  const groups: SheetGroupChange[] = [];
  const used = new Set<string>();
  for (const r of applied.results) {
    const name = r.group ?? r.id;
    let sheetRow = rows.get(name);
    if (sheetRow) used.add(name);
    else {
      // A sheet without a group column has one row per student: the group's rows must agree.
      const found = (r.students ?? []).filter((id) => rows.has(id));
      found.forEach((id) => used.add(id));
      if (!found.length) {
        warnings.push(`${name}: אין שורה בגיליון`);
        continue;
      }
      const missing = (r.students ?? []).filter((id) => !rows.has(id));
      if (missing.length) warnings.push(`${name}: ל-${missing.join(', ')} אין שורה בגיליון – כתיבת הציונים לגיליון תוסיף אותה`);
      if (found.some((id) => !sameRow(rows.get(id)!, rows.get(found[0])!))) {
        block(`${name}: לסטודנטים של הקבוצה יש בגיליון ציונים או הערות שונים – דולגה`);
        continue;
      }
      sheetRow = rows.get(found[0])!;
    }
    const pointsOf = (n: number) => table.get(n)?.points ?? addedPoints.get(n);
    // A flag's points after the sheet's table changes: the group's own points win, then the table's (as applyEdits).
    const own = base.edits?.groups?.[name]?.flags;
    const pointsAfter = (n: number, current: number) => own?.[n]?.points ?? newPoints.get(n) ?? current;
    const have = new Set(r.flags.map((f) => f.no));
    const removed = [...have].filter((n) => !sheetRow!.numbers.includes(n));
    const added: number[] = [];
    for (const n of sheetRow.numbers) {
      if (have.has(n)) continue;
      if (pointsOf(n) !== undefined) added.push(n);
      else block(`${name}: הערה ${n} אינה בטבלת ההערות – דולגה`);
    }
    const change: SheetGroupChange = { name, removed, added };
    // The grade those changes give; a typed grade is one that differs from both it and the current grade.
    // The capped grade (as gradeOf counts it), with the sheet's flags and points.
    const sectionOf = (n: number) => ({ section: table.get(n)?.section, sectionPoints: table.get(n)?.sectionPoints });
    const computed = computedGradeOf({
      flags: [
        ...r.flags.filter((f) => !removed.includes(f.no)).map((f) => ({ ...f, points: pointsAfter(f.no, f.points) })),
        ...added.map((n) => ({ key: '', no: n, text: '', points: pointsAfter(n, pointsOf(n)!), ...sectionOf(n) })),
      ],
    });
    const grade = sheetRow.grade;
    const typed = grade !== computed && grade !== gradeOf(r);
    if (grade !== undefined && (!r.graded || typed)) {
      if (grade >= 0 && grade <= 100) {
        change.grade = grade;
        const adjust = adjustmentFor(computed, grade);
        if (adjust) change.adjust = adjust;
        if (!r.graded) change.graded = true;
      } else block(`${name}: הציון ${grade} מחוץ לטווח 0–100 – דולג`);
    } else if (grade !== undefined && r.adjustment && grade === computed && grade !== gradeOf(r)) {
      change.clearAdjust = true;
    }
    if (removed.length || added.length || change.grade !== undefined || change.clearAdjust) groups.push(change);
  }
  for (const key of rows.keys()) if (!used.has(key)) warnings.push(`${key}: בגיליון יש שורה שאין לה הגשה כאן – לא סונכרנה`);

  // The changes go on top of the current data: what no longer exists there is skipped.
  const names = new Set(current.automatic.map((r) => r.group ?? r.id));
  const now = new Set(Object.values(applyEdits(current.automatic, exercise.comments, current.edits).comments).map((c) => c.no));
  for (const n of addedPoints.keys()) now.add(n);
  const applicable: SheetGroupChange[] = [];
  for (const change of groups) {
    if (!names.has(change.name)) {
      warnings.push(`${change.name}: אין לה תוצאה בבדיקה האחרונה – השינויים שלה דולגו`);
      continue;
    }
    for (const n of change.added.filter((n) => !now.has(n))) warnings.push(`${change.name}: הערה ${n} כבר אינה בטבלת ההערות – דולגה`);
    const kept = { ...change, added: change.added.filter((n) => now.has(n)) };
    if (kept.removed.length || kept.added.length || kept.grade !== undefined || kept.clearAdjust) applicable.push(kept);
  }
  for (const change of comments) if (!now.has(change.no)) warnings.push(`הערה ${change.no} כבר אינה בטבלת ההערות – השינוי בה דולג`);
  const sorted = comments.filter((c) => now.has(c.no)).sort((a, b) => a.no - b.no);
  return { groups: applicable, comments: sorted, warnings, ...(blocking.length ? { blocking } : {}) };
}

/**
 * The changes as hand edits on top of the current ones (which are not modified). `automatic` are the current
 * automatic results: a removed comment that is automatic now (or an accepted AI suggestion, which is a flag like an
 * automatic one) is switched off (null), a hand-added one is dropped.
 */
export function changesToEdits(changes: SheetChanges, edits: GradeEdits | undefined, automatic: StudentResult[]): GradeEdits {
  const result: GradeEdits = structuredClone(edits ?? { version: 1 });
  const byName = new Map(automatic.map((r) => [r.group ?? r.id, new Set(autoFlagsOf(r, result.groups?.[r.group ?? r.id]).map((f) => f.no))]));
  for (const change of changes.comments) {
    const edit = ((result.comments ??= {})[change.no] ??= {});
    if (change.text !== undefined) edit.text = change.text;
    if (change.points !== undefined) edit.points = change.points;
  }
  for (const change of changes.groups) {
    const group = ((result.groups ??= {})[change.name] ??= {});
    const automaticNumbers = byName.get(change.name) ?? new Set<number>();
    for (const no of change.removed) {
      const flags = (group.flags ??= {});
      // A hand-added flag is simply dropped; an automatic one is switched off.
      if (automaticNumbers.has(no)) flags[no] = null;
      else delete flags[no];
    }
    for (const no of change.added) {
      const flags = (group.flags ??= {});
      // A switched-off automatic flag is switched on again; an automatic one that applies needs nothing.
      if (flags[no] === null) delete flags[no];
      else if (!automaticNumbers.has(no)) flags[no] ??= {};
    }
    if (change.grade !== undefined) {
      if (change.adjust) group.adjust = change.adjust;
      else delete group.adjust;
      if (change.graded) group.graded = true;
    }
    if (change.clearAdjust) delete group.adjust;
  }
  const problem = editsProblem(result);
  if (problem) throw new Error(`the sheet's changes give invalid edits: ${problem}`);
  return result;
}
