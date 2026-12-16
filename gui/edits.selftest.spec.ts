import { test, expect } from '@playwright/test';
import { diffEdits, mergeEditsPatch } from './shared/edits-patch';
import type { GradeEdits } from '../grader/apply-edits';
import { exercises } from '../exercises/registry';
import { C } from '../exercises/ex1/comments';
import { gradeOf } from '../grader/grade';
import { ex1Results, flag, SUB_ID } from './test-fixtures';
import { GradesModel, type GradesBase } from './client/grades/model';

test.describe('edits patch', () => {
  test('diffEdits finds changed groups and comments', () => {
    const before: GradeEdits = { version: 1, groups: { a: { adjust: 90 } }, comments: { 201: { text: 'x', points: 1 } } };
    const after: GradeEdits = { version: 1, groups: { a: { adjust: 95 }, b: { checked: true } } };
    expect(diffEdits(before, after)).toEqual({
      patch: { groups: { a: { adjust: 95 }, b: { checked: true } }, comments: { 201: null } },
      base: { groups: { a: { adjust: 90 }, b: null }, comments: { 201: { text: 'x', points: 1 } } },
    });
  });

  test('diffEdits ignores key order', () => {
    const before: GradeEdits = { version: 1, groups: { a: { adjust: 1, checked: true } } };
    const after: GradeEdits = { version: 1, groups: { a: { checked: true, adjust: 1 } } };
    expect(diffEdits(before, after)).toBeUndefined();
  });

  test('merge applies patches to different groups from two devices', () => {
    const start: GradeEdits = { version: 1, groups: { a: { adjust: 90 } } };
    const d1 = diffEdits(start, { version: 1, groups: { a: { adjust: 90 }, b: { checked: true } } })!;
    const d2 = diffEdits(start, { version: 1, groups: { a: { adjust: 90 }, c: { adjust: 70 } } })!;
    const m1 = mergeEditsPatch(start, d1.patch, d1.base);
    expect('edits' in m1).toBe(true);
    const m2 = mergeEditsPatch((m1 as { edits: GradeEdits }).edits, d2.patch, d2.base);
    expect(m2).toEqual({ edits: { version: 1, groups: { a: { adjust: 90 }, b: { checked: true }, c: { adjust: 70 } } } });
  });

  test('merge refuses a stale patch for the same group', () => {
    const start: GradeEdits = { version: 1, groups: { a: { adjust: 90 } } };
    const d = diffEdits(start, { version: 1, groups: { a: { adjust: 80 } } })!;
    const current: GradeEdits = { version: 1, groups: { a: { adjust: 99 } } };
    expect(mergeEditsPatch(current, d.patch, d.base)).toEqual({ conflicts: { groups: { a: { adjust: 99 } } } });
  });

  test('merge deletes keys set to null and drops empty maps', () => {
    const start: GradeEdits = { version: 1, groups: { a: { adjust: 90 } } };
    const d = diffEdits(start, { version: 1 })!;
    expect(mergeEditsPatch(start, d.patch, d.base)).toEqual({ edits: { version: 1 } });
  });
});

test.describe('grades model', () => {
  const no = (key: keyof typeof C) => C[key].no;
  const base = (): GradesBase => ({
    meta: { exercise: 'ex1', title: 't', sheetName: 's', gradeHeader: 'h', commentsVersion: 'v' },
    comments: exercises.ex1.comments,
    results: ex1Results(),
    stale: [],
    courses: {},
  });
  const grade = (m: GradesModel) => m.view.byName.get(SUB_ID)!.grade;

  test('model ops write the edits the grades tab saves', () => {
    const m = new GradesModel(base(), { version: 1 });
    const o = m.ops;
    o.setPoints(SUB_ID, no('DDL_ERRORS'), 4);
    o.setDetail(SUB_ID, no('DDL_ERRORS'), 'טבלה אחת');
    o.add(SUB_ID, no('DDL_TABLE_ORDER'));
    o.setCommentText(no('DDL_TABLE_ORDER'), 'נוסח חדש');
    o.setChecked(SUB_ID, true);
    o.dismiss(SUB_ID, 'נראה כמו פתרון של השנה שעברה', true);
    o.addNote(SUB_ID, 'לבדוק שוב');
    expect(o.addComment('הערה ידנית', 3)).toBe(201);
    o.setCommentPoints(no('DDL_TABLE_ORDER'), 6);

    const edits = JSON.parse(m.editsJson()) as GradeEdits;
    expect(edits.groups?.[SUB_ID]).toEqual({
      flags: { [no('DDL_ERRORS')]: { points: 4, detail: 'טבלה אחת' }, [no('DDL_TABLE_ORDER')]: {} },
      checked: true,
      dismissed: ['נראה כמו פתרון של השנה שעברה'],
      notes: ['לבדוק שוב'],
    });
    expect(edits.comments).toEqual({ [no('DDL_TABLE_ORDER')]: { text: 'נוסח חדש', points: 6 }, 201: { text: 'הערה ידנית', points: 3 } });
    expect(m.view.byName.get(SUB_ID)!.r.flags.map((f) => [f.no, f.points])).toEqual([[no('DDL_TABLE_ORDER'), 6], [no('DDL_ERRORS'), 4]].sort((a, b) => a[0] - b[0]));
    expect(m.undo()).toBe(true);
    expect(m.edits.comments![no('DDL_TABLE_ORDER')]).toEqual({ text: 'נוסח חדש' });
    expect(m.redo()).toBe(true);
    expect(m.edits.comments![no('DDL_TABLE_ORDER')].points).toBe(6);
  });

  test("a typed grade is kept as the grader's adjustment, and the comments' points still move the grade", () => {
    const m = new GradesModel(base(), { version: 1 });
    const computed = () => m.view.byName.get(SUB_ID)!.computed;
    m.ops.add(SUB_ID, no('DDL_TABLE_ORDER'));
    const before = computed();
    m.ops.setGrade(SUB_ID, before - 5);
    expect(m.edits.groups?.[SUB_ID]?.adjust).toBe(-5);
    expect(grade(m)).toBe(before - 5);
    // A comment's points change: the computed grade moves, and the grade with it.
    m.ops.setCommentPoints(no('DDL_TABLE_ORDER'), C.DDL_TABLE_ORDER.points + 2);
    expect(computed()).toBe(before - 2);
    expect(grade(m)).toBe(before - 7);
    // Typing the computed grade, or nothing, follows the deductions again.
    m.ops.setGrade(SUB_ID, computed());
    expect(m.edits.groups?.[SUB_ID]?.adjust).toBeUndefined();
    m.ops.setGrade(SUB_ID, computed() + 3);
    expect(m.edits.groups?.[SUB_ID]?.adjust).toBe(3);
    m.ops.setGrade(SUB_ID, undefined);
    expect(m.edits.groups?.[SUB_ID]?.adjust).toBeUndefined();
    expect(grade(m)).toBe(computed());
  });

  test('commit reports no change, caps undo, and replaceKeys takes no undo step', () => {
    const m = new GradesModel(base(), { version: 1 });
    expect(m.ops.setPoints(SUB_ID, no('DDL_ERRORS'), C.DDL_ERRORS.points)).toBe(false);
    expect(m.undoStack).toHaveLength(0);
    for (let i = 0; i < 305; i++) m.ops.setGrade(SUB_ID, i % 100);
    expect(m.undoStack).toHaveLength(300);
    m.replaceKeys({ groups: { [SUB_ID]: { checked: true }, other: null }, comments: { 201: { text: 'x', points: 1 } } });
    expect(m.undoStack).toHaveLength(300);
    expect(m.edits).toEqual({ version: 1, groups: { [SUB_ID]: { checked: true } }, comments: { 201: { text: 'x', points: 1 } } });
    expect(m.view.byName.get(SUB_ID)!.checked).toBe(true);
    m.ops.deleteComment(201);
    expect(m.edits.comments).toBeUndefined();
  });

  test('the view lists the suggestions with their status, and counts the pending ones', () => {
    const m = new GradesModel(base(), { version: 1 });
    const g = m.view.byName.get(SUB_ID)!;
    expect(g.suggestions.map((s) => [s.no, s.status])).toEqual([[no('ERD_MISSING_ENTITY'), 'pending'], [no('ERD_ISA'), 'pending']].sort((a, b) => (a[0] as number) - (b[0] as number)));
    expect(g.aiPending).toBe(2);
    expect(grade(m)).toBe(100 - C.DDL_ERRORS.points);
  });

  test('accept, reject and reset are one undo step each and write edits.groups[name].suggestions[no]', () => {
    const m = new GradesModel(base(), { version: 1 });
    const o = m.ops;
    const isa = no('ERD_ISA');
    const entity = no('ERD_MISSING_ENTITY');

    expect(o.acceptSuggestion(SUB_ID, isa)).toBe(true);
    expect(m.edits.groups![SUB_ID].suggestions).toEqual({ [isa]: 'accepted' });
    expect(grade(m)).toBe(100 - C.DDL_ERRORS.points - C.ERD_ISA.points);
    expect(m.view.byName.get(SUB_ID)!.r.flags.map((f) => f.no)).toContain(isa);
    expect(m.view.byName.get(SUB_ID)!.aiPending).toBe(1);
    expect(o.acceptSuggestion(SUB_ID, isa)).toBe(false); // already accepted: no step

    expect(o.rejectSuggestion(SUB_ID, entity)).toBe(true);
    expect(m.edits.groups![SUB_ID].suggestions).toEqual({ [isa]: 'accepted', [entity]: 'rejected' });
    expect(grade(m)).toBe(100 - C.DDL_ERRORS.points - C.ERD_ISA.points); // a rejected one costs nothing
    expect(m.view.byName.get(SUB_ID)!.aiPending).toBe(0);
    expect(m.undoStack).toHaveLength(2);

    expect(o.resetSuggestion(SUB_ID, isa)).toBe(true);
    expect(m.edits.groups![SUB_ID].suggestions).toEqual({ [entity]: 'rejected' });
    expect(grade(m)).toBe(100 - C.DDL_ERRORS.points);
    expect(m.undoStack).toHaveLength(3);
    expect(o.resetSuggestion(SUB_ID, entity)).toBe(true);
    expect(m.edits.groups).toBeUndefined(); // nothing left to save

    // The undo steps go back one decision at a time.
    expect(m.undo()).toBe(true);
    expect(m.edits.groups![SUB_ID].suggestions).toEqual({ [entity]: 'rejected' });
    expect(m.undo()).toBe(true);
    expect(m.edits.groups![SUB_ID].suggestions).toEqual({ [isa]: 'accepted', [entity]: 'rejected' });
  });

  test('accept all takes only the pending ones, as one step that one undo restores', () => {
    const m = new GradesModel(base(), { version: 1 });
    const isa = no('ERD_ISA');
    const entity = no('ERD_MISSING_ENTITY');
    m.ops.rejectSuggestion(SUB_ID, entity);
    expect(m.ops.acceptAllSuggestions(SUB_ID)).toBe(true);
    expect(m.edits.groups![SUB_ID].suggestions).toEqual({ [isa]: 'accepted', [entity]: 'rejected' });
    expect(m.undoStack).toHaveLength(2);
    expect(m.ops.acceptAllSuggestions(SUB_ID)).toBe(false);
    expect(m.undo()).toBe(true);
    expect(m.view.byName.get(SUB_ID)!.suggestions.map((s) => s.status).sort()).toEqual(['pending', 'rejected']);

    const fresh = new GradesModel(base(), { version: 1 });
    fresh.ops.acceptAllSuggestions(SUB_ID);
    expect(grade(fresh)).toBe(100 - C.DDL_ERRORS.points - C.ERD_ISA.points - C.ERD_MISSING_ENTITY.points);
    fresh.undo();
    expect(fresh.view.byName.get(SUB_ID)!.aiPending).toBe(2);
    expect(fresh.edits).toEqual({ version: 1 });
  });

  test('an accepted suggestion is edited and removed like an automatic flag, and a decision drops its hand values', () => {
    const m = new GradesModel(base(), { version: 1 });
    const isa = no('ERD_ISA');
    m.ops.acceptSuggestion(SUB_ID, isa);
    // Typing the suggestion's own points is no edit; another value is.
    expect(m.ops.setPoints(SUB_ID, isa, C.ERD_ISA.points)).toBe(false);
    m.ops.setPoints(SUB_ID, isa, 1);
    expect(m.edits.groups![SUB_ID].flags).toEqual({ [isa]: { points: 1 } });
    expect(grade(m)).toBe(100 - C.DDL_ERRORS.points - 1);
    // Removing it takes the flag out (null), the decision stays; restoring brings the suggestion's values back.
    m.ops.remove(SUB_ID, isa);
    expect(m.edits.groups![SUB_ID].flags).toEqual({ [isa]: null });
    expect(m.view.byName.get(SUB_ID)!.removed.map((f) => f.no)).toEqual([isa]);
    m.ops.restore(SUB_ID, isa);
    expect(grade(m)).toBe(100 - C.DDL_ERRORS.points - C.ERD_ISA.points);
    // Rejecting after hand values drops them, so accepting again starts from the suggestion.
    m.ops.setPoints(SUB_ID, isa, 1);
    m.ops.rejectSuggestion(SUB_ID, isa);
    expect(m.edits.groups![SUB_ID]).toEqual({ suggestions: { [isa]: 'rejected' } });
    m.ops.acceptSuggestion(SUB_ID, isa);
    expect(grade(m)).toBe(100 - C.DDL_ERRORS.points - C.ERD_ISA.points);
  });

  test.describe('a suggestion with several items', () => {
    const entity = no('ERD_MISSING_ENTITY');
    const isa = no('ERD_ISA');
    const place = (detail: string) => ({ page: 1, x: 0.5, y: 0.5, detail });
    /** Three missing entities (4 points each) and an ISA comment (4 points, not per item) on two places. */
    const withItems = (): GradesBase => {
      const b = base();
      const [s1, s2] = b.results[0].suggestions!;
      Object.assign(s1, { points: 12, places: [place('חסרה הישות א'), place('חסרה הישות ב'), place('חסרה הישות ג')] });
      Object.assign(s2, { places: [place('אין חץ'), place('אין תת-ישויות')] });
      return b;
    };
    const view = (m: GradesModel) => m.view.byName.get(SUB_ID)!;
    const flagOf = (m: GradesModel, n: number) => view(m).r.flags.find((f) => f.no === n);
    const statusOf = (m: GradesModel, n: number) => view(m).suggestions.find((s) => s.no === n)!;

    test('each item is decided alone; the suggestion settles with the last, counting the items kept', () => {
      const m = new GradesModel(withItems(), { version: 1 });
      expect(m.ops.decideItem(SUB_ID, entity, 0, 'accepted')).toBe(true);
      expect(m.ops.decideItem(SUB_ID, entity, 1, 'rejected')).toBe(true);
      // Still pending: nothing is deducted yet, and the suggestion shows what accepting the rest gives.
      expect(statusOf(m, entity).status).toBe('pending');
      expect(statusOf(m, entity).items).toEqual(['accepted', 'rejected', 'pending']);
      expect(statusOf(m, entity).points).toBe(8);
      expect(flagOf(m, entity)).toBeUndefined();
      expect(view(m).aiPending).toBe(2);

      expect(m.ops.decideItem(SUB_ID, entity, 2, 'accepted')).toBe(true);
      expect(statusOf(m, entity).status).toBe('accepted');
      expect([flagOf(m, entity)?.points, flagOf(m, entity)?.detail]).toEqual([8, 'חסרה הישות א; חסרה הישות ג']);
      expect(m.edits.groups![SUB_ID]).toEqual({ suggestions: { [entity]: 'accepted' }, suggestionItems: { [entity]: { 0: 'accepted', 1: 'rejected', 2: 'accepted' } } });

      // Undoing one item puts the suggestion back to pending.
      expect(m.ops.decideItem(SUB_ID, entity, 2, undefined)).toBe(true);
      expect(statusOf(m, entity).status).toBe('pending');
      expect(flagOf(m, entity)).toBeUndefined();
      // An item the suggestion has not: no change.
      expect(m.ops.decideItem(SUB_ID, entity, 5, 'accepted')).toBe(false);
    });

    test('every item rejected rejects the suggestion; a fixed-points comment keeps its points', () => {
      const m = new GradesModel(withItems(), { version: 1 });
      m.ops.decideItem(SUB_ID, isa, 0, 'rejected');
      m.ops.decideItem(SUB_ID, isa, 1, 'rejected');
      expect(statusOf(m, isa).status).toBe('rejected');
      m.ops.decideItem(SUB_ID, isa, 1, 'accepted');
      expect(statusOf(m, isa).status).toBe('accepted');
      expect([flagOf(m, isa)?.points, flagOf(m, isa)?.detail]).toEqual([C.ERD_ISA.points, 'אין תת-ישויות']);
    });

    test('accepting the whole suggestion keeps the items rejected; rejecting and resetting decide them all', () => {
      const m = new GradesModel(withItems(), { version: 1 });
      m.ops.decideItem(SUB_ID, entity, 1, 'rejected');
      m.ops.acceptSuggestion(SUB_ID, entity);
      expect(statusOf(m, entity).items).toEqual(['accepted', 'rejected', 'accepted']);
      expect(flagOf(m, entity)?.points).toBe(8);
      m.ops.rejectSuggestion(SUB_ID, entity);
      expect(m.edits.groups![SUB_ID]).toEqual({ suggestions: { [entity]: 'rejected' } });
      expect(statusOf(m, entity).items).toEqual(['rejected', 'rejected', 'rejected']);
      m.ops.resetSuggestion(SUB_ID, entity);
      expect(m.edits.groups?.[SUB_ID]).toBeUndefined();
    });

    test("a change of the points per item counts the items kept, pending or accepted, up to the cap", () => {
      const m = new GradesModel(withItems(), { version: 1 });
      m.ops.setCommentPoints(entity, 3);
      expect(statusOf(m, entity).points).toBe(9);
      m.ops.decideItem(SUB_ID, entity, 1, 'rejected');
      m.ops.acceptSuggestion(SUB_ID, entity);
      expect(flagOf(m, entity)?.points).toBe(6);
      m.ops.setCommentMax(entity, 5);
      expect(flagOf(m, entity)?.points).toBe(5);
    });

    test('rejecting one item of a suggestion accepted as a whole keeps the others accepted', () => {
      const m = new GradesModel(withItems(), { version: 1 });
      m.ops.acceptSuggestion(SUB_ID, entity);
      expect(flagOf(m, entity)?.points).toBe(12);
      m.ops.decideItem(SUB_ID, entity, 0, 'rejected');
      expect(statusOf(m, entity).status).toBe('accepted');
      expect(flagOf(m, entity)?.points).toBe(8);
    });
  });

  test('a table-wide change of a comment reaches its accepted suggestion', () => {
    const m = new GradesModel(base(), { version: 1 });
    const isa = no('ERD_ISA');
    m.ops.acceptSuggestion(SUB_ID, isa);
    m.ops.setCommentPoints(isa, 1);
    m.ops.setCommentText(isa, 'נוסח חדש');
    const flag = m.view.byName.get(SUB_ID)!.r.flags.find((f) => f.no === isa)!;
    expect([flag.text, flag.points]).toEqual(['נוסח חדש', 1]);
  });
  test("a comment's uses are counted per course too", () => {
    const b = base();
    b.results.push({ id: 'b1', graded: true, flags: [flag('DDL_ERRORS')], review: [] }, { id: 'b2', graded: true, flags: [flag('DDL_ERRORS'), flag('MISSING_FK')], review: [] });
    b.courses = { [SUB_ID]: 'מדעי המחשב', b1: 'הנדסת מחשבים', b2: 'הנדסת מחשבים' };
    const m = new GradesModel(b, { version: 1 });
    expect(m.view.uses.get(no('DDL_ERRORS'))).toBe(3);
    expect(Object.fromEntries(m.view.courseUses.get(no('DDL_ERRORS'))!)).toEqual({ 'מדעי המחשב': 1, 'הנדסת מחשבים': 2 });
    expect(Object.fromEntries(m.view.courseUses.get(no('MISSING_FK'))!)).toEqual({ 'הנדסת מחשבים': 1 });
  });

  test('a comment already on the group is deducted once more, up to its max', () => {
    const m = new GradesModel(base(), { version: 1 });
    const ddl = no('DDL_ERRORS');
    const isa = no('ERD_ISA');
    const pointsOf = (n: number) => m.view.byName.get(SUB_ID)!.r.flags.find((f) => f.no === n)?.points;
    // Not on the group: nothing to deduct again.
    expect(m.ops.deductAgain(SUB_ID, isa)).toBe(false);
    m.ops.add(SUB_ID, isa);
    expect(m.ops.deductAgain(SUB_ID, isa)).toBe(true);
    expect(pointsOf(isa)).toBe(2 * C.ERD_ISA.points);
    // A per-unit comment adds one unit each time, and stops at its max.
    expect(m.ops.deductAgain(SUB_ID, ddl)).toBe(true);
    expect(pointsOf(ddl)).toBe(2 * C.DDL_ERRORS.points);
    expect(m.edits.groups![SUB_ID].flags![ddl]).toEqual({ points: 2 * C.DDL_ERRORS.points });
    while (m.ops.deductAgain(SUB_ID, ddl));
    expect(pointsOf(ddl)).toBe(C.DDL_ERRORS.max);
    expect(grade(m)).toBe(100 - C.DDL_ERRORS.max! - 2 * C.ERD_ISA.points);
  });

  test("a per-unit comment's points per item and cap change for every group, and deducting again follows them", () => {
    const m = new GradesModel(base(), { version: 1 });
    const ddl = no('DDL_ERRORS');
    const pointsOf = () => m.view.byName.get(SUB_ID)!.r.flags.find((f) => f.no === ddl)?.points;
    expect(m.ops.setCommentPoints(ddl, 3)).toBe(true);
    expect(pointsOf()).toBe(3);
    expect(m.ops.setCommentMax(ddl, 6)).toBe(true);
    expect(m.edits.comments).toEqual({ [ddl]: { points: 3, max: 6 } });
    expect(m.view.comments.find((c) => c.no === ddl)).toMatchObject({ points: 3, max: 6 });
    // Deducted again: the new points per item, up to the new cap.
    expect(m.ops.deductAgain(SUB_ID, ddl)).toBe(true);
    expect(pointsOf()).toBe(6);
    expect(m.ops.deductAgain(SUB_ID, ddl)).toBe(false);
    // Back to the code's values: the table edit goes.
    m.ops.setCommentPoints(ddl, C.DDL_ERRORS.points);
    m.ops.setCommentMax(ddl, C.DDL_ERRORS.max!);
    expect(m.edits.comments).toBeUndefined();
    // A comment that isn't per unit has no cap to change.
    expect(m.ops.setCommentMax(no('ERD_ISA'), 1)).toBe(false);
  });

  test('giving the points back: a hand-added comment left with nothing leaves the group, an automatic one stays at 0', () => {
    const m = new GradesModel(base(), { version: 1 });
    const ddl = no('DDL_ERRORS');
    const isa = no('ERD_ISA');
    const pointsOf = (n: number) => m.view.byName.get(SUB_ID)!.r.flags.find((f) => f.no === n)?.points;
    m.ops.add(SUB_ID, isa);
    m.ops.deductAgain(SUB_ID, isa);
    expect(m.ops.giveBack(SUB_ID, isa)).toBe(true);
    expect(pointsOf(isa)).toBe(C.ERD_ISA.points);
    expect(m.edits.groups![SUB_ID].flags![isa]).toEqual({});
    expect(m.ops.giveBack(SUB_ID, isa)).toBe(true);
    expect(pointsOf(isa)).toBeUndefined();
    expect(m.ops.giveBack(SUB_ID, isa)).toBe(false);

    m.ops.deductAgain(SUB_ID, ddl);
    m.ops.giveBack(SUB_ID, ddl);
    expect(m.edits.groups?.[SUB_ID]).toBeUndefined();
    m.ops.giveBack(SUB_ID, ddl);
    expect(pointsOf(ddl)).toBe(0);
  });

  test('a hand-added flag of a suggested comment survives reject and reset, and keeps its values on accept', () => {
    const isa = no('ERD_ISA');
    const m = new GradesModel(base(), { version: 1 });
    m.ops.add(SUB_ID, isa);
    expect(grade(m)).toBe(100 - C.DDL_ERRORS.points - C.ERD_ISA.points);
    m.ops.rejectSuggestion(SUB_ID, isa);
    expect(m.edits.groups![SUB_ID].flags).toEqual({ [isa]: {} });
    expect(grade(m)).toBe(100 - C.DDL_ERRORS.points - C.ERD_ISA.points);
    m.ops.resetSuggestion(SUB_ID, isa);
    expect(m.view.byName.get(SUB_ID)!.r.flags.map((f) => f.no)).toContain(isa);

    // The grader's own detail and points stay when the suggestion is accepted.
    m.ops.setDetail(SUB_ID, isa, 'פירוט שלי');
    m.ops.setPoints(SUB_ID, isa, 1);
    m.ops.acceptSuggestion(SUB_ID, isa);
    const flag = m.view.byName.get(SUB_ID)!.r.flags.find((f) => f.no === isa)!;
    expect([flag.points, flag.detail]).toEqual([1, 'פירוט שלי']);
    expect(m.view.byName.get(SUB_ID)!.r.flags.filter((f) => f.no === isa)).toHaveLength(1);
  });

  test('a flag switched off before the suggestion was accepted does not remove the accepted one', () => {
    const isa = no('ERD_ISA');
    const m = new GradesModel(base(), { version: 1 });
    m.edits.groups = { [SUB_ID]: { flags: { [isa]: null } } };
    m.replaceBase(base());
    m.ops.acceptSuggestion(SUB_ID, isa);
    expect(m.view.byName.get(SUB_ID)!.r.flags.map((f) => f.no)).toContain(isa);
  });

  test('deductions, the computed grade and the grade agree when a section cap binds', () => {
    // ERD: 16 + 12 + 4 = 32 asked, 30 count.
    const results = ex1Results();
    results[0].suggestions = [
      { ...flag('ERD_MISSING_ENTITY', 16), evidence: 'e', reason: 'r' },
      { ...flag('ERD_MISSING_RELATIONSHIP', 12), evidence: 'e', reason: 'r' },
      { ...flag('ERD_ISA', 4), evidence: 'e', reason: 'r' },
    ];
    const m = new GradesModel({ ...base(), results }, { version: 1 });
    m.ops.acceptAllSuggestions(SUB_ID);
    const g = m.view.byName.get(SUB_ID)!;
    expect(g.deducted).toBe(C.DDL_ERRORS.points + 30);
    expect(g.computed).toBe(100 - g.deducted);
    expect(g.grade).toBe(g.computed);
    expect(g.grade).toBe(gradeOf(g.r));
  });

  test('a suggestion shows the comments table text and points that accepting gives', () => {
    const isa = no('ERD_ISA');
    const m = new GradesModel(base(), { version: 1 });
    m.ops.setCommentText(isa, 'נוסח חדש');
    m.ops.setCommentPoints(isa, 1);
    const s = m.view.byName.get(SUB_ID)!.suggestions.find((x) => x.no === isa)!;
    expect([s.text, s.points]).toEqual(['נוסח חדש', 1]);
    m.ops.acceptSuggestion(SUB_ID, isa);
    const f = m.view.byName.get(SUB_ID)!.r.flags.find((x) => x.no === isa)!;
    expect([f.text, f.points]).toEqual([s.text, s.points]);
  });
});
