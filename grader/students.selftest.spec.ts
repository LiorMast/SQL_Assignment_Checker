import { test, expect } from '@playwright/test';
import type { Extract } from './ai/extract';
import { MEMBER_REVIEWS } from './moodle/result-members';
import type { Roster, RosterStudent } from './moodle/roster';
import { PROCEDURE_C } from './procedure-comments';
import { STUDENT_ISSUES as I, studentsOverview, type ExerciseData, type StudentsOverview } from './students';
import type { Member, Submission } from './types';

// Synthetic people only. 123456782, 987654324 and 111111118 are valid ID numbers (check digit computed); 123456789 is not.
const ID = { dana: '123456782', ron: '987654324', other: '111111118', bad: '123456789' };
const NAMES = { dana: 'דנה לוי', ron: 'רון שמיר', noa: 'נועה בר', amir: 'אמיר כץ' };

/** Each exercise has its own participant IDs (as in Moodle): the same people get other numbers in ex2. */
function roster(prefix: string): Roster {
  const students: RosterStudent[] = [
    { participantId: `${prefix}1`, name: NAMES.dana, dept: 'A' },
    { participantId: `${prefix}2`, name: NAMES.ron, dept: 'A' },
    { participantId: `${prefix}3`, name: NAMES.noa, dept: 'A' },
    { participantId: `${prefix}4`, name: NAMES.amir, dept: 'B' },
  ];
  return { students, byParticipant: new Map(students.map((s) => [s.participantId, s])) };
}

const member = (r: Roster, pid: string, idNumber?: string): Member => {
  const s = r.byParticipant.get(pid)!;
  return { participantId: pid, name: s.name, dept: s.dept, matched: true, ...(idNumber ? { idNumber } : {}) };
};

const extract = (submitters: Extract['submitters']): Extract =>
  ({ submitters, approval: { found: false }, sections: [], constraintsListed: 0, answers: [], ai: true, verified: {}, sqlSource: {} }) as unknown as Extract;

function exercise(name: string, r: Roster, subs: [Submission, Extract | undefined][]): ExerciseData {
  return { exercise: name, roster: r, subs: subs.map(([s]) => s), extracts: new Map(subs.map(([s, e]) => [s.id, e])) };
}

const issuesStarting = (o: StudentsOverview, prefix: string) => o.issues.filter((i) => i.text.startsWith(prefix));
const refIds = (o: StudentsOverview, prefix: string) => issuesStarting(o, prefix).flatMap((i) => i.refs.map((r) => `${r.exercise}:${r.submissionId}`));

test.describe('students overview', () => {
  test('the same pair in two exercises is one group with both submissions, and nothing is wrong', () => {
    const [r1, r2] = [roster('10'), roster('20')];
    const o = studentsOverview([
      exercise('ex1', r1, [[{ id: '111', source: 's', members: [member(r1, '101', ID.dana), member(r1, '102', ID.ron)] }, extract([{ name: NAMES.dana, id: ID.dana }, { name: 'שמיר רון', id: ID.ron }])]]),
      exercise('ex2', r2, [[{ id: '211', source: 's', members: [member(r2, '201', ID.dana), member(r2, '202', ID.ron)] }, extract([{ name: NAMES.dana, id: ID.dana }, { name: NAMES.ron, id: ID.ron }])]]),
    ]);
    expect(o.groups).toHaveLength(1);
    expect(o.groups[0].submissions).toEqual([{ exercise: 'ex1', submissionId: '111' }, { exercise: 'ex2', submissionId: '211' }]);
    expect(o.groups[0].members.map((m) => [m.name, m.idNumbers])).toEqual([[NAMES.dana, [ID.dana]], [NAMES.ron, [ID.ron]]]);
    expect(o.issues).toEqual([]);
    expect(o.noSubmission).toEqual([
      { exercise: 'ex1', students: [{ participantId: '104', name: NAMES.amir, dept: 'B' }, { participantId: '103', name: NAMES.noa, dept: 'A' }] },
      { exercise: 'ex2', students: [{ participantId: '204', name: NAMES.amir, dept: 'B' }, { participantId: '203', name: NAMES.noa, dept: 'A' }] },
    ]);
  });

  test('a partner change between exercises is reported on every submission of the student', () => {
    const [r1, r2] = [roster('10'), roster('20')];
    const o = studentsOverview([
      exercise('ex1', r1, [[{ id: '111', source: 's', members: [member(r1, '101', ID.dana), member(r1, '102', ID.ron)] }, extract([{ name: NAMES.dana, id: ID.dana }, { name: NAMES.ron, id: ID.ron }])]]),
      exercise('ex2', r2, [
        [{ id: '211', source: 's', members: [member(r2, '201', ID.dana), member(r2, '203', ID.other)] }, extract([{ name: NAMES.dana, id: ID.dana }, { name: NAMES.noa, id: ID.other }])],
        [{ id: '212', source: 's', members: [member(r2, '202', ID.ron)] }, extract([{ name: NAMES.ron, id: ID.ron }])],
      ]),
    ]);
    expect(o.groups).toHaveLength(3);
    expect(issuesStarting(o, I.GROUP_CHANGED).map((i) => i.text).sort()).toEqual([`${I.GROUP_CHANGED}${NAMES.dana}`, `${I.GROUP_CHANGED}${NAMES.ron}`].sort());
    expect(refIds(o, `${I.GROUP_CHANGED}${NAMES.dana}`)).toEqual(['ex1:111', 'ex2:211']);
  });

  test('missing and invalid ID numbers, a member the PDF does not name and a PDF name outside the group', () => {
    const r = roster('10');
    const o = studentsOverview([
      exercise('ex1', r, [
        // Dana has no ID in the PDF; Ron's fails the check digit.
        [{ id: '111', source: 's', members: [member(r, '101'), member(r, '102')] }, extract([{ name: NAMES.dana }, { name: NAMES.ron, id: ID.bad }])],
        // Noa uploaded but the PDF names only Amir, who is not a member (pairs.json chose the members).
        [{ id: '112', source: 's', members: [member(r, '103')] }, extract([{ name: NAMES.amir, id: ID.other }])],
        // No AI extract: the names were never read.
        [{ id: '113', source: 's', members: [member(r, '104')] }, undefined],
      ]),
    ]);
    const texts = o.issues.map((i) => i.text);
    expect(texts).toContain(`${I.NO_ID}${NAMES.dana}`);
    expect(texts).toContain(`${I.BAD_ID}${NAMES.ron} (${ID.bad})`);
    expect(texts).not.toContain(`${I.NO_ID}${NAMES.ron}`);
    expect(refIds(o, `${I.NOT_IN_PDF}${NAMES.noa}`)).toEqual(['ex1:112']);
    expect(refIds(o, `${I.NOT_IN_GROUP}${NAMES.amir}`)).toEqual(['ex1:112']);
    expect(refIds(o, I.NO_EXTRACT)).toEqual(['ex1:113']);
  });

  test('one ID number on two people, and two ID numbers on one person', () => {
    const r = roster('10');
    const o = studentsOverview([
      exercise('ex1', r, [
        [{ id: '111', source: 's', members: [member(r, '101', ID.dana)] }, extract([{ name: NAMES.dana, id: ID.dana }])],
        [{ id: '112', source: 's', members: [member(r, '102', ID.dana)] }, extract([{ name: NAMES.ron, id: ID.dana }])],
        [{ id: '113', source: 's', members: [member(r, '103', ID.other)] }, extract([{ name: NAMES.noa, id: ID.other }, { name: 'נועה  בר', id: ID.ron }])],
      ]),
    ]);
    expect(refIds(o, `${I.SAME_ID}${ID.dana} – `)).toEqual(['ex1:111', 'ex1:112']);
    expect(issuesStarting(o, I.TWO_IDS).map((i) => i.text)).toEqual([`${I.TWO_IDS}${NAMES.noa} – ${ID.other}, ${ID.ron}`]);
  });

  test("resolveMembers' review reasons and the group-size note are listed once, with every submission they are on", () => {
    const r = roster('10');
    const shared = `${MEMBER_REVIEWS.SHARED}${NAMES.dana}`;
    const o = studentsOverview([
      exercise('ex1', r, [
        [{ id: '111', source: 's', members: [member(r, '101', ID.dana)], reviews: [shared, 'סיבה אחרת'], notes: ['GROUP_SIZE'] }, extract([{ name: NAMES.dana, id: ID.dana }])],
        [{ id: '112', source: 's', members: [member(r, '101', ID.dana), member(r, '102', ID.ron)], reviews: [shared] }, extract([{ name: NAMES.dana, id: ID.dana }, { name: NAMES.ron, id: ID.ron }])],
      ]),
    ]);
    expect(refIds(o, shared)).toEqual(['ex1:111', 'ex1:112']);
    expect(refIds(o, PROCEDURE_C.GROUP_SIZE.text)).toEqual(['ex1:111']);
    expect(o.issues.map((i) => i.text)).not.toContain('סיבה אחרת');
  });

  test('a member not in the roster is its own person, kept apart from a roster student of the same name', () => {
    const r = roster('10');
    const o = studentsOverview([
      exercise('ex1', r, [[{ id: '111', source: 's', members: [member(r, '101', ID.dana), { name: 'Dana Levi', idNumber: ID.ron, matched: false }] }, extract([{ name: NAMES.dana, id: ID.dana }, { name: 'Dana Levi', id: ID.ron }])]]),
    ]);
    expect(o.groups[0].members.map((m) => [m.name, m.inRoster])).toEqual([[NAMES.dana, true], ['Dana Levi', false]]);
    expect(o.issues).toEqual([]);
  });
});
