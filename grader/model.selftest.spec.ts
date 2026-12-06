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

test('moodleFeedback has no ID lines', () => {
  const text = moodleFeedback(result({ flags: [flag(1, 4)] }));
  expect(text).not.toContain('ת"ז');
  expect(text).toContain('ציון: 96');
});
