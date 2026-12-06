import { expect, test } from '@playwright/test';
import ExcelJS from 'exceljs';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { gradeOf } from './grade';
import { ROOT } from './paths';
import { PROCEDURE_C } from './procedure-comments';
import type { StudentResult, Submission } from './types';

const SUBMISSIONS: Submission[] = [
  {
    id: 'A',
    source: 'A',
    members: [
      { participantId: 'A1', name: 'Dana Test', matched: true },
      { participantId: 'A2', name: 'Eli Test', matched: true },
    ],
  },
  { id: 'B', source: 'B', error: 'לא נמצא קובץ להגשה' },
  { id: 'C', source: 'C', notes: ['LATE'], members: [{ participantId: 'C1', name: 'Noa Test', matched: true }] },
  {
    id: 'D',
    source: 'D',
    notes: ['NO_SUCH_NOTE'],
    reviews: ['שם הקובץ אינו תקין'],
    members: [{ participantId: 'D1', name: 'Omer Test', matched: true }],
  },
];

/** Files of the repo's results/ex1 with their mtimes (empty when absent): the child run must leave it as it was. */
function repoResultsSnapshot(): string[] {
  const dir = path.join(ROOT, 'results', 'ex1');
  if (!fs.existsSync(dir)) return [];
  const out: string[] = [];
  const walk = (d: string) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const f = path.join(d, e.name);
      if (e.isDirectory()) walk(f);
      else out.push(`${f}:${fs.statSync(f).mtimeMs}`);
    }
  };
  walk(dir);
  return out.sort();
}

/** Runs the real grading pipeline (Playwright, the reporter) once as a child against a temp data root. */
function runGrading(): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'grader-runner-'));
  fs.mkdirSync(path.join(root, '.work', 'ex1'), { recursive: true });
  fs.writeFileSync(path.join(root, '.work', 'ex1', 'manifest.json'), JSON.stringify(SUBMISSIONS));
  const run = spawnSync('npx', ['playwright', 'test', '--project=ex1'], {
    cwd: ROOT,
    encoding: 'utf8',
    env: { ...process.env, GRADER_DATA_ROOT: root, GRADER_EXERCISE: 'ex1', GRADER_TEST_STUB_FLAG: 'NO_PK' },
  });
  // A deduction fails its test, so a non-zero exit is normal; what matters is that the reporter wrote the outputs.
  expect(run.stdout, run.stderr).toContain(`Grading ex1: ${SUBMISSIONS.length} submission(s)`);
  return root;
}

test.describe.configure({ mode: 'serial' });

let root: string;
let before: string[];
const resultsOf = () => JSON.parse(fs.readFileSync(path.join(root, 'results', 'ex1', 'results.json'), 'utf8')) as StudentResult[];
const resultOf = (id: string) => resultsOf().find((r) => r.id === id)!;

test.beforeAll(() => {
  before = repoResultsSnapshot();
  root = runGrading();
});

test('results.json has A with NO_PK and B ungraded', () => {
  const a = resultOf('A');
  const b = resultOf('B');
  expect(a.flags.map((f) => f.key)).toEqual(['NO_PK']);
  expect(a.graded).toBe(true);
  expect(a.students).toEqual(['A1', 'A2']);
  expect(b.graded).toBe(false);
  expect(b.review).toContain('לא נמצא קובץ להגשה');
});

test('grades.xlsx has one row per member, A1 and A2 both 98', async () => {
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.readFile(path.join(root, 'results', 'ex1', 'grades.xlsx'));
  const sheet = workbook.getWorksheet('ציוני מטלה 1')!;
  const rows = new Map<string, unknown>();
  for (let i = 3; i <= sheet.rowCount; i++) {
    const id = sheet.getRow(i).getCell(1).value;
    if (id !== null && id !== undefined) rows.set(String(id), sheet.getRow(i).getCell(2).value);
  }
  expect(rows.get('A1')).toBe(98);
  expect(rows.get('A2')).toBe(98);
  expect(sheet.getRow(3).getCell(5).value).toBe('A');
});

test('feedback/A.txt lists the member names', () => {
  const text = fs.readFileSync(path.join(root, 'results', 'ex1', 'feedback', 'A.txt'), 'utf8');
  expect(text).toContain('Dana Test, Eli Test');
});

test('a LATE note is a 0-point flag, a review reason and in the feedback', () => {
  const late = PROCEDURE_C.LATE;
  const c = resultOf('C');
  const flag = c.flags.find((f) => f.key === 'LATE')!;
  expect(flag.no).toBe(104);
  expect(flag.points).toBe(0);
  expect(c.review).toContain(late.text);
  expect(gradeOf(c)).toBe(gradeOf(resultOf('A')));
  expect(fs.readFileSync(path.join(root, 'results', 'ex1', 'feedback', 'C.txt'), 'utf8')).toContain(late.text);
});

test('an unknown note and free-text reviews become review reasons', () => {
  const d = resultOf('D');
  expect(d.graded).toBe(true);
  expect(d.review.some((r) => r.includes('NO_SUCH_NOTE'))).toBe(true);
  expect(d.review).toContain('שם הקובץ אינו תקין');
});

test('an error entry is not graded', () => {
  expect(resultOf('B').graded).toBe(false);
});

test('the child run left the repo results/ex1 unchanged', () => {
  expect(repoResultsSnapshot()).toEqual(before);
});
