import { test, expect } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { flag } from '../../gui/test-fixtures';
import type { GradeEdits } from '../apply-edits';
import type { StudentResult, Submission } from '../types';
import type { MoodleEntries } from './entries';

// Synthetic people only. 123456782 is a valid ID number (check digit computed), used to prove it never reaches the feedback.
const ID_NUMBER = '123456782';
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
    { id: '111111', source: 's1', members: [member('1001', NAMES.a1, 'A'), member('2001', NAMES.b1, 'B'), { name: 'Unlisted', idNumber: ID_NUMBER, matched: false }] },
    { id: '222222', source: 's2', members: [member('1002', NAMES.a2, 'A')] },
    { id: '333333', source: 's3', members: [member('2002', NAMES.b2, 'B')] },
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

/** DATA_ROOT is fixed at import time, so moodleEntries runs in a child process with GRADER_DATA_ROOT set. */
function entriesIn(root: string): MoodleEntries {
  const code = `const { moodleEntries } = require('./grader/moodle/entries'); console.log(JSON.stringify(moodleEntries('ex1')));`;
  const out = execFileSync(process.execPath, ['--import', 'tsx', '-e', code], { env: { ...process.env, GRADER_DATA_ROOT: root }, encoding: 'utf8' });
  return JSON.parse(out);
}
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
    expect(e.noSubmission.map((s) => s.participantId)).toEqual(['1003']);
    expect(e.noSubmission[0]).toMatchObject({ name: NAMES.a3, dept: 'A' });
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

  test('the grade is the one after the grader edits, a typed grade included', ({}, info) => {
    const e = entriesIn(makeRoot(info.outputPath('data'), { version: 1, groups: { '111111': { grade: 77 } } }));
    expect(rowOf(e, '1001').grade).toBe(77);
    expect(rowOf(e, '2001').grade).toBe(77);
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
