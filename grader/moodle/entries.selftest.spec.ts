import { test, expect } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { flag } from '../../gui/test-fixtures';
import type { GradeEdits } from '../apply-edits';
import type { StudentResult, Submission } from '../types';
import type { MoodleEntries } from './entries';
import { MEMBERS_CHANGED } from './result-members';

// Synthetic people only. 123456782 and 987654324 are valid ID numbers (check digit computed), used to prove they never reach the feedback.
const ID_NUMBER = '123456782';
const OTHER_ID = '987654324';
const NAMES = { a1: 'דנה לוי', a2: 'רון שמיר', a3: 'נועה בר', b1: 'אמיר כץ', b2: 'יעל אור' };

const sheet = (rows: [string, string][]) => `Identifier,Full name,Status\n${rows.map(([id, name]) => `${id},${name},Submitted`).join('\n')}\n`;
const member = (participantId: string, name: string, dept: string) => ({ participantId, name, dept, matched: true });

/** Two courses; group 111111 is a cross-course pair, 222222 has a pending suggestion, 333333 is ungraded, a3 and b2 submitted nothing. */
function makeRoot(dir: string, edits?: GradeEdits, results?: StudentResult[]): string {
  const write = (rel: string, data: string) => {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), data);
  };
  write('exercises/ex1/moodle/A.csv', sheet([['1001', NAMES.a1], ['1002', NAMES.a2], ['1003', NAMES.a3]]));
  write('exercises/ex1/moodle/B.csv', sheet([['2001', NAMES.b1], ['2002', NAMES.b2]]));
  const subs: Submission[] = [
    { id: '111111', source: 's1', uploaders: ['1001'], members: [member('1001', NAMES.a1, 'A'), member('2001', NAMES.b1, 'B'), { name: 'Unlisted', idNumber: ID_NUMBER, matched: false }] },
    { id: '222222', source: 's2', uploaders: ['1002'], members: [member('1002', NAMES.a2, 'A')] },
    { id: '333333', source: 's3', uploaders: ['2002'], members: [member('2002', NAMES.b2, 'B')] },
  ];
  write('.work/ex1/manifest.json', JSON.stringify(subs));
  const base: StudentResult[] = results ?? [
    { id: '111111', graded: true, flags: [flag('DDL_ERRORS', undefined, `${NAMES.a1} ${ID_NUMBER}`)], review: [] },
    { id: '222222', graded: true, flags: [], review: [], suggestions: [{ ...flag('ERD_ISA'), evidence: 'e', reason: 'r' }] },
    { id: '333333', graded: false, flags: [], review: [] },
  ];
  write('results/ex1/results.json', JSON.stringify(base));
  if (edits) write('manual-submissions/ex1/grade-edits.json', JSON.stringify(edits));
  return dir;
}

/** DATA_ROOT is fixed at import time, so the code runs in a child process with GRADER_DATA_ROOT set; it prints `print`'s value as JSON. */
function inRoot<T>(root: string, code: string, print: string): T {
  const out = execFileSync(process.execPath, ['--import', 'tsx', '-e', `${code}; console.log(JSON.stringify(${print}));`], { env: { ...process.env, GRADER_DATA_ROOT: root }, encoding: 'utf8' });
  return JSON.parse(out);
}
const ENTRIES = `require('./grader/moodle/entries').moodleEntries('ex1')`;
const entriesIn = (root: string, before = '') => inRoot<MoodleEntries>(root, before, ENTRIES);
const writePairs = (root: string, pairs: Record<string, string[]>) => {
  fs.mkdirSync(path.join(root, 'manual-submissions/ex1'), { recursive: true });
  fs.writeFileSync(path.join(root, 'manual-submissions/ex1/pairs.json'), JSON.stringify(pairs));
};
const rowOf = (e: MoodleEntries, id: string) => e.courses.flatMap((c) => c.rows).find((r) => r.participantId === id)!;

test.describe('moodle entries', () => {
  test('entries give both partners the same grade, each in own dept', ({}, info) => {
    const e = entriesIn(makeRoot(info.outputPath('data')));
    expect(e.courses.map((c) => c.dept)).toEqual(['A', 'B']);
    const [a1, b1] = [rowOf(e, '1001'), rowOf(e, '2001')];
    expect(e.courses[0].rows.map((r) => r.participantId)).toContain('1001');
    expect(e.courses[1].rows.map((r) => r.participantId)).toContain('2001');
    expect(a1.grade).toBeDefined();
    expect(b1.grade).toBe(a1.grade);
    expect(b1.feedback).toBe(a1.feedback);
    expect(b1.submissionId).toBe('111111');
    // Sorted by name with Hebrew collation.
    expect(e.courses[1].rows.map((r) => r.name)).toEqual([NAMES.b1, NAMES.b2].sort((x, y) => x.localeCompare(y, 'he')));
  });

  test('student without submission listed under noSubmission', ({}, info) => {
    const e = entriesIn(makeRoot(info.outputPath('data')));
    // Only what the page shows: the worksheet's other fields (status, email…) stay on the server.
    expect(e.noSubmission).toEqual([{ participantId: '1003', name: NAMES.a3, dept: 'A' }]);
  });

  test('pending suggestion marks row review, ungraded has no grade, a decided suggestion clears it', ({}, info) => {
    const e = entriesIn(makeRoot(info.outputPath('data')));
    expect(rowOf(e, '1002').status).toBe('review');
    expect(rowOf(e, '2002')).toMatchObject({ status: 'ungraded', feedback: '' });
    expect(rowOf(e, '2002').grade).toBeUndefined();
    expect(rowOf(e, '1001').status).toBe('graded');
    const no = flag('ERD_ISA').no;
    const decided = entriesIn(makeRoot(info.outputPath('data2'), { version: 1, groups: { '222222': { suggestions: { [no]: 'rejected' } } } }));
    expect(rowOf(decided, '1002').status).toBe('graded');
  });

  test("the grade is the one after the grader edits, the grader's adjustment included", ({}, info) => {
    const computed = rowOf(entriesIn(makeRoot(info.outputPath('plain'))), '1001').grade!;
    const e = entriesIn(makeRoot(info.outputPath('data'), { version: 1, groups: { '111111': { adjust: -3 } } }));
    expect(rowOf(e, '1001').grade).toBe(computed - 3);
    expect(rowOf(e, '2001').grade).toBe(computed - 3);
  });

  test('feedback has no ID numbers and no names', ({}, info) => {
    const e = entriesIn(makeRoot(info.outputPath('data')));
    const rows = e.courses.flatMap((c) => c.rows);
    for (const r of rows) {
      expect(r.feedback).not.toMatch(/\d{9}/);
      expect(r.feedback).not.toContain(ID_NUMBER);
      for (const name of Object.values(NAMES)) expect(r.feedback).not.toContain(name);
    }
    expect(rowOf(e, '1001').feedback).toContain('ציון:');
  });

  test('after a pairs.json override the feedback still names nobody: no ID number, no roster name, other numbers whole', ({}, info) => {
    // SQL Server's duplicate-key text quotes the student's own INSERT: an ID number, a name of someone in the roster.
    const detail = `Violation of PRIMARY KEY constraint. The duplicate key value is (${OTHER_ID}). ${NAMES.a3}, 87654321, 1234567890, 10010`;
    const root = makeRoot(info.outputPath('data'), undefined, [{ id: '111111', graded: true, flags: [flag('DDL_ERRORS', undefined, detail)], review: [] }]);
    // The members now come from the roster (no ID numbers): the scrub must not depend on them.
    writePairs(root, { '111111': ['1001', '2001'] });
    const e = entriesIn(root, `require('./grader/moodle/members').resolveMembers('ex1', require('./grader/manifest').loadManifest('ex1'))`);
    const feedback = rowOf(e, '1001').feedback;
    expect(feedback).not.toContain(OTHER_ID);
    expect(feedback).not.toContain('87654321');
    expect(feedback).not.toContain(NAMES.a3);
    // A number of another length stays, and a participant ID (1001) is not cut out of a longer number.
    expect(feedback).toContain('1234567890');
    expect(feedback).toContain('10010');
    expect(feedback).toContain('The duplicate key value is');
  });

  test('a damaged results.json is an error, not a list of ungraded students', ({}, info) => {
    const root = makeRoot(info.outputPath('data'));
    fs.writeFileSync(path.join(root, 'results/ex1/results.json'), '[{"id": "111111", ');
    expect(() => entriesIn(root)).toThrow();
  });

  test('a checked result with review reasons is not highlighted in the Moodle list; a stale one still is', ({}, info) => {
    const reason = 'סיבה לבדיקה ידנית';
    const results: StudentResult[] = [
      { id: '111111', graded: true, flags: [], review: [reason] },
      // A suggestion still waits for a decision: it changes the grade, so "checked" doesn't settle it.
      { id: '222222', graded: true, flags: [], review: [reason], suggestions: [{ ...flag('ERD_ISA'), evidence: 'e', reason: 'r' }] },
      { id: '333333', graded: true, flags: [], review: [reason] },
    ];
    const checked = { checked: true };
    const root = makeRoot(info.outputPath('data'), { version: 1, groups: { '111111': checked, '222222': checked, '333333': checked } }, results);
    // 333333's members changed after the grade run: its GROUP_SIZE note is not in the result yet.
    const file = path.join(root, '.work/ex1/manifest.json');
    const subs = JSON.parse(fs.readFileSync(file, 'utf8')) as Submission[];
    subs[2].notes = ['GROUP_SIZE'];
    fs.writeFileSync(file, JSON.stringify(subs));
    const e = entriesIn(root);
    expect(rowOf(e, '1001').status).toBe('graded');
    expect(rowOf(e, '2001').status).toBe('graded');
    expect(rowOf(e, '1002').status).toBe('review');
    expect(rowOf(e, '2002')).toMatchObject({ status: 'review', reason: MEMBERS_CHANGED });
    // Not checked: the review reasons keep the row highlighted.
    expect(rowOf(entriesIn(makeRoot(info.outputPath('data2'), undefined, results)), '1001').status).toBe('review');
  });

  test('a member outside the roster is listed as unmatched, and a student in two groups is flagged, not picked', ({}, info) => {
    const root = makeRoot(info.outputPath('data'));
    const file = path.join(root, '.work/ex1/manifest.json');
    const subs = JSON.parse(fs.readFileSync(file, 'utf8')) as Submission[];
    subs[1].members!.push(member('1001', NAMES.a1, 'A'));
    fs.writeFileSync(file, JSON.stringify(subs));
    const e = entriesIn(root);
    expect(e.unmatched).toContainEqual(expect.objectContaining({ submissionId: '111111', name: 'Unlisted', id: ID_NUMBER }));
    const twice = e.unmatched.filter((u) => u.name === NAMES.a1);
    expect(twice.map((u) => u.submissionId).sort()).toEqual(['111111', '222222']);
    const rows = e.courses.flatMap((c) => c.rows).filter((r) => r.participantId === '1001');
    expect(rows.map((r) => r.submissionId).sort()).toEqual(['111111', '222222']);
    expect(rows.every((r) => r.status === 'review')).toBe(true);
  });
});

test.describe('set members', () => {
  test('patches only the member fields of results.json: other rows and fields stay as they were', ({}, info) => {
    const root = makeRoot(info.outputPath('data'));
    const file = path.join(root, 'results/ex1/results.json');
    const before = JSON.parse(fs.readFileSync(file, 'utf8'));
    // A row without flags and with a field of its own, and a damaged row: neither is filled in nor dropped.
    delete before[1].flags;
    before[1].kept = 'as is';
    before.push('not a result');
    fs.writeFileSync(file, JSON.stringify(before));
    const out = inRoot<{ stale: string[] }>(root, `const out = require('./grader/moodle/set-members').setMembers('ex1', '222222', ['1002', '1003'])`, 'out');
    expect(out).toEqual({ stale: [] });
    const after = JSON.parse(fs.readFileSync(file, 'utf8'));
    expect(after).toHaveLength(before.length);
    expect(after[1]).toEqual({ ...before[1], group: '222222', students: ['1002', '1003'], memberNames: [NAMES.a2, NAMES.a3], idNumbers: [] });
    expect(after[3]).toBe('not a result');
    expect(JSON.parse(fs.readFileSync(path.join(root, 'manual-submissions/ex1/pairs.json'), 'utf8'))).toEqual({ '222222': ['1002', '1003'] });
  });
});
