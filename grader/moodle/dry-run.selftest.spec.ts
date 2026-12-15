import fs from 'node:fs';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import { mirrorEnv } from '../../tools/moodle-local/mirror';
import { loadDryRun, planDifferences, reportGroups } from './dry-run';
import type { Plan, PlanGroup, PlanStudent, PublishLog } from './publish';

const CS = 'מדעי המחשב';

const member = (name: string, userid: number, grade = '', over: Partial<PlanStudent> = {}): PlanStudent => ({
  name,
  participantId: String(1000 + userid),
  dept: CS,
  userid,
  moodle: { grade, comments: '', feedbackFiles: [], modified: '1700000000', attempt: '0' },
  change: true,
  ...over,
});
const group = (id: string, students: PlanStudent[], over: Partial<PlanGroup> = {}): PlanGroup => ({ id, status: 'ready', reasons: [], grade: 85, students, ...over });
const plan = (groups: PlanGroup[]): Plan => ({
  id: '0123abcd',
  ex: 'ex1',
  mode: 'grade',
  created: '2026-12-15T00:00:00.000Z',
  courses: [{ dept: CS, course: 2577, cmid: 101, assignment: 'מטלת בית 1' }],
  groups,
});

test.describe('planDifferences', () => {
  test('identical groups give no lines', () => {
    const live = plan([group('111111', [member('Test Student', 11), member('Partner One', 12)])]);
    expect(planDifferences(live, structuredClone(live), ['111111'])).toEqual([]);
  });

  test('names the group, the member and the field', () => {
    const live = plan([group('111111', [member('Test Student', 11)])]);
    const local = plan([group('111111', [member('Test Student', 11, '80.00')])]);
    expect(planDifferences(live, local, ['111111'])).toEqual(['111111 Test Student: moodle.grade: live "", local "80.00"']);
  });

  test('a group missing locally, or another status', () => {
    const live = plan([group('222222', [member('Solo Student', 13)]), group('333333', [member('Other Student', 14)])]);
    const local = plan([group('333333', [member('Other Student', 14)], { status: 'held' })]);
    expect(planDifferences(live, local, ['222222', '333333'])).toEqual(['222222: not in the local preview', '333333: status: live "ready", local "held"']);
  });

  test('ignores groups not chosen', () => {
    const live = plan([group('111111', [member('Test Student', 11)]), group('222222', [member('Solo Student', 13)])]);
    const local = plan([group('111111', [member('Test Student', 11)]), group('222222', [member('Solo Student', 13, '50.00')])]);
    expect(planDifferences(live, local, ['111111'])).toEqual([]);
  });
});

test('reportGroups takes before from the live plan, after from the second preview, ok and the problem from the log', () => {
  const live = plan([group('111111', [member('Test Student', 11), member('Partner One', 12)])]);
  const after = plan([
    group('111111', [member('Test Student', 11, '85.00', { change: false }), member('Partner One', 12, '85.00', { change: false })], { status: 'unchanged' }),
  ]);
  const log: PublishLog = {
    planId: 'feedf00d',
    mode: 'grade',
    at: '2026-12-15T00:00:00.000Z',
    messages: [],
    groups: [
      {
        id: '111111',
        ok: false,
        students: [
          { name: 'Test Student', dept: CS, ok: true },
          { name: 'Partner One', dept: CS, ok: false, problem: 'Moodle does not have the PDF' },
        ],
      },
    ],
  };
  expect(reportGroups(live, log, after)).toEqual([
    {
      id: '111111',
      ok: false,
      students: [
        { name: 'Test Student', dept: CS, before: { grade: '', comments: '', feedbackFiles: [] }, after: { grade: '85.00', comments: '', feedbackFiles: [] }, ok: true },
        {
          name: 'Partner One',
          dept: CS,
          before: { grade: '', comments: '', feedbackFiles: [] },
          after: { grade: '85.00', comments: '', feedbackFiles: [] },
          ok: false,
          problem: 'Moodle does not have the PDF',
        },
      ],
    },
  ]);
});

test('loadDryRun refuses a malformed id', () => {
  expect(loadDryRun('ex1', '../x')).toBeUndefined();
});

test('mirrorEnv refuses a mirror URL that is not 127.0.0.1, and a missing mirror points to --rebuild', ({}, info) => {
  const file = info.outputPath('env');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, 'GRADER_MOODLE_URL=https://moodle.ruppin.ac.il\nMOODLE_USERNAME=teacher\nMOODLE_PASSWORD=x\n');
  expect(() => mirrorEnv(file)).toThrow(/not the local mirror/);
  fs.writeFileSync(file, 'GRADER_MOODLE_URL=http://127.0.0.1:8085\nMOODLE_USERNAME=teacher\nMOODLE_PASSWORD=x\n');
  expect(mirrorEnv(file)).toEqual({ url: 'http://127.0.0.1:8085', username: 'teacher', password: 'x' });
  expect(() => mirrorEnv(info.outputPath('missing'))).toThrow(/--rebuild/);
});
