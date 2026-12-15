import { execFileSync } from 'node:child_process';
import type { Page } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { C } from '../exercises/ex1/comments';
import type { Comment } from '../grader/comments';
import { sha256 } from '../grader/files';
import { ROOT } from '../grader/paths';
import { PROCEDURE_C } from '../grader/procedure-comments';
import type { StudentResult, Submission } from '../grader/types';

/** The synthetic submission every GUI test uses. */
export const SUB_ID = '123456';

/** A flag of the comment `key`, with its section and the section's cap as the grader writes them. */
export const flag = (key: keyof typeof C, points?: number, detail?: string) => {
  const c: Comment = C[key];
  return {
    key,
    no: c.no,
    text: c.text,
    points: points ?? c.points,
    ...(detail ? { detail } : {}),
    ...(c.section ? { section: c.section } : {}),
    ...(c.sectionPoints !== undefined ? { sectionPoints: c.sectionPoints } : {}),
  } as StudentResult['flags'][number];
};

/** One graded ex1 result with a deduction and two pending AI suggestions (each costs its comment's points). A fresh copy on each call. */
export function ex1Results(): StudentResult[] {
  return [
    {
      id: SUB_ID,
      graded: true,
      flags: [flag('DDL_ERRORS', undefined, 'CREATE TABLE Trip')],
      suggestions: [
        { ...flag('ERD_MISSING_ENTITY'), evidence: 'no Truck box', reason: 'Truck is missing', page: 1 },
        { ...flag('ERD_ISA'), evidence: 'ISA arrow missing', reason: 'the ISA is not drawn', page: 1 },
      ],
      review: ['נראה כמו פתרון של השנה שעברה'],
    },
  ];
}

/** A one-page PDF, written by hand (a header, one page object, an xref and a trailer). */
export function tinyPdf(): Uint8Array {
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] >>',
  ];
  let body = '%PDF-1.4\n';
  const offsets = objects.map((o, i) => {
    const at = body.length;
    body += `${i + 1} 0 obj\n${o}\nendobj\n`;
    return at;
  });
  const xref = body.length;
  body += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`;
  body += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(body, 'latin1');
}

/** A 1x1 PNG. */
export const TINY_PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');

/** The statements the fixture's ddl-run.json holds: ok, ok after a dialect change, failed in a dialect, failed INSERT, failed CREATE, timed out. */
export const DDL_RUN = {
  sqlSource: 'ai',
  removed: ['USE trips'],
  unverified: [3],
  catalog: { tables: [] },
  statements: [
    { index: 0, sql: 'CREATE TABLE Truck (id INT PRIMARY KEY)', ok: true },
    { index: 1, sql: 'CREATE TABLE Driver (id INT AUTO_INCREMENT PRIMARY KEY)', ok: true, dialect: 'mysql', transpiled: 'CREATE TABLE Driver (id INT IDENTITY PRIMARY KEY)' },
    { index: 2, sql: 'CREATE TABLE Trip (id INT PRIMARY KEY\n  , truck INT', ok: false, error: { number: 102, message: 'Incorrect syntax near the end' }, dialect: 'oracle', transpiled: 'CREATE TABLE Trip (id INT' },
    { index: 3, sql: "INSERT INTO Truck VALUES (1, '<b>x</b>')", ok: false, error: { number: 213, message: 'Column name or number of supplied values does not match' } },
    { index: 4, sql: 'CREATE TABLE Slow (id INT)', ok: false, timedOut: true },
  ],
};

/** Writes the AI review of the fixture's ddl-run.json (the hash of the file it read), or one that read another run. */
export function reviewFor(ddlRunJson: string, same = true) {
  return {
    ai: true,
    inputs: { 'ddl-run.json': same ? sha256(ddlRunJson) : sha256('another run') },
    suggestions: [],
    tableMap: {},
    failedStatements: [{ index: 2, cause: 'student-error', note: 'חסר סוגר' }],
    reviewNotes: '',
  };
}

/**
 * Writes a small data root for the GUI tests (pass it as GRADER_DATA_ROOT): ex1's manifest with one
 * submission (two members, one unmatched; a LATE note), its work folder (`main.pdf`, a student file under `files/`, pages.json,
 * an ERD image, ddl-run.json with a statement of every kind and a review.json that read it), results.json (`ex1Results()`),
 * a worksheet, and a secret file above the work folder that no route may serve.
 */
export function makeDataRoot(dir: string): string {
  const root = path.resolve(dir);
  if (root === ROOT) throw new Error('makeDataRoot: refusing to write into the project root');
  const write = (rel: string, data: string | Uint8Array) => {
    const file = path.join(root, rel);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, data);
  };
  const submission: Submission = {
    id: SUB_ID,
    source: 'Test Student_654321_assignsubmission_file',
    dept: 'A',
    mainPdf: 'files/solution.pdf',
    files: ['files/solution.pdf'],
    notes: ['LATE'],
    members: [
      { participantId: '654321', name: 'Test Student', matched: true },
      { name: 'Unlisted Partner', matched: false },
    ],
  };
  write('.work/ex1/manifest.json', JSON.stringify([submission], null, 2));
  write(`.work/ex1/${SUB_ID}/main.pdf`, tinyPdf());
  write(`.work/ex1/${SUB_ID}/pages.json`, JSON.stringify([{ page: 1, text: 'secret page text', source: 'text' }, { page: 2, text: '', source: 'ocr' }]));
  write(`.work/ex1/${SUB_ID}/images/erd.png`, TINY_PNG);
  const ddlRun = JSON.stringify(DDL_RUN, null, 2);
  write(`.work/ex1/${SUB_ID}/ddl-run.json`, ddlRun);
  write(`.work/ex1/${SUB_ID}/review.json`, JSON.stringify(reviewFor(ddlRun), null, 2));
  write(`.work/ex1/${SUB_ID}/files/solution.pdf`, tinyPdf());
  write(`.work/ex1/${SUB_ID}/files/page.html`, '<script>fetch("/api/overview")</script>');
  write('.work/ex1/secret.txt', 'not for the browser');
  write('results/ex1/results.json', JSON.stringify(ex1Results(), null, 2));
  write('exercises/ex1/moodle/A.csv', 'id,name\n');
  return root;
}

/** Adds a second submission to a `makeDataRoot` root: a manifest entry, its `main.pdf`, and a graded result in `group`. */
export function addSubmission(root: string, id: string, group: string): void {
  const manifestFile = path.join(root, '.work/ex1/manifest.json');
  const manifest = JSON.parse(fs.readFileSync(manifestFile, 'utf8')) as Submission[];
  manifest.push({ id, source: `Other Student_${id}_assignsubmission_file`, dept: 'A', mainPdf: 'main.pdf', files: [], notes: [], members: [] });
  fs.writeFileSync(manifestFile, JSON.stringify(manifest, null, 2));
  fs.mkdirSync(path.join(root, '.work/ex1', id), { recursive: true });
  fs.writeFileSync(path.join(root, '.work/ex1', id, 'main.pdf'), tinyPdf());
  const resultsFile = path.join(root, 'results/ex1/results.json');
  const results = JSON.parse(fs.readFileSync(resultsFile, 'utf8')) as StudentResult[];
  results.push({ id, group, graded: true, flags: [], review: [] });
  fs.writeFileSync(resultsFile, JSON.stringify(results, null, 2));
}

/**
 * Runs `code` in a child Node process whose data root is `root` (DATA_ROOT is fixed when grader/paths.ts is first
 * imported, so code under test that reads data folders can't run in the test's own process). `code` is the body of an
 * async function; what it returns is sent back as JSON. `modules` maps names to project-relative modules, required as those names.
 */
export function runInDataRoot<T>(root: string, modules: Record<string, string>, code: string): T {
  const requires = Object.entries(modules).map(([name, rel]) => `const ${name} = require(${JSON.stringify(path.join(ROOT, rel))});`).join('\n');
  const script = `${requires}\n(async () => { ${code} })().then((v) => console.log('@@' + JSON.stringify(v ?? null)), (e) => { console.error(e); process.exit(1); });`;
  const out = execFileSync(process.execPath, ['--import', 'tsx', '-e', script], { cwd: ROOT, env: { ...process.env, GRADER_DATA_ROOT: root }, encoding: 'utf8' });
  return JSON.parse(out.slice(out.lastIndexOf('@@') + 2)) as T;
}

/** A PDF printed by Chromium from `html` (A4; a `break-after: page` element starts a new page), for tests that need real text. */
export async function textPdf(page: Page, html: string): Promise<Buffer> {
  await page.setContent(`<!doctype html><meta charset="utf-8"><body style="font: 24px sans-serif">${html}</body>`);
  return page.pdf({ format: 'A4' });
}

/** The ex2 (query exercise) groups `addQueryExercise` writes: one student without the staff's approval (GROUP_SIZE),
 *  one student with it, and a pair. */
export const EX2_SOLO = '300001';
export const EX2_APPROVED = '300002';
export const EX2_PAIR = '300003';

/**
 * Adds ex2 to a `makeDataRoot` root: a manifest, results.json with the three groups above, and for EX2_SOLO an
 * extract.json and a query-run.json with an answer of each kind (matched, differs with sample rows, failed, renamed).
 */
export function addQueryExercise(root: string): void {
  const write = (rel: string, data: unknown) => {
    const file = path.join(root, rel);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, typeof data === 'string' || data instanceof Uint8Array ? data : JSON.stringify(data, null, 2));
  };
  const ids = [EX2_SOLO, EX2_APPROVED, EX2_PAIR];
  write('.work/ex2/manifest.json', ids.map((id): Submission => ({ id, source: `Student ${id}_${id}_assignsubmission_file`, dept: 'A', mainPdf: 'main.pdf', files: [] })));
  for (const id of ids) write(`.work/ex2/${id}/main.pdf`, tinyPdf());
  const groupSize = PROCEDURE_C.GROUP_SIZE;
  write('results/ex2/results.json', [
    { id: EX2_SOLO, graded: true, flags: [{ key: groupSize.key, no: groupSize.no, text: groupSize.text, points: 0 }], review: [], memberNames: ['Solo Student'] },
    { id: EX2_APPROVED, graded: true, flags: [], review: [], memberNames: ['Approved Student'] },
    { id: EX2_PAIR, graded: true, flags: [], review: [], memberNames: ['First Student', 'Second Student'] },
  ] satisfies StudentResult[]);
  const answer = (key: string, sql: string, over: object = {}) => ({ key, sql, ran: sql, renames: [], unresolved: [], removed: [], ok: true, match: true, ...over });
  write(`.work/ex2/${EX2_SOLO}/extract.json`, { submitters: [], approval: { found: false }, sections: [], answers: [], ai: true, verified: {}, sqlSource: { q1a: 'ai', q2: 'ai', q3: 'ai', q5: 'ai' } });
  write(`.work/ex2/${EX2_SOLO}/query-run.json`, {
    missing: ['q1b', 'q1c', 'q4'],
    reviews: [],
    answers: [
      answer('q1a', 'select eventNo from tblEvent'),
      answer('q2', 'select plate, district\nfrom tblVehicle', {
        match: false,
        diff: { columnMap: [0, 1], missingColumns: [], extraColumns: [], columns: ['licensePlate', 'district'], missingCount: 1, extraCount: 0, duplicates: 0, missingRows: [['10000005', 'N']], extraRows: [], expectedRows: 2, actualRows: 1 },
      }),
      answer('q3', 'selct 1', { ok: false, match: false, error: { number: 102, message: "Incorrect syntax near '1'." } }),
      answer('q5', 'select V.fleetNo from tblVehicle V', { ran: 'select V.fleeNo from tblVehicle V', renames: [{ from: 'fleetNo', to: 'fleeNo', table: 'tblVehicle', by: 'match' }] }),
    ],
  });
}
