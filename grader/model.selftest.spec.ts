import { expect, test } from '@playwright/test';
import { applyEdits, editsProblem, type GradeEdits } from './apply-edits';
import { defineComments } from './comments';
import { gradeOf, moodleFeedback } from './grade';
import type { Flag, StudentResult, Suggestion } from './types';

const flag = (no: number, points: number, section?: string, sectionPoints?: number): Flag => ({
  key: `K${no}`, no, text: `comment ${no}`, points, ...(section ? { section, sectionPoints } : {}),
});
const suggestion = (no: number, points: number): Suggestion => ({ ...flag(no, points), evidence: 'e', reason: 'r' });
const result = (over: Partial<StudentResult> = {}): StudentResult => ({ id: 'S1', graded: true, flags: [], review: [], memberNames: ['Dana Test'], ...over });
const comments = defineComments({ A: { text: 'a', points: 4 }, B: { text: 'b', points: 3 } });

test('section caps', () => {
  const r = result({ flags: [flag(1, 8, 'q1', 10), flag(2, 5, 'q1', 10), flag(3, 3)] });
  expect(gradeOf(r)).toBe(87);
});

test("the grader's adjustment goes on top of the deductions, within 0-100, and the comments' points still count", () => {
  const r = result({ flags: [flag(1, 4)] });
  const at = (adjust: number, edits: Partial<GradeEdits> = {}) => gradeOf(applyEdits([r], comments, { version: 1, ...edits, groups: { S1: { adjust } } }).results[0]);
  expect(at(2)).toBe(98);
  expect(at(10)).toBe(100);
  expect(at(-10)).toBe(86);
  expect(at(-100)).toBe(0);
  // A comment's points change in the table: the grade follows, the adjustment stays.
  expect(at(-10, { comments: { 1: { points: 6 } } })).toBe(84);
  expect(applyEdits([result({ graded: false })], comments, { version: 1, groups: { S1: { adjust: -1 } } }).results[0].graded).toBe(true);
});

test('editsProblem refuses the old fixed "grade" and checks "adjust"', () => {
  expect(editsProblem({ version: 1, groups: { S1: { grade: 90 } } })).toContain('adjust');
  expect(editsProblem({ version: 1, groups: { S1: { adjust: -12.5 } } })).toBeUndefined();
  expect(editsProblem({ version: 1, groups: { S1: { adjust: 150 } } })).toContain('adjust');
});

test('defineComments copies section points', () => {
  const c = defineComments({ A: { text: 'a', points: 1, section: 'q1' } }, 1, { q1: { title: 'Q1', points: 10 } });
  expect(c.A.sectionPoints).toBe(10);
});

test('accepted suggestion counts, pending does not', () => {
  const r = result({ suggestions: [suggestion(1, 4), suggestion(2, 3)] });
  const edits: GradeEdits = { version: 1, groups: { S1: { suggestions: { '1': 'accepted' } } } };
  const out = applyEdits([r], comments, edits).results[0];
  expect(out.flags.map((f) => f.no)).toEqual([1]);
  expect(gradeOf(out)).toBe(96);
  expect(out.suggestions!.map((s) => [s.no, s.status])).toEqual([[1, 'accepted'], [2, 'pending']]);
});

test('an accepted suggestion follows the same text and points rules as an automatic flag', () => {
  const table = defineComments({ A: { text: 'a', points: 4 }, B: { text: 'b', points: 3 }, U: { text: 'u', points: 2, perUnit: true, max: 6 } });
  const [a, b, u] = [table.A.no, table.B.no, table.U.no];
  // An automatic flag (no. a) and an accepted suggestion (no. b) of the same table.
  const r = result({ flags: [flag(a, 4)], suggestions: [suggestion(b, 3), suggestion(u, 4)] });
  const accept = { suggestions: { [b]: 'accepted', [u]: 'accepted' } } as const;
  const run = (edits: GradeEdits) => applyEdits([r], table, edits).results[0].flags.map((f) => [f.no, f.text, f.points]);

  // A table-wide text and points change reaches both; a per-unit comment keeps its own points.
  const tableEdits = { [a]: { text: 'new A', points: 1 }, [b]: { text: 'new B', points: 1 }, [u]: { text: 'new U', points: 1 } };
  expect(run({ version: 1, comments: tableEdits, groups: { S1: accept } })).toEqual([[a, 'new A', 1], [b, 'new B', 1], [u, 'new U', 4]]);

  // A value typed for this group wins over the table's, and so does removing the flag.
  const own = { version: 1, comments: tableEdits, groups: { S1: { ...accept, flags: { [a]: { points: 7 }, [b]: { points: 5, detail: 'x' }, [u]: null } } } } as GradeEdits;
  const out = applyEdits([r], table, own).results[0];
  expect(out.flags.map((f) => [f.no, f.points, f.detail])).toEqual([[a, 7, undefined], [b, 5, 'x']]);
});

test('rejected suggestion stays rejected', () => {
  const r = result({ suggestions: [suggestion(1, 4)] });
  const edits: GradeEdits = { version: 1, groups: { S1: { suggestions: { '1': 'rejected' } } } };
  const out = applyEdits([r], comments, edits).results[0];
  expect(out.flags).toEqual([]);
  expect(out.suggestions![0].status).toBe('rejected');
});

test('editsProblem rejects suggestions value "maybe"', () => {
  const problem = editsProblem({ version: 1, groups: { S1: { suggestions: { '1': 'maybe' } } } });
  expect(problem).toContain('suggestions');
});

test('editsProblem checks suggestionItems', () => {
  expect(editsProblem({ version: 1, groups: { S1: { suggestionItems: { '1': { '0': 'accepted', '2': 'rejected' } } } } })).toBeUndefined();
  expect(editsProblem({ version: 1, groups: { S1: { suggestionItems: { '1': { '0': 'maybe' } } } } })).toContain('suggestionItems');
  expect(editsProblem({ version: 1, groups: { S1: { suggestionItems: { '1': { x: 'accepted' } } } } })).toContain('item number');
  expect(editsProblem({ version: 1, groups: { S1: { suggestionItems: { '1': 'accepted' } } } })).toContain('suggestionItems');
});

test('moodleFeedback has no ID lines', () => {
  const text = moodleFeedback(result({ flags: [flag(1, 4)] }));
  expect(text).not.toContain('ת"ז');
  expect(text).toContain('ציון: 96');
});
