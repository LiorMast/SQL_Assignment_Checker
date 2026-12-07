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
    const before: GradeEdits = { version: 1, groups: { a: { grade: 90 } }, comments: { 201: { text: 'x', points: 1 } } };
    const after: GradeEdits = { version: 1, groups: { a: { grade: 95 }, b: { checked: true } } };
    expect(diffEdits(before, after)).toEqual({
      patch: { groups: { a: { grade: 95 }, b: { checked: true } }, comments: { 201: null } },
      base: { groups: { a: { grade: 90 }, b: null }, comments: { 201: { text: 'x', points: 1 } } },
    });
  });

  test('diffEdits ignores key order', () => {
    const before: GradeEdits = { version: 1, groups: { a: { grade: 1, checked: true } } };
    const after: GradeEdits = { version: 1, groups: { a: { checked: true, grade: 1 } } };
    expect(diffEdits(before, after)).toBeUndefined();
  });

  test('merge applies patches to different groups from two devices', () => {
    const start: GradeEdits = { version: 1, groups: { a: { grade: 90 } } };
    const d1 = diffEdits(start, { version: 1, groups: { a: { grade: 90 }, b: { checked: true } } })!;
    const d2 = diffEdits(start, { version: 1, groups: { a: { grade: 90 }, c: { grade: 70 } } })!;
    const m1 = mergeEditsPatch(start, d1.patch, d1.base);
    expect('edits' in m1).toBe(true);
    const m2 = mergeEditsPatch((m1 as { edits: GradeEdits }).edits, d2.patch, d2.base);
    expect(m2).toEqual({ edits: { version: 1, groups: { a: { grade: 90 }, b: { checked: true }, c: { grade: 70 } } } });
  });

  test('merge refuses a stale patch for the same group', () => {
    const start: GradeEdits = { version: 1, groups: { a: { grade: 90 } } };
    const d = diffEdits(start, { version: 1, groups: { a: { grade: 80 } } })!;
    const current: GradeEdits = { version: 1, groups: { a: { grade: 99 } } };
    expect(mergeEditsPatch(current, d.patch, d.base)).toEqual({ conflicts: { groups: { a: { grade: 99 } } } });
  });

  test('merge deletes keys set to null and drops empty maps', () => {
    const start: GradeEdits = { version: 1, groups: { a: { grade: 90 } } };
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

  test('a table-wide change of a comment reaches its accepted suggestion', () => {
    const m = new GradesModel(base(), { version: 1 });
    const isa = no('ERD_ISA');
    m.ops.acceptSuggestion(SUB_ID, isa);
    m.ops.setCommentPoints(isa, 1);
    m.ops.setCommentText(isa, 'נוסח חדש');
    const flag = m.view.byName.get(SUB_ID)!.r.flags.find((f) => f.no === isa)!;
    expect([flag.text, flag.points]).toEqual(['נוסח חדש', 1]);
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
