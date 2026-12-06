import { expect, test } from '@playwright/test';
import ExcelJS from 'exceljs';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ROOT } from './paths';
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
];

/** Runs the real grading pipeline (Playwright, the reporter) as a child against a temp data root. */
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
  expect(run.stdout, run.stderr).toContain('Grading ex1: 2 submission(s)');
  return root;
}

test('results.json has A with NO_PK and B ungraded', () => {
  const root = runGrading();
  const results = JSON.parse(fs.readFileSync(path.join(root, 'results', 'ex1', 'results.json'), 'utf8')) as StudentResult[];
  const a = results.find((r) => r.id === 'A')!;
  const b = results.find((r) => r.id === 'B')!;
  expect(a.flags.map((f) => f.key)).toEqual(['NO_PK']);
  expect(a.graded).toBe(true);
  expect(a.students).toEqual(['A1', 'A2']);
  expect(b.graded).toBe(false);
  expect(b.review).toContain('לא נמצא קובץ להגשה');
});

test('grades.xlsx has one row per member, A1 and A2 both 98', async () => {
  const root = runGrading();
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
  const root = runGrading();
  const text = fs.readFileSync(path.join(root, 'results', 'ex1', 'feedback', 'A.txt'), 'utf8');
  expect(text).toContain('Dana Test, Eli Test');
  expect(fs.existsSync(path.join(ROOT, 'results', 'ex1'))).toBe(false);
});
