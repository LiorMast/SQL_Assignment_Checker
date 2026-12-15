import { test, expect } from '@playwright/test';
import ExcelJS from 'exceljs';
import fs from 'node:fs';
import path from 'node:path';
import { C } from '../exercises/ex1/comments';
import { exercises } from '../exercises/registry';
import type { GradeEdits } from '../grader/apply-edits';
import type { SubmissionDetails } from './shared/submission';
import { PROCEDURE_C } from '../grader/procedure-comments';
import { DDL_RUN, ex1Results, makeDataRoot, reviewFor, SUB_ID } from './test-fixtures';
import { startTestServer, type TestServer } from './test-server';

// The exact Hebrew texts the grader sees (written out here, not imported, so a changed text fails the test).
const NO_IDS = 'לא נמצאו מזהי משתתפים להגשה – יש להשלים ידנית ב-grades.xlsx';
const MEMBERS_CHANGED = 'חברי הקבוצה שונו – יש להריץ בדיקה מחדש לעדכון הערות הנוהל';

/** The routes of the grades tab, against a real server on a temp data root. One server per file: the tests run in order. */
test.describe.configure({ mode: 'serial' });

let server: TestServer;
let root: string;
const work = (...p: string[]) => path.join(root, '.work', 'ex1', SUB_ID, ...p);
const editsFile = () => path.join(root, 'manual-submissions', 'ex1', 'grade-edits.json');
const readEdits = (): GradeEdits | undefined => (fs.existsSync(editsFile()) ? JSON.parse(fs.readFileSync(editsFile(), 'utf8')) : undefined);

const send = (method: string, route: string, body?: unknown) =>
  fetch(`${server.url}${route}`, { method, headers: { 'X-Grader': '1', 'Content-Type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
const getJson = async <T>(route: string) => (await (await fetch(`${server.url}${route}`)).json()) as T;

test.beforeAll(async () => {
  root = makeDataRoot(test.info().outputPath('data'));
  server = await startTestServer(root);
});
test.afterAll(async () => {
  await server?.stop();
});

test.describe('grades routes', () => {
  test('GET grades: the comments table, the automatic results and the edits', async () => {
    const res = await fetch(`${server.url}/api/exercises/ex1/grades`);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.base.meta).toMatchObject({ exercise: 'ex1', sheetName: exercises.ex1.sheetName });
    expect(body.base.comments.ERD_ISA.no).toBe(C.ERD_ISA.no);
    expect(body.base.results[0].suggestions.map((s: { no: number }) => s.no)).toEqual([C.ERD_MISSING_ENTITY.no, C.ERD_ISA.no]);
    expect(body.edits).toEqual({ version: 1 });
    expect(body.excel).toEqual({ open: false, changes: null });
    expect((await fetch(`${server.url}/api/exercises/ex9/grades`)).status).toBe(404);
  });

  test('PATCH edits saves a suggestion decision; a stale patch is refused with the server value; a bad edit is a 400', async () => {
    const accepted = { groups: { [SUB_ID]: { suggestions: { [C.ERD_ISA.no]: 'accepted' } } } };
    expect((await send('PATCH', '/api/exercises/ex1/edits', { patch: accepted, base: { groups: { [SUB_ID]: null } } })).status).toBe(200);
    expect(readEdits()).toEqual({ version: 1, ...accepted });
    expect((await getJson<{ edits: GradeEdits }>('/api/exercises/ex1/grades')).edits).toEqual(readEdits());

    // The patch was made against a state the file has left.
    const stale = await send('PATCH', '/api/exercises/ex1/edits', { patch: { groups: { [SUB_ID]: { adjust: -50 } } }, base: { groups: { [SUB_ID]: null } } });
    expect(stale.status).toBe(409);
    expect(await stale.json()).toEqual({ conflicts: { groups: { [SUB_ID]: accepted.groups[SUB_ID] } } });

    const invalid = await send('PATCH', '/api/exercises/ex1/edits', { patch: { groups: { [SUB_ID]: { suggestions: { [C.ERD_ISA.no]: 'maybe' } } } }, base: accepted });
    expect(invalid.status).toBe(400);
    expect((await send('PATCH', '/api/exercises/ex1/edits', { patch: 1 })).status).toBe(400);
    expect(readEdits()).toEqual({ version: 1, ...accepted });
    fs.rmSync(path.dirname(editsFile()), { recursive: true });
  });

  test('POST rebuild writes grades.xlsx, which is then downloadable with the accepted suggestion applied', async () => {
    expect((await fetch(`${server.url}/api/exercises/ex1/grades.xlsx`)).status).toBe(404);
    const edits = { groups: { [SUB_ID]: { suggestions: { [C.ERD_ISA.no]: 'accepted' } } } };
    await send('PATCH', '/api/exercises/ex1/edits', { patch: edits, base: { groups: { [SUB_ID]: null } } });
    const rebuilt = await send('POST', '/api/exercises/ex1/rebuild', {});
    expect(rebuilt.status).toBe(200);
    expect(await rebuilt.json()).toEqual({ failed: [] });

    const download = await fetch(`${server.url}/api/exercises/ex1/grades.xlsx`);
    expect(download.status).toBe(200);
    expect(download.headers.get('content-disposition')).toContain('grades.xlsx');
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load((await download.arrayBuffer()) as ArrayBuffer);
    const sheet = workbook.getWorksheet(exercises.ex1.sheetName)!;
    let numbers = '';
    for (let i = 3; i <= sheet.rowCount; i++) if (String(sheet.getRow(i).getCell(1).value ?? '') === SUB_ID) numbers = String(sheet.getRow(i).getCell(3).value);
    const nos = numbers.split(',').map(Number);
    expect(nos).toEqual([C.ERD_ISA.no, C.DDL_ERRORS.no].sort((a, b) => a - b));
  });

  test('a change made in Excel is reported and POST excel-import takes it into the edits', async () => {
    const file = path.join(root, 'results', 'ex1', 'grades.xlsx');
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.readFile(file);
    const sheet = workbook.getWorksheet(exercises.ex1.sheetName)!;
    for (let i = 3; i <= sheet.rowCount; i++) {
      const row = sheet.getRow(i);
      if (String(row.getCell(1).value ?? '') === SUB_ID) row.getCell(3).value = String(C.ERD_ISA.no); // DDL_ERRORS taken out
    }
    await workbook.xlsx.writeFile(file);

    const state = await getJson<{ excel: { open: boolean; changes: { groups: { name: string; removed: number[] }[] } } }>('/api/exercises/ex1/grades');
    expect(state.excel.changes.groups).toEqual([{ name: SUB_ID, removed: [C.DDL_ERRORS.no], added: [] }]);

    // Excel has the file open: nothing is written over it.
    fs.writeFileSync(path.join(root, 'results', 'ex1', '~$grades.xlsx'), '');
    const refused = await send('POST', '/api/exercises/ex1/excel-import', {});
    expect(refused.status).toBe(409);
    expect((await refused.json()).error).toContain('Excel');
    fs.rmSync(path.join(root, 'results', 'ex1', '~$grades.xlsx'));

    const imported = await send('POST', '/api/exercises/ex1/excel-import', {});
    expect(imported.status).toBe(200);
    expect(readEdits()?.groups?.[SUB_ID]?.flags).toEqual({ [C.DDL_ERRORS.no]: null });
    expect((await getJson<{ excel: { changes: unknown } }>('/api/exercises/ex1/grades')).excel.changes).toBeNull();
  });

  test('the routes that change things need the header', async () => {
    const res = await fetch(`${server.url}/api/exercises/ex1/rebuild`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    expect(res.status).toBe(403);
    expect((await send('POST', '/api/exercises/ex9/rebuild', {})).status).toBe(404);
  });
});

test.describe('submission details', () => {
  const details = (id = SUB_ID, ex = 'ex1') => fetch(`${server.url}/api/exercises/${ex}/submissions/${id}`);

  test('members, notes, files, images, pages and how the SQL ran', async () => {
    const res = await details();
    expect(res.status).toBe(200);
    const body = (await res.json()) as SubmissionDetails;
    expect(body.members).toEqual([
      { participantId: '654321', name: 'Test Student', matched: true },
      { name: 'Unlisted Partner', matched: false },
    ]);
    expect(body.notes).toEqual(['הוגש באיחור']);
    expect(body.files).toEqual(['files/solution.pdf']);
    expect(body.pdf).toBe(true);
    expect(body.images).toEqual(['erd.png']);
    expect(body.pages).toEqual([{ page: 1, source: 'text' }, { page: 2, source: 'ocr' }]);
    expect(JSON.stringify(body)).not.toContain('secret page text');

    expect(body.sql!.source).toBe('הועתק מהמסמך על ידי AI');
    expect(body.sql!.removed).toEqual(['USE trips']);
    const [ok, dialect, failedDialect, insert, slow] = body.sql!.statements;
    expect(ok).toEqual({ index: 0, sql: DDL_RUN.statements[0].sql, ok: true });
    expect(dialect).toMatchObject({ ok: true, dialect: 'MySQL', transpiled: expect.stringContaining('IDENTITY') });
    // A failed run's dialect is information only; the AI's cause comes from a review of this very run.
    expect(failedDialect).toMatchObject({ ok: false, error: '102: Incorrect syntax near the end', dialect: 'Oracle', cause: 'שגיאת הסטודנט: חסר סוגר' });
    expect(failedDialect.unverified).toBeUndefined();
    expect(insert).toMatchObject({ ok: false, unverified: true, uncounted: true });
    expect(insert.cause).toBeUndefined();
    expect(slow).toMatchObject({ ok: false, timedOut: true });
    expect(slow.uncounted).toBeUndefined();
  });

  test('a review of another run gives no cause, and no ddl-run.json gives no sql part', async () => {
    const ddlRun = fs.readFileSync(work('ddl-run.json'), 'utf8');
    const review = work('review.json');
    const good = fs.readFileSync(review);
    try {
      fs.writeFileSync(review, JSON.stringify(reviewFor(ddlRun, false)));
      const stale = (await (await details()).json()) as SubmissionDetails;
      expect(stale.sql!.statements.map((s) => s.cause)).toEqual([undefined, undefined, undefined, undefined, undefined]);
      fs.writeFileSync(review, JSON.stringify({ ai: false }));
      expect(((await (await details()).json()) as SubmissionDetails).sql!.statements[2].cause).toBeUndefined();
      fs.rmSync(work('ddl-run.json'));
      const none = (await (await details()).json()) as SubmissionDetails;
      expect(none.sql).toBeUndefined();
      expect(none.members).toHaveLength(2);
    } finally {
      fs.writeFileSync(work('ddl-run.json'), ddlRun);
      fs.writeFileSync(review, good);
    }
  });

  test('a damaged pages.json or a missing images folder is no data, not an error', async () => {
    const pages = fs.readFileSync(work('pages.json'));
    fs.writeFileSync(work('pages.json'), '{ not json');
    fs.renameSync(work('images'), work('images-away'));
    try {
      const body = (await (await details()).json()) as SubmissionDetails;
      expect(body.pages).toEqual([]);
      expect(body.images).toEqual([]);
    } finally {
      fs.writeFileSync(work('pages.json'), pages);
      fs.renameSync(work('images-away'), work('images'));
    }
  });

  test('an unknown exercise, a bad id and a folder that is not a submission are 404', async () => {
    expect((await details(SUB_ID, 'ex9')).status).toBe(404);
    expect((await details('999999')).status).toBe(404);
    for (const id of ['..', 'secret.txt', '12', '%2e%2e', 'x123456']) expect((await details(id)).status, id).toBe(404);
  });
});


test.describe('members route', () => {
  const put = (ids: unknown, id = SUB_ID) => send('PUT', `/api/exercises/ex1/submissions/${id}/members`, { participantIds: ids });
  const pairs = () => path.join(root, 'manual-submissions', 'ex1', 'pairs.json');
  const readJson = (...p: string[]) => JSON.parse(fs.readFileSync(path.join(root, ...p), 'utf8'));
  const lock = path.join('results', 'ex1', '.lock');

  test.beforeAll(() => {
    fs.writeFileSync(path.join(root, 'exercises/ex1/moodle/A.csv'), 'Identifier,Full name\n654321,Test Student\n777001,Partner One\n777002,Partner Two\n');
  });

  test('refuses unknown participants, an empty list and a bad body, and writes nothing', async () => {
    const unknown = await put(['654321', '999999']);
    expect(unknown.status).toBe(400);
    expect(((await unknown.json()) as { error: string }).error).toContain('999999');
    expect((await put([])).status).toBe(400);
    expect((await put('654321')).status).toBe(400);
    expect((await put([1])).status).toBe(400);
    expect((await put(['654321'], '999999')).status).toBe(404);
    expect(fs.existsSync(pairs())).toBe(false);
  });

  test('is refused while a job holds the exercise lock', async () => {
    fs.writeFileSync(path.join(root, lock), JSON.stringify({ pid: process.pid, kind: 'grade', at: new Date().toISOString() }));
    try {
      const res = await put(['654321', '777001']);
      expect(res.status).toBe(409);
      expect(((await res.json()) as { error: string }).error).toContain('בטיפול');
      expect(fs.existsSync(pairs())).toBe(false);
    } finally {
      fs.rmSync(path.join(root, lock), { force: true });
    }
  });

  test('saves pairs.json, the manifest and results.json together, deduplicated, without re-grading', async () => {
    const flagsBefore = readJson('results/ex1/results.json')[0].flags;
    const res = await put(['654321', '777001', '777001']);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ stale: [] });
    expect(readJson('manual-submissions/ex1/pairs.json')).toEqual({ [SUB_ID]: ['654321', '777001'] });
    const manifest = readJson('.work/ex1/manifest.json');
    expect(manifest[0].members.map((m: { participantId: string }) => m.participantId)).toEqual(['654321', '777001']);
    const [result] = readJson('results/ex1/results.json');
    expect(result).toMatchObject({ group: SUB_ID, students: ['654321', '777001'], memberNames: ['Test Student', 'Partner One'] });
    expect(result.flags).toEqual(flagsBefore);
    const sheet = new ExcelJS.Workbook();
    await sheet.xlsx.readFile(path.join(root, 'results/ex1/grades.xlsx'));
    const ids = new Set<string>();
    sheet.worksheets[0].eachRow((row) => ids.add(String(row.getCell(1).value)));
    expect(ids.has('777001')).toBe(true);
    const moodle = await getJson<{ courses: { rows: { participantId: string }[] }[] }>('/api/exercises/ex1/moodle');
    expect(moodle.courses.flatMap((c) => c.rows.map((r) => r.participantId)).sort()).toEqual(['654321', '777001']);
  });

  test('fixing the members of a group that had no IDs removes the NO_IDS reason', async () => {
    const manifestFile = path.join(root, '.work/ex1/manifest.json');
    const subs = readJson('.work/ex1/manifest.json');
    subs[0].members = [{ name: 'Unlisted Partner', matched: false }];
    fs.writeFileSync(manifestFile, JSON.stringify(subs));
    const [graded] = ex1Results();
    fs.writeFileSync(path.join(root, 'results/ex1/results.json'), JSON.stringify([{ ...graded, group: SUB_ID, students: [], memberNames: ['Unlisted Partner'], review: [...graded.review, NO_IDS] }]));
    expect((await put(['654321'])).status).toBe(200);
    const [result] = readJson('results/ex1/results.json');
    expect(result.students).toEqual(['654321']);
    expect(result.review).toEqual(graded.review);
  });

  test('a group whose members changed stays marked for a re-grade, across reloads and saves, until the next grade run', async () => {
    // The PDF lists two people and no approval of another group size.
    fs.writeFileSync(path.join(root, '.work/ex1', SUB_ID, 'extract.json'), JSON.stringify({ ai: true, submitters: [{ name: 'Test Student' }, { name: 'Partner One' }], approval: { found: false } }));
    const results = path.join(root, 'results/ex1/results.json');
    fs.writeFileSync(results, JSON.stringify(ex1Results()));
    expect(await (await put(['654321', '777001'])).json()).toEqual({ stale: [] });

    // A partner removed: a group of one gets the GROUP_SIZE note (102), which the graded result does not have.
    expect(await (await put(['654321'])).json()).toEqual({ stale: [SUB_ID] });
    const marked = async (yes: boolean) => {
      const moodle = await getJson<{ courses: { rows: { participantId: string; status: string; reason?: string }[] }[] }>('/api/exercises/ex1/moodle');
      const row = moodle.courses.flatMap((c) => c.rows).find((r) => r.participantId === '654321')!;
      if (yes) expect(row).toMatchObject({ status: 'review', reason: MEMBERS_CHANGED });
      else expect(row.reason).toBeUndefined();
      expect((await getJson<{ base: { stale: string[] } }>('/api/exercises/ex1/grades')).base.stale).toEqual(yes ? [SUB_ID] : []);
    };
    await marked(true);
    // Nothing stored that a reload or the next save could lose.
    expect((await send('POST', '/api/exercises/ex1/rebuild', {})).status).toBe(200);
    await marked(true);

    // The next grade run gives the result the note: the two agree.
    const regraded = readJson('results/ex1/results.json');
    regraded[0].flags.push({ key: 'GROUP_SIZE', no: PROCEDURE_C.GROUP_SIZE.no, text: PROCEDURE_C.GROUP_SIZE.text, points: 0 });
    regraded[0].review.push(PROCEDURE_C.GROUP_SIZE.text);
    fs.writeFileSync(results, JSON.stringify(regraded));
    await marked(false);

    // A partner added back: the result still has note 102, which the pair no longer gets.
    expect(await (await put(['654321', '777001'])).json()).toEqual({ stale: [SUB_ID] });
    await marked(true);
  });
});
