import { test, expect, type Locator, type Page } from '@playwright/test';
import ExcelJS from 'exceljs';
import fs from 'node:fs';
import path from 'node:path';
import { C } from '../exercises/ex1/comments';
import { exercises } from '../exercises/registry';
import { applyEdits, type GradeEdits } from '../grader/apply-edits';
import { gradeOf } from '../grader/grade';
import { writeWorkbook } from '../grader/output';
import { PROCEDURE_C } from '../grader/procedure-comments';
import { STUDENT_ISSUES } from '../grader/students';
import type { StudentResult } from '../grader/types';
import { addQueryExercise, EX2_APPROVED, EX2_PAIR, EX2_SOLO, ex1Results, flag, makeDataRoot, SUB_ID } from './test-fixtures';
import { startTestServer, type TestServer } from './test-server';
import { FAKE_PASSWORD, FAKE_USER, startFakeMoodle, student, type FakeMoodle } from '../grader/moodle/fake-moodle';

const ex = exercises.ex1;
/** Written out, not imported: a changed text fails the test. */
const MEMBERS_CHANGED = 'חברי הקבוצה שונו – יש להריץ בדיקה מחדש לעדכון הערות הנוהל';
const no = (key: keyof typeof C) => C[key].no;
const fmt = (n: number | undefined) => (n === undefined ? '–' : String(Math.round(n * 100) / 100));
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
/** The fixture's group (it has the suggestions and the SQL run) and a plain second one. */
const OTHER = '234561';
const twoResults = (): StudentResult[] => [...ex1Results(), { id: OTHER, graded: true, flags: [], review: [] }];

/** A group's row and a field in it, by data-k: the selectors of the standalone viewer's test, which this replaces. */
function gradesTab(page: Page) {
  const item = (name: string) => page.locator('.item').filter({ has: page.locator('.name', { hasText: name }) });
  const field = (name: string, k: string) => item(name).locator(`[data-k="${k}"]`);
  // The page redraws a tick after a change (scheduleRender). A person never types within that tick; the test
  // waits for it, so a redraw never lands between filling a field and leaving it.
  const settle = () => page.evaluate(() => new Promise<void>((resolve) => setTimeout(resolve)));
  const fill = async (locator: Locator, value: string) => {
    await settle();
    await locator.fill(value);
  };
  const change = async (name: string, k: string, value: string) => {
    await fill(field(name, k), value);
    await field(name, k).press('Tab');
  };
  return { item, field, change, fill };
}

/** The grades tab opens in the document view: switches it to the list. */
async function toList(page: Page): Promise<void> {
  await expect(page.locator('.doc-view')).toBeVisible();
  await page.locator('#view-toggle').click();
  await expect(page.locator('#list')).toBeVisible();
}

const editsFile = (root: string) => path.join(root, 'manual-submissions', 'ex1', 'grade-edits.json');
function readEdits(root: string): GradeEdits | undefined {
  try {
    return JSON.parse(fs.readFileSync(editsFile(root), 'utf8')) as GradeEdits;
  } catch {
    return undefined;
  }
}
const writeResults = (root: string, results: StudentResult[]) => fs.writeFileSync(path.join(root, 'results', 'ex1', 'results.json'), JSON.stringify(results, null, 2));

/** Another device's save: grade-edits.json written whole (temp file, then rename, as the server does). */
function writeEdits(root: string, edits: GradeEdits): void {
  const file = editsFile(root);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(`${file}.tmp`, JSON.stringify(edits, null, 2));
  fs.renameSync(`${file}.tmp`, file);
}

/** Records every toast the page shows (each disappears after 2.6 s); call before page.goto. */
async function recordToasts(page: Page): Promise<() => Promise<string[]>> {
  await page.addInitScript(() => {
    const seen: string[] = ((window as unknown as { toasts: string[] }).toasts = []);
    new MutationObserver((records) => {
      for (const r of records) {
        if ((r.target as Element).id === 'toast' && r.addedNodes.length) seen.push(r.addedNodes[0].textContent ?? '');
      }
    }).observe(document, { subtree: true, childList: true });
  });
  return () => page.evaluate(() => (window as unknown as { toasts: string[] }).toasts);
}
const fromAnotherDevice = (toasts: string[]) => toasts.filter((t) => t.includes('במכשיר אחר'));

test.describe('grades tab', () => {
  // A test that times out never reaches its own `finally`: the servers it started are stopped here too.
  const servers: TestServer[] = [];
  const startServer = async (root: string) => {
    const server = await startTestServer(root);
    servers.push(server);
    return server;
  };
  test.afterEach(async () => {
    await Promise.all(servers.splice(0).map((s) => s.stop()));
  });

  /** A data root with two groups, a page on the fixture's group (opened by its deep link) and the errors the page raises. */
  async function open(page: Page, info: { outputPath(name: string): string }, group: string | undefined = SUB_ID) {
    const root = makeDataRoot(info.outputPath('data'));
    writeResults(root, twoResults());
    const server = await startServer(root);
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(String(e)));
    await page.goto(`${server.url}/#/ex/ex1/grades${group ? `/${group}` : ''}`);
    if (group) await expect(gradesTab(page).item(group)).toHaveClass(/open/);
    else await toList(page);
    return { root, server, errors, ...gradesTab(page) };
  }
  const gradeOfGroup = (item: Locator) => item.locator('.grade');
  const base = 100 - C.DDL_ERRORS.points;

  test('edits made in the page are saved and applied', async ({ page }, info) => {
    const { root, errors, item, field, change, fill } = await open(page, info, OTHER);
    page.on('dialog', (d) => void d.accept());
    await expect(page.locator('#download')).toHaveAttribute('href', '/api/exercises/ex1/grades.xlsx');
    // Nothing of the old online publishing is left on the page.
    await expect(page.locator('#download-publish, #publish-online, #sync-online, #online')).toHaveCount(0);

    await item(SUB_ID).locator('.head').click();
    await expect(page).toHaveURL(new RegExp(`#/ex/ex1/grades/${SUB_ID}$`));
    await expect(page.locator('.item.open')).toHaveCount(1);
    await change(SUB_ID, `pts-${no('DDL_ERRORS')}`, '1');
    await change(SUB_ID, `detail-${no('DDL_ERRORS')}`, 'טבלת Trip');
    await fill(field(SUB_ID, 'add'), String(no('DDL_TABLE_ORDER')));
    await field(SUB_ID, 'add').press('Enter');
    await expect(field(SUB_ID, `pts-${no('DDL_TABLE_ORDER')}`)).toBeVisible();
    // Clicking a comment's text in a group opens the comments table on that comment alone: the edit applies to everyone.
    await field(SUB_ID, `ce-${no('DDL_TABLE_ORDER')}`).click();
    await expect(page.locator('#pool-rows tr')).toHaveCount(1);
    await expect(page.locator(`#pool [data-k="ct-${no('DDL_TABLE_ORDER')}"]`)).toBeFocused();
    await fill(page.locator(`#pool [data-k="ct-${no('DDL_TABLE_ORDER')}"]`), 'נוסח חדש');
    await page.locator(`#pool [data-k="ct-${no('DDL_TABLE_ORDER')}"]`).press('Tab');
    await page.click('#pool-close');
    await expect(item(SUB_ID).getByText('נוסח חדש')).toBeVisible();

    // Only one row is open at a time; "checked and next" opens the next unchecked group.
    await field(SUB_ID, 'check-next').click();
    await expect(item(SUB_ID)).not.toHaveClass(/open/);
    await expect(item(OTHER)).toHaveClass(/open/);
    await expect(field(SUB_ID, 'check')).toHaveAttribute('aria-pressed', 'true');
    await change(OTHER, 'grade', '95');

    await page.click('#open-pool');
    await fill(page.locator('#pool-new-text'), 'הערה ידנית');
    await fill(page.locator('#pool-new-points'), '3');
    await page.click('#pool-add button[type=submit]');
    await fill(page.locator(`#pool [data-k="cp-${no('DDL_TABLE_ORDER')}"]`), '6');
    await page.locator(`#pool [data-k="cp-${no('DDL_TABLE_ORDER')}"]`).press('Tab');
    // Sorting the comments table: by number descending puts the new comment (201) first.
    await page.click('#pool th[data-sort=no] button');
    await expect(page.locator('#pool-rows .c-no').first()).toHaveText('201');
    // Several numbers, separated by commas: exactly those comments.
    await fill(page.locator('#pool-search'), `${no('DDL_TABLE_ORDER')}, #201,`);
    await expect(page.locator('#pool-rows tr')).toHaveCount(2);
    await fill(page.locator('#pool-search'), '');
    await page.click('#pool-close');
    await fill(field(OTHER, 'add'), '201');
    await field(OTHER, 'add').press('Enter');
    await expect(field(OTHER, 'pts-201')).toBeVisible();

    // Undo and redo the last step.
    await page.click('#undo');
    await expect(field(OTHER, 'pts-201')).toHaveCount(0);
    await page.click('#redo');
    await expect(field(OTHER, 'pts-201')).toBeVisible();

    // Every change is saved by itself: the file ends up with all of them.
    const expected: GradeEdits = {
      version: 1,
      groups: {
        [SUB_ID]: { flags: { [no('DDL_ERRORS')]: { points: 1, detail: 'טבלת Trip' }, [no('DDL_TABLE_ORDER')]: {} }, checked: true },
        [OTHER]: { adjust: -5, flags: { 201: {} } },
      },
      comments: { [no('DDL_TABLE_ORDER')]: { text: 'נוסח חדש', points: 6 }, 201: { text: 'הערה ידנית', points: 3 } },
    };
    await expect.poll(() => readEdits(root), { timeout: 15_000 }).toEqual(expected);
    await expect(page.locator('#status')).toContainText('נשמר');

    // The page shows what the pipeline computes from the saved file.
    const applied = applyEdits(twoResults(), ex.comments, readEdits(root)!);
    expect(applied.results.map((r) => fmt(gradeOf(r)))).toEqual([100 - 1 - 6, 100 - 3 - 5].map(fmt)); // 95 typed, then a 3-point comment: the adjustment stays
    const grades = Object.fromEntries(applied.results.map((r) => [r.group ?? r.id, fmt(gradeOf(r))]));
    const shown = await page.locator('.item').evaluateAll((items) =>
      Object.fromEntries(items.map((i) => [i.querySelector('.name > span')!.textContent, i.querySelector('.grade')!.textContent])),
    );
    expect(shown).toEqual(grades);
    // The reports are rebuilt from the saved edits.
    await expect(page.locator('#status')).toContainText('הדוחות עודכנו', { timeout: 15_000 });
    expect(errors).toEqual([]);
  });

  test("a per-unit comment's points per item and cap are changed in the comments table, for every group", async ({ page }, info) => {
    const { root, errors, item, field, fill } = await open(page, info);
    const ddl = no('DDL_ERRORS');
    const entity = no('ERD_MISSING_ENTITY');
    const set = async (k: string, value: string) => {
      await fill(page.locator(`#pool [data-k="${k}"]`), value);
      await page.locator(`#pool [data-k="${k}"]`).press('Tab');
    };
    // The group's comment opens the table on it: a field for the points per item, and one for the cap.
    await field(SUB_ID, `ce-${ddl}`).click();
    await expect(page.locator(`#pool [data-k="cp-${ddl}"]`)).toHaveValue(String(C.DDL_ERRORS.points));
    await expect(page.locator(`#pool [data-k="cm-${ddl}"]`)).toHaveValue(String(C.DDL_ERRORS.max));
    await set(`cp-${ddl}`, '3');
    await set(`cm-${ddl}`, '6');
    await expect(page.locator('#pool-rows tr.changed .orig')).toContainText(`הורדה במקור: ${C.DDL_ERRORS.points} לכל פריט (עד ${C.DDL_ERRORS.max})`);
    // An AI comment counted per item: its pending suggestion shows what accepting it now gives.
    await fill(page.locator('#pool-search'), String(entity));
    await set(`cp-${entity}`, '3');
    await page.click('#pool-close');

    // The group's one error now costs 3, and the suggestion of one missing entity 3.
    await expect(field(SUB_ID, `pts-${ddl}`)).toHaveValue('3');
    await expect(gradeOfGroup(item(SUB_ID))).toHaveText(fmt(100 - 3));
    await expect(field(SUB_ID, `sug-${entity}`)).toContainText('−3');
    await expect.poll(() => readEdits(root)?.comments, { timeout: 15_000 }).toEqual({ [ddl]: { points: 3, max: 6 }, [entity]: { points: 3 } });
    expect(errors).toEqual([]);
  });

  test("the comments table counts a comment's groups per course when there are several courses", async ({ page }, info) => {
    const root = makeDataRoot(info.outputPath('data'));
    const manifest = path.join(root, '.work/ex1/manifest.json');
    const subs = JSON.parse(fs.readFileSync(manifest, 'utf8')) as { id: string }[];
    fs.writeFileSync(manifest, JSON.stringify([...subs, { id: OTHER, source: 'Other_234561_assignsubmission_file', dept: 'B' }]));
    writeResults(root, [...ex1Results(), { id: OTHER, graded: true, flags: [flag('DDL_ERRORS'), flag('MISSING_FK')], review: [] }]);
    const server = await startServer(root);
    await page.goto(`${server.url}/#/ex/ex1/grades/${SUB_ID}`);
    await page.click('#open-pool');
    const ddl = page.locator(`#pool [data-k="cu-${no('DDL_ERRORS')}"] li`);
    await expect(ddl).toHaveText(['A: 1', 'B: 1']);
    await expect(page.locator(`#pool [data-k="cu-${no('MISSING_FK')}"] li`)).toHaveText(['A: 0', 'B: 1']);
    // A comment no group has shows no counts.
    await expect(page.locator(`#pool [data-k="cu-${no('DDL_TABLE_ORDER')}"]`)).toHaveCount(0);
  });

  test('accept suggestion lowers the grade and survives reload', async ({ page }, info) => {
    const { root, errors, item, field } = await open(page, info);
    const isa = no('ERD_ISA');
    await expect(gradeOfGroup(item(SUB_ID))).toHaveText(fmt(base));
    // The suggestion's row: the comment, its points, what the AI saw (with the page) and why.
    const row = field(SUB_ID, `sug-${isa}`);
    await expect(row).toContainText(C.ERD_ISA.text);
    await expect(row).toContainText(`−${C.ERD_ISA.points}`);
    await expect(row).toContainText('ISA arrow missing');
    await expect(row).toContainText("עמ' 1");
    await expect(row).toContainText('the ISA is not drawn');
    await expect(field(SUB_ID, `pts-${isa}`)).toHaveCount(0); // pending: not a comment of the group yet

    await field(SUB_ID, `sug-accept-${isa}`).click();
    await expect(gradeOfGroup(item(SUB_ID))).toHaveText(fmt(base - C.ERD_ISA.points));
    await expect(field(SUB_ID, `pts-${isa}`)).toHaveValue(String(C.ERD_ISA.points));
    await expect(row).toHaveAttribute('data-status', 'accepted');
    await expect.poll(() => readEdits(root)?.groups?.[SUB_ID]?.suggestions, { timeout: 15_000 }).toEqual({ [isa]: 'accepted' });

    await page.reload();
    await expect(item(SUB_ID)).toHaveClass(/open/);
    await expect(gradeOfGroup(item(SUB_ID))).toHaveText(fmt(base - C.ERD_ISA.points));
    await expect(field(SUB_ID, `sug-undo-${isa}`)).toBeVisible();
    // The accepted comment is a comment like the others: removing it takes the points back.
    await field(SUB_ID, `toggle-${isa}`).click();
    await expect(gradeOfGroup(item(SUB_ID))).toHaveText(fmt(base));
    expect(errors).toEqual([]);
  });

  test('reject hides it from the grade and shows under rejected', async ({ page }, info) => {
    const { root, errors, item, field } = await open(page, info);
    const entity = no('ERD_MISSING_ENTITY');
    const rejected = item(SUB_ID).locator('[data-k="sug-rejected"]');
    await expect(rejected).toHaveCount(0);
    await field(SUB_ID, `sug-reject-${entity}`).click();
    await expect(rejected).toContainText('נדחו (1)');
    await expect(rejected.locator(`[data-k="sug-${entity}"]`)).toHaveAttribute('data-status', 'rejected');
    await expect(gradeOfGroup(item(SUB_ID))).toHaveText(fmt(base));
    await expect(field(SUB_ID, `pts-${entity}`)).toHaveCount(0);
    await expect.poll(() => readEdits(root)?.groups?.[SUB_ID]?.suggestions, { timeout: 15_000 }).toEqual({ [entity]: 'rejected' });
    // Undoing the decision (the row's "ביטול") puts it back among the pending ones.
    await field(SUB_ID, `sug-undo-${entity}`).click();
    await expect(rejected).toHaveCount(0);
    await expect(field(SUB_ID, `sug-${entity}`)).toHaveAttribute('data-status', 'pending');
    expect(errors).toEqual([]);
  });

  test('accept-all then undo restores pending', async ({ page }, info) => {
    const { errors, item, field } = await open(page, info);
    await field(SUB_ID, 'sug-accept-all').click();
    await expect(gradeOfGroup(item(SUB_ID))).toHaveText(fmt(base - C.ERD_ISA.points - C.ERD_MISSING_ENTITY.points));
    await expect(item(SUB_ID).locator('[data-k^="sug-"][data-status="accepted"]')).toHaveCount(2);
    await expect(field(SUB_ID, 'sug-accept-all')).toHaveCount(0);
    await page.click('#undo');
    await expect(item(SUB_ID).locator('[data-k^="sug-"][data-status="pending"]')).toHaveCount(2);
    await expect(gradeOfGroup(item(SUB_ID))).toHaveText(fmt(base));
    await expect(field(SUB_ID, 'sug-accept-all')).toBeVisible();
    expect(errors).toEqual([]);
  });

  test('filter ai lists only groups with pending suggestions', async ({ page }, info) => {
    const { root, server, errors } = await open(page, info, undefined);
    await expect(page.locator('.item')).toHaveCount(2);
    await page.locator('#filters [data-filter="ai"]').click();
    await expect(page.locator('.item')).toHaveCount(1);
    await expect(page.locator('.item .name')).toContainText(SUB_ID);
    await expect(page.locator('#count')).toContainText('מוצגות 1 מתוך 2');
    // Every suggestion decided: no group is left in the filter.
    writeEdits(root, { version: 1, groups: { [SUB_ID]: { suggestions: { [no('ERD_MISSING_ENTITY')]: 'rejected', [no('ERD_ISA')]: 'accepted' } } } });
    await page.goto(`${server.url}/#/ex/ex1/grades`);
    await page.reload();
    await toList(page);
    await page.locator('#filters [data-filter="ai"]').click();
    await expect(page.locator('.item')).toHaveCount(0);
    await expect(page.locator('.empty')).toBeVisible();
    expect(errors).toEqual([]);
  });

  test('a group shows its ID numbers (ת״ז), and the search finds the group by one', async ({ page }, info) => {
    const { root, item, errors } = await open(page, info, undefined);
    // Synthetic, valid check digit.
    const ID = '123456782';
    const [first, ...rest] = twoResults();
    writeResults(root, [{ ...first, idNumbers: [ID] }, ...rest]);
    await page.reload();
    await expect(item(SUB_ID).locator('[data-k="id-numbers"]')).toHaveText(`ת״ז ${ID}`);
    await expect(item(OTHER).locator('[data-k="id-numbers"]')).toHaveCount(0);
    await page.locator('#search').fill(ID);
    await expect(page.locator('.item')).toHaveCount(1);
    await expect(page.locator('.item .name')).toContainText(SUB_ID);
    expect(errors).toEqual([]);
  });

  test('with a section cap binding, the formula, the total and the typed-grade rule agree with the grade', async ({ page }, info) => {
    const root = makeDataRoot(info.outputPath('data'));
    // ERD asks 16 + 12 + 4 = 32 but counts 30 (the section's cap); DDL 2: the grade is 68, not the naive 66.
    const results = twoResults();
    results[0].suggestions = [
      { ...flag('ERD_MISSING_ENTITY', 16), evidence: 'e', reason: 'r' },
      { ...flag('ERD_MISSING_RELATIONSHIP', 12), evidence: 'e', reason: 'r' },
      { ...flag('ERD_ISA', 4), evidence: 'e', reason: 'r' },
    ];
    writeResults(root, results);
    const server = await startServer(root);
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(String(e)));
    const { item, field, change } = gradesTab(page);
    await page.goto(`${server.url}/#/ex/ex1/grades/${SUB_ID}`);
    await field(SUB_ID, 'sug-accept-all').click();
    await expect(item(SUB_ID).locator('.grade')).toHaveText('68');
    await expect(item(SUB_ID).locator('.total')).toContainText('סך ההורדות: 32');
    await expect(item(SUB_ID).locator('.formula')).toHaveText('100 − 32 =');
    // Typing the grade the comments give is "follow the deductions", not a hand grade.
    await change(SUB_ID, 'grade', '68');
    await expect(item(SUB_ID).locator('.tag.edit', { hasText: 'תיקון ידני' })).toHaveCount(0);
    await change(SUB_ID, 'grade', '90');
    await expect(item(SUB_ID).locator('.formula')).toHaveText('תיקון ידני100 − 32 + 22 =');
    await expect(field(SUB_ID, 'grade-auto')).toHaveText('חזרה לחישוב (68)');
    await field(SUB_ID, 'grade-auto').click();
    await expect(item(SUB_ID).locator('.grade')).toHaveText('68');
    await expect.poll(() => readEdits(root)?.groups?.[SUB_ID]?.adjust, { timeout: 15_000 }).toBeUndefined();
    await expect.poll(() => Object.keys(readEdits(root)?.groups?.[SUB_ID]?.suggestions ?? {}).length, { timeout: 15_000 }).toBe(3);
    expect(errors).toEqual([]);
  });

  test('a comment with a pending suggestion is not offered by the adder', async ({ page }, info) => {
    const { field, errors } = await open(page, info);
    await field(SUB_ID, 'add').fill(String(no('ERD_ISA')));
    await expect(page.locator('.options .o-none')).toBeVisible();
    await field(SUB_ID, `sug-reject-${no('ERD_ISA')}`).click();
    await field(SUB_ID, 'add').fill(String(no('ERD_ISA')));
    await expect(page.locator('.options button', { hasText: C.ERD_ISA.text })).toBeVisible();
    expect(errors).toEqual([]);
  });

  test('downloading grades.xlsx saves the pending change and rebuilds the file first', async ({ page }, info) => {
    const { root, errors, field } = await open(page, info);
    expect(fs.existsSync(path.join(root, 'results', 'ex1', 'grades.xlsx'))).toBe(false);
    await field(SUB_ID, `sug-accept-${no('ERD_ISA')}`).click();
    // At once: the 800 ms save has not gone out and the reports are not rebuilt.
    const [download] = await Promise.all([page.waitForEvent('download'), page.locator('#download').click()]);
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.readFile(await download.path());
    const sheet = workbook.getWorksheet(ex.sheetName)!;
    let numbers = '';
    for (let i = 3; i <= sheet.rowCount; i++) if (String(sheet.getRow(i).getCell(1).value ?? '') === SUB_ID) numbers = String(sheet.getRow(i).getCell(3).value);
    expect(numbers.split(',').map(Number)).toContain(no('ERD_ISA'));
    expect(readEdits(root)?.groups?.[SUB_ID]?.suggestions).toEqual({ [no('ERD_ISA')]: 'accepted' });
    expect(errors).toEqual([]);
  });

  test('submission panel shows SQL run rows and opens the PDF link', async ({ page }, info) => {
    const { server, errors, field } = await open(page, info);
    const panel = field(SUB_ID, 'submission');
    await expect(panel).not.toHaveAttribute('open', '');
    await panel.locator('summary').click();
    const pdf = field(SUB_ID, 'open-pdf');
    await expect(pdf).toHaveAttribute('href', `/files/work/ex1/${SUB_ID}/main.pdf`);
    await expect(pdf).toHaveAttribute('target', '_blank');
    expect((await page.request.get(`${server.url}/files/work/ex1/${SUB_ID}/main.pdf`)).headers()['content-type']).toBe('application/pdf');
    await expect(panel).toContainText('2 עמודים (1 מזוהים מתמונה, OCR)');

    // The ERD image links to the full file.
    const thumb = panel.locator('[data-k="images"] a');
    await expect(thumb).toHaveAttribute('href', `/files/work/ex1/${SUB_ID}/images/erd.png`);
    await expect(thumb.locator('img')).toHaveAttribute('src', `/files/work/ex1/${SUB_ID}/images/erd.png`);
    // The members: the one the worksheet doesn't know is marked.
    await expect(panel.locator('[data-k="members"] li')).toHaveCount(2);
    await expect(panel.locator('[data-k="members"] li[data-matched="false"]')).toContainText('Unlisted Partner');
    await expect(panel.locator('[data-k="members"] li[data-matched="true"]')).not.toContainText('לא נמצא');

    // The SQL run: ✓, ⟳ <dialect> (only for a statement that ran), ✗ with the AI's cause, DML, ⏱.
    const status = (i: number) => panel.locator(`[data-k="stmt-${i}"] [data-role="status"]`);
    await expect(panel.locator('[data-k^="stmt-"]')).toHaveCount(5);
    await expect(status(0)).toHaveText('✓');
    await expect(status(1)).toHaveText('⟳ MySQL');
    await expect(status(2)).toHaveText('✗');
    await expect(status(3)).toHaveText('✗');
    await expect(status(4)).toHaveText('⏱');
    const failed = panel.locator('[data-k="stmt-2"]');
    await expect(failed.locator('.sql code')).toHaveText('CREATE TABLE Trip (id INT PRIMARY KEY'); // the first line only
    await expect(failed.locator('.err')).toContainText('Incorrect syntax near the end');
    await expect(failed.locator('.cause')).toHaveText('שגיאת הסטודנט: חסר סוגר');
    await expect(failed).toContainText('ניסיון תרגום מ-Oracle (נכשל גם הוא)');
    await expect(failed).not.toContainText('לא אומת');
    const insert = panel.locator('[data-k="stmt-3"]');
    await expect(insert).toContainText('לא אומת מול ה-PDF');
    await expect(insert).toContainText('לא נספר (DML)');
    await expect(insert.locator('.cause')).toHaveText('');
    await expect(panel.locator('[data-k="stmt-4"]')).not.toContainText('לא נספר');
    // Student text is text, never markup.
    await expect(insert.locator('.sql code')).toHaveText("INSERT INTO Truck VALUES (1, '<b>x</b>')");
    await expect(insert.locator('b')).toHaveCount(0);

    // The panel stays open, with what it loaded, when the group is redrawn.
    await field(SUB_ID, `sug-accept-all`).click();
    await expect(field(SUB_ID, 'sug-accept-all')).toHaveCount(0);
    await expect(panel).toHaveAttribute('open', '');
    await expect(panel.locator('[data-k^="stmt-"]')).toHaveCount(5);
    expect(errors).toEqual([]);
  });

  test("a query exercise: the panel shows each question's run, and a group by one student is tagged", async ({ page }, info) => {
    const root = makeDataRoot(info.outputPath('data'));
    addQueryExercise(root);
    const server = await startServer(root);
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(String(e)));
    await page.goto(`${server.url}/#/ex/ex2/grades/${EX2_SOLO}`);
    const { item, field } = gradesTab(page);
    await expect(item(EX2_SOLO)).toHaveClass(/open/);

    // One student: a warning without the staff's approval (GROUP_SIZE), a plain tag with it; a pair has none.
    await expect(field(EX2_SOLO, 'solo')).toHaveText('ביחיד ללא אישור');
    await expect(field(EX2_SOLO, 'solo')).not.toHaveClass(/info/);
    await expect(field(EX2_APPROVED, 'solo')).toHaveText('ביחיד');
    await expect(field(EX2_APPROVED, 'solo')).toHaveClass(/info/);
    await expect(field(EX2_PAIR, 'solo')).toHaveCount(0);

    const panel = field(EX2_SOLO, 'submission');
    await panel.locator('summary').click();
    await expect(panel.locator('.sql-table th').first()).toHaveText('שאלה');
    // A row per answered question, by its place in the exercise (q1a 0, q2 3, q3 4, q5 6).
    await expect(panel.locator('[data-k^="stmt-"]')).toHaveCount(4);
    const q = (index: number) => panel.locator(`[data-k="stmt-${index}"]`);
    await expect(q(0).locator('.num')).toHaveText('שאלה 1א');
    await expect(q(0).locator('[data-k="result"]')).toHaveText('תואם לפתרון');
    await expect(q(3).locator('[data-k="result"]')).toHaveText('שונה מהפתרון – שורות חסרות: 1 מתוך 2');
    // The whole query, and the sample rows of a result that differs.
    await expect(q(3).locator('[data-k="query"] pre')).toHaveText('select plate, district\nfrom tblVehicle');
    await q(3).locator('[data-k="rows"] summary').click();
    await expect(q(3).locator('[data-k="rows"] thead th')).toHaveText(['', 'licensePlate', 'district']);
    await expect(q(3).locator('[data-k="rows"] tbody tr')).toHaveText([/חסרה\s*10000005\s*N/]);
    await expect(q(4).locator('[data-role="status"]')).toHaveText('✗');
    await expect(q(4).locator('.err')).toContainText('Incorrect syntax');
    await expect(q(6).locator('[data-k="renames"]')).toHaveText('שמות שהוחלפו: fleetNo → tblVehicle.fleeNo (השם הקרוב בסכמה)');

    // The document view opens on the group too (ex2 has no fact sheet yet: no checklist).
    await page.goto(`${server.url}/#/ex/ex2/grades/${EX2_SOLO}/doc`);
    await expect(page.locator('.doc-view')).toBeVisible();
    await expect(page.locator('.doc-view img').first()).toBeVisible();
    expect(errors).toEqual([]);
  });

  test("new results don't discard changes not yet saved", async ({ page }, info) => {
    const root = makeDataRoot(info.outputPath('data'));
    writeResults(root, twoResults());
    const server = await startServer(root);
    let release = () => {};
    try {
      const errors: string[] = [];
      page.on('pageerror', (e) => errors.push(String(e)));
      const { item, change } = gradesTab(page);
      // The save is held on its way to the server.
      const released = new Promise<void>((resolve) => (release = resolve));
      const bodies: { patch: GradeEdits }[] = [];
      await page.route('**/api/exercises/ex1/edits', async (route) => {
        bodies.push(route.request().postDataJSON());
        await released;
        await route.continue();
      });

      await page.goto(`${server.url}/#/ex/ex1/grades/${SUB_ID}`);
      await change(SUB_ID, 'grade', '88');
      await expect.poll(() => bodies.length).toBe(1);

      // New automatic results: the other group now has a comment.
      const results = twoResults();
      results[1].flags.push({ key: 'DDL_TABLE_ORDER', no: no('DDL_TABLE_ORDER'), text: C.DDL_TABLE_ORDER.text, points: C.DDL_TABLE_ORDER.points });
      writeResults(root, results);
      await expect(page.locator('#results-banner')).toBeVisible({ timeout: 10_000 });
      await expect(page.locator('#results-banner')).toContainText('תוצאות בדיקה חדשות');
      // Until the refresh, the page keeps the results it had, and the typed grade.
      await expect(item(OTHER).locator('.grade')).toHaveText('100');
      await expect(item(SUB_ID).locator('.grade')).toHaveText('88');

      release();
      expect(bodies[0].patch.groups?.[SUB_ID]?.adjust).toBe(-10);
      await expect.poll(() => readEdits(root)?.groups?.[SUB_ID]?.adjust, { timeout: 10_000 }).toBe(-10);
      await page.locator('#results-banner').getByRole('button', { name: 'רענון' }).click();
      await expect(page.locator('#results-banner')).toBeHidden();
      await expect(item(OTHER).locator('.grade')).toHaveText(fmt(100 - C.DDL_TABLE_ORDER.points));
      await expect(item(SUB_ID).locator('.grade')).toHaveText('88');

      // Once the tab is left, its event listeners are gone: new results don't reach it.
      await page.goto(`${server.url}/#/ex/ex1/steps`);
      await expect(page.locator('[data-step=grade]')).toBeVisible();
      const loads: string[] = [];
      page.on('request', (r) => {
        if (r.url().includes('/api/exercises/ex1/grades')) loads.push(r.url());
      });
      results[1].review.push('סיבה חדשה');
      writeResults(root, results);
      await sleep(3500);
      expect(loads).toEqual([]);
      expect(errors).toEqual([]);
    } finally {
      release();
    }
  });

  /** grades.xlsx as the pipeline wrote it, then changed in Excel: the fixture group's DDL_ERRORS comment taken out. */
  async function excelWithoutDdlErrors(root: string): Promise<void> {
    const file = path.join(root, 'results', 'ex1', 'grades.xlsx');
    await writeWorkbook(file, ex, twoResults());
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.readFile(file);
    const sheet = workbook.getWorksheet(ex.sheetName)!;
    for (let i = 3; i <= sheet.rowCount; i++) if (String(sheet.getRow(i).getCell(1).value ?? '') === SUB_ID) sheet.getRow(i).getCell(3).value = null;
    await workbook.xlsx.writeFile(file);
  }

  test('Excel changes banner imports them', async ({ page }, info) => {
    const root = makeDataRoot(info.outputPath('data'));
    writeResults(root, twoResults());
    await excelWithoutDdlErrors(root);
    const server = await startServer(root);
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(String(e)));
    page.on('dialog', (d) => void d.accept());
    const { field } = gradesTab(page);

    await page.goto(`${server.url}/#/ex/ex1/grades/${SUB_ID}`);
    const banner = page.locator('#excel');
    await expect(banner).toContainText('בקובץ grades.xlsx יש שינויים שנעשו ב-Excel');
    await expect(banner).toContainText(SUB_ID);
    await expect(banner).toContainText(String(no('DDL_ERRORS')));
    await expect(field(SUB_ID, `pts-${no('DDL_ERRORS')}`)).toBeVisible();

    await banner.getByRole('button', { name: 'ייבוא השינויים' }).click();
    await expect(banner).toBeHidden();
    await expect(field(SUB_ID, `pts-${no('DDL_ERRORS')}`)).toHaveCount(0);
    await expect(field(SUB_ID, `toggle-${no('DDL_ERRORS')}`)).toHaveText('החזרה');
    expect(readEdits(root)?.groups?.[SUB_ID]?.flags?.[no('DDL_ERRORS')]).toBeNull();
    expect(errors).toEqual([]);
  });

  test('while grades.xlsx is open in Excel, import and discard wait until it is closed', async ({ page }, info) => {
    const root = makeDataRoot(info.outputPath('data'));
    writeResults(root, twoResults());
    await excelWithoutDdlErrors(root);
    const lock = path.join(root, 'results', 'ex1', '~$grades.xlsx');
    fs.writeFileSync(lock, '');
    const server = await startServer(root);
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(String(e)));
    await page.goto(`${server.url}/#/ex/ex1/grades`);
    const banner = page.locator('#excel');
    await expect(banner).toContainText('פתוח ב-Excel');
    const importButton = banner.getByRole('button', { name: 'ייבוא השינויים' });
    const discardButton = banner.getByRole('button', { name: 'ביטול השינויים ב-Excel' });
    await expect(importButton).toBeDisabled();
    await expect(discardButton).toBeDisabled();
    // Excel closed: the banner is read again and the buttons work.
    fs.rmSync(lock);
    await expect(banner).not.toContainText('פתוח ב-Excel', { timeout: 10_000 });
    await expect(importButton).toBeEnabled();
    await expect(discardButton).toBeEnabled();
    await importButton.click();
    await expect(banner).toBeHidden();
    expect(readEdits(root)?.groups?.[SUB_ID]?.flags?.[no('DDL_ERRORS')]).toBeNull();
    expect(errors).toEqual([]);
  });

  test('an edit saved on another device is loaded, and the undo history is cleared', async ({ page }, info) => {
    const root = makeDataRoot(info.outputPath('data'));
    writeResults(root, twoResults());
    const server = await startServer(root);
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(String(e)));
    const toasts = await recordToasts(page);
    const { item, change } = gradesTab(page);
    await page.goto(`${server.url}/#/ex/ex1/grades/${SUB_ID}`);
    await change(SUB_ID, 'grade', '88');
    await expect.poll(() => readEdits(root)?.groups?.[SUB_ID]?.adjust, { timeout: 10_000 }).toBe(-10);
    await expect(page.locator('#undo')).toBeEnabled();

    // Another device gives the other group a grade; the file watcher reports it.
    writeEdits(root, { ...readEdits(root)!, groups: { ...readEdits(root)!.groups, [OTHER]: { adjust: -30 } } });
    await expect(item(OTHER).locator('.grade')).toHaveText('70', { timeout: 10_000 });
    await expect(item(SUB_ID).locator('.grade')).toHaveText('88');
    // Undoing would put the value from before the load back: the history is gone, and the toast says so.
    await expect(page.locator('#undo')).toBeDisabled();
    expect(fromAnotherDevice(await toasts())).toEqual([`${OTHER} שונתה במכשיר אחר – נטענה מחדש · אי אפשר לבטל שינויים מלפני הטעינה`]);
    expect(errors).toEqual([]);
  });

  test('a refused save: the server value wins for that group, the other changes are saved', async ({ page }, info) => {
    const root = makeDataRoot(info.outputPath('data'));
    writeResults(root, twoResults());
    const server = await startServer(root);
    let release = () => {};
    try {
      const errors: string[] = [];
      page.on('pageerror', (e) => errors.push(String(e)));
      const toasts = await recordToasts(page);
      const { item, change } = gradesTab(page);
      // The first save is held on its way, so another device's save of the same group gets there first.
      const released = new Promise<void>((resolve) => (release = resolve));
      const bodies: { patch: GradeEdits; base: GradeEdits }[] = [];
      await page.route('**/api/exercises/ex1/edits', async (route) => {
        bodies.push(route.request().postDataJSON());
        if (bodies.length === 1) await released;
        await route.continue();
      });

      await page.goto(`${server.url}/#/ex/ex1/grades/${SUB_ID}`);
      await change(SUB_ID, 'grade', '88');
      await expect.poll(() => bodies.length).toBe(1);
      await item(OTHER).locator('.head').click();
      await change(OTHER, 'grade', '77');
      writeEdits(root, { version: 1, groups: { [SUB_ID]: { adjust: -38 } } });
      // The watcher reports the file while this page's save is pending: nothing is loaded over the change.
      await sleep(3000);
      await expect(item(SUB_ID).locator('.grade')).toHaveText('88');

      release();
      // The server refuses the patch (409): its value wins, and the other group is sent again and saved.
      await expect(item(SUB_ID).locator('.grade')).toHaveText('60', { timeout: 10_000 });
      await expect.poll(() => readEdits(root), { timeout: 10_000 }).toEqual({ version: 1, groups: { [SUB_ID]: { adjust: -38 }, [OTHER]: { adjust: -23 } } });
      expect(bodies[0].patch.groups).toEqual({ [SUB_ID]: { adjust: -10 } });
      expect(bodies.at(-1)!.patch.groups).toEqual({ [OTHER]: { adjust: -23 } });
      await expect(item(OTHER).locator('.grade')).toHaveText('77');
      await expect(page.locator('#undo')).toBeDisabled();
      await expect(page.locator('#status')).toContainText('נשמר');
      // The echoes that follow (the watcher, the reload after the save) bring no second notice.
      await sleep(2500);
      expect(fromAnotherDevice(await toasts())).toEqual([`${SUB_ID} שונתה במכשיר אחר – נטענה מחדש · אי אפשר לבטל שינויים מלפני הטעינה`]);
      expect(errors).toEqual([]);
    } finally {
      release();
    }
  });

  test("the echo of the page's own save is no change: undo still works", async ({ page }, info) => {
    const root = makeDataRoot(info.outputPath('data'));
    writeResults(root, twoResults());
    const server = await startServer(root);
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(String(e)));
    const toasts = await recordToasts(page);
    const { item, change } = gradesTab(page);
    // Every load gets the saved edits in another stored form with the same meaning: keys in reverse order,
    // empty lists, and an entry for an automatic comment that changes nothing.
    let loads = 0;
    let reshaped = 0;
    await page.route('**/api/exercises/ex1/grades', async (route) => {
      const response = await route.fetch();
      const body = await response.json();
      const group = body.edits.groups?.[SUB_ID];
      if (group) {
        body.edits.groups[SUB_ID] = Object.fromEntries(Object.entries({ ...group, dismissed: [], notes: [], flags: { ...group.flags, [no('DDL_ERRORS')]: {} } }).reverse());
        reshaped++;
      }
      loads++;
      await route.fulfill({ response, json: body });
    });

    await page.goto(`${server.url}/#/ex/ex1/grades/${SUB_ID}`);
    const before = await item(SUB_ID).locator('.grade').textContent();
    const loadsBefore = loads;
    await change(SUB_ID, 'grade', '88');
    await expect(page.locator('#status')).toContainText('נשמר');
    // The echoes of the save: the server's own change event, then the file watcher's.
    await expect.poll(() => loads - loadsBefore, { timeout: 10_000 }).toBeGreaterThanOrEqual(2);
    await sleep(500);
    expect(reshaped).toBeGreaterThan(0);
    await expect(item(SUB_ID).locator('.grade')).toHaveText('88');

    await page.click('#undo');
    await expect(item(SUB_ID).locator('.grade')).toHaveText(before!);
    await expect.poll(() => readEdits(root)?.groups?.[SUB_ID], { timeout: 10_000 }).toBeUndefined();
    expect(fromAnotherDevice(await toasts())).toEqual([]);
    expect(errors).toEqual([]);
  });

  test('a save that failed is retried', async ({ page }, info) => {
    const root = makeDataRoot(info.outputPath('data'));
    writeResults(root, twoResults());
    const server = await startServer(root);
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(String(e)));
    const { change } = gradesTab(page);
    let attempts = 0;
    await page.route('**/api/exercises/ex1/edits', async (route) => {
      if (attempts++ === 0) await route.abort('failed');
      else await route.continue();
    });
    await page.goto(`${server.url}/#/ex/ex1/grades/${SUB_ID}`);
    await change(SUB_ID, 'grade', '88');
    await expect(page.locator('#status')).toContainText('ננסה שוב');
    await expect(page.locator('#status')).toHaveClass(/error/);
    await expect(page.locator('#status')).toContainText('נשמר', { timeout: 10_000 });
    expect(readEdits(root)?.groups?.[SUB_ID]).toEqual({ adjust: -10 });
    expect(attempts).toBe(2);
    expect(errors).toEqual([]);
  });
});

test.describe('moodle tab and members editor', () => {
  const servers: TestServer[] = [];
  test.afterEach(async () => {
    await Promise.all(servers.splice(0).map((s) => s.stop()));
  });

  /** The fixture's group with a worksheet that knows both people (synthetic), served by a real server. */
  async function start(info: { outputPath(name: string): string }) {
    const root = makeDataRoot(info.outputPath('data'));
    fs.writeFileSync(path.join(root, 'exercises/ex1/moodle/A.csv'), 'Identifier,Full name\n654321,Test Student\n777001,Partner One\n');
    const server = await startTestServer(root);
    servers.push(server);
    return { root, server };
  }

  test('moodle page shows the notify banner and copies feedback', async ({ page, context }, info) => {
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);
    const { server } = await start(info);
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(String(e)));
    await page.goto(`${server.url}/#/ex/ex1/moodle`);
    await expect(page.locator('[data-k="notify-banner"]')).toHaveText(
      'לפני השמירה במודל: בתחתית טבלת הציונים יש לבחור "Notify students: No" (הודעה לסטודנטים: לא). אין להשתמש ב"העלאת גיליון ציונים" – היא שולחת הודעות לסטודנטים.',
    );
    const row = page.locator('[data-k="moodle-row"][data-id="654321"]');
    // The fixture result has pending suggestions and a review reason: highlighted.
    await expect(row).toHaveAttribute('data-status', 'review');
    await expect(row.locator('[data-k="feedback"]')).toHaveCSS('white-space', 'pre-wrap');
    const feedback = (await row.locator('[data-k="feedback"]').innerText()).replace(/\s*העתקה\s*$/, '');
    await row.locator('[data-k="copy-feedback"]').click();
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(feedback);
    await expect(row.locator('[data-k="feedback"]')).not.toContainText('654321');
    await row.locator('[data-k="copy-grade"]').click();
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(String(100 - C.DDL_ERRORS.points));
    // The partner of the roster who is on no submission, and the member the worksheet does not know.
    await expect(page.locator('[data-k="no-submission"]')).toContainText('Partner One');
    await expect(page.locator('[data-k="unmatched"]')).toContainText('Unlisted Partner');
    expect(errors).toEqual([]);
  });

  test('editing members updates pairs.json and the moodle list without re-grading', async ({ page }, info) => {
    const { root, server } = await start(info);
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(String(e)));
    const { field } = gradesTab(page);
    await page.goto(`${server.url}/#/ex/ex1/grades/${SUB_ID}`);
    const panel = field(SUB_ID, 'submission');
    await panel.locator('summary').click();
    const members = panel.locator('[data-k="members"]');
    await expect(members.locator('li.chip')).toHaveCount(1);
    await expect(members.locator('[data-k="member-remove"]')).toBeDisabled();
    const resultsBefore = fs.readFileSync(path.join(root, 'results/ex1/results.json'), 'utf8');
    await members.locator('[data-k="member-input"]').fill('Partner One');
    await members.locator('[data-k="member-add"]').click();
    await expect(members.locator('li.chip')).toHaveCount(2);
    const pairs = JSON.parse(fs.readFileSync(path.join(root, 'manual-submissions/ex1/pairs.json'), 'utf8'));
    expect(pairs).toEqual({ [SUB_ID]: ['654321', '777001'] });
    // Only the members changed in results.json: the grading itself was not redone.
    const after = JSON.parse(fs.readFileSync(path.join(root, 'results/ex1/results.json'), 'utf8'))[0];
    const before = JSON.parse(resultsBefore)[0];
    const memberFields = { group: undefined, students: undefined, memberNames: undefined, idNumbers: undefined };
    expect({ ...after, ...memberFields }).toEqual({ ...before, ...memberFields });
    await page.goto(`${server.url}/#/ex/ex1/moodle`);
    await expect(page.locator('[data-k="moodle-row"][data-id="777001"]')).toBeVisible();
    await expect(page.locator('[data-k="no-submission"]')).toHaveCount(0);
    // And a member can be removed again.
    await page.goto(`${server.url}/#/ex/ex1/grades/${SUB_ID}`);
    await field(SUB_ID, 'submission').locator('summary').click();
    await field(SUB_ID, 'members').locator('li.chip[data-id="777001"] [data-k="member-remove"]').click();
    await expect(field(SUB_ID, 'members').locator('li.chip')).toHaveCount(1);
    expect(JSON.parse(fs.readFileSync(path.join(root, 'manual-submissions/ex1/pairs.json'), 'utf8'))).toEqual({ [SUB_ID]: ['654321'] });
    expect(errors).toEqual([]);
  });

  test('a group whose members changed since grading is marked in the grades tab and the moodle list', async ({ page }, info) => {
    const { root, server } = await start(info);
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(String(e)));
    // Graded as a group of one: the GROUP_SIZE note (102) is in the manifest and in the result.
    const manifest = path.join(root, '.work/ex1/manifest.json');
    const subs = JSON.parse(fs.readFileSync(manifest, 'utf8'));
    subs[0].notes = ['LATE', 'GROUP_SIZE'];
    fs.writeFileSync(manifest, JSON.stringify(subs));
    const results = ex1Results();
    results[0].flags.push({ key: 'GROUP_SIZE', no: PROCEDURE_C.GROUP_SIZE.no, text: PROCEDURE_C.GROUP_SIZE.text, points: 0 });
    writeResults(root, results);
    const { field } = gradesTab(page);
    await page.goto(`${server.url}/#/ex/ex1/grades/${SUB_ID}`);
    await expect(field(SUB_ID, 'head')).toBeVisible();
    await expect(field(SUB_ID, 'stale')).toHaveCount(0);
    // A partner found in the PDF: now a pair, but the result still has note 102.
    const members = field(SUB_ID, 'members');
    await field(SUB_ID, 'submission').locator('summary').click();
    await members.locator('[data-k="member-input"]').fill('Partner One');
    await members.locator('[data-k="member-add"]').click();
    await expect(members.locator('li.chip')).toHaveCount(2);
    await page.reload();
    await expect(field(SUB_ID, 'stale')).toBeVisible();
    await expect(page.locator('.item').filter({ hasText: SUB_ID }).locator('.reviews')).toContainText(MEMBERS_CHANGED);
    await page.goto(`${server.url}/#/ex/ex1/moodle`);
    for (const id of ['654321', '777001']) {
      const row = page.locator(`[data-k="moodle-row"][data-id="${id}"]`);
      await expect(row).toHaveAttribute('data-status', 'review');
      await expect(row.locator('[data-k="reason"]')).toHaveText(MEMBERS_CHANGED);
    }
    expect(errors).toEqual([]);
  });

  test('the students page lists the group, its problems with a link to the group, and who did not submit', async ({ page }, info) => {
    const { root, server } = await start(info);
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(String(e)));
    // The PDF names the uploader and the unlisted partner, without the uploader's ID number.
    fs.writeFileSync(
      path.join(root, `.work/ex1/${SUB_ID}/extract.json`),
      JSON.stringify({ submitters: [{ name: 'Test Student' }, { name: 'Unlisted Partner', id: '123456782' }], approval: { found: false }, sections: [], constraintsListed: 0, answers: [], ai: true, verified: {}, sqlSource: {} }),
    );
    await page.goto(`${server.url}/#/students`);
    await expect(page.locator('.nav a[data-section="students"]')).toHaveAttribute('aria-current', 'page');
    const row = page.locator(`[data-k="group-row"][data-id="${SUB_ID}"]`);
    await expect(row.locator('[data-k="member"]')).toHaveCount(2);
    await expect(row).toHaveClass(/row-warn/);
    await expect(row).toContainText('123456782');
    await expect(row.locator('[data-k="reason"]')).toHaveText([`${STUDENT_ISSUES.NO_ID}Test Student`]);
    const issue = page.locator('[data-k="issues"] li').filter({ hasText: `${STUDENT_ISSUES.NO_ID}Test Student` });
    await expect(page.locator('[data-k="no-submission"]')).toContainText('Partner One');
    await issue.locator('[data-k="group-link"]').click();
    await expect(page).toHaveURL(new RegExp(`#/ex/ex1/grades/${SUB_ID}/doc$`));
    expect(errors).toEqual([]);
  });

  test('the moodle page says so when results.json is damaged, instead of listing everyone as ungraded', async ({ page }, info) => {
    const { root, server } = await start(info);
    fs.writeFileSync(path.join(root, 'results/ex1/results.json'), '[{"id": ');
    await page.goto(`${server.url}/#/ex/ex1/moodle`);
    await expect(page.locator('.moodle-page [role="alert"]')).toContainText('פגומים');
    await expect(page.locator('[data-k="moodle-row"]')).toHaveCount(0);
  });
});

test.describe('moodle publish panel', () => {
  const CS = 'מדעי המחשב';
  let server: TestServer | undefined;
  let moodle: FakeMoodle | undefined;
  test.afterEach(async () => {
    await server?.stop();
    await moodle?.close();
    server = moodle = undefined;
  });

  /** ex1 in course 2577: a pair where only one uploaded (ready), and a submission with a partner the roster lacks (held). */
  async function start(info: { outputPath(name: string): string }) {
    const root = info.outputPath('data');
    const write = (rel: string, data: unknown) => {
      fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
      fs.writeFileSync(path.join(root, rel), typeof data === 'string' ? data : JSON.stringify(data));
    };
    const member = (participantId: string, name: string) => ({ participantId, name, dept: CS, matched: true });
    write(`exercises/ex1/moodle/${CS}.csv`, 'Identifier,Full name\n654321,Test Student\n777001,Partner One\n777002,Solo Student\n');
    write('.work/ex1/manifest.json', [
      { id: SUB_ID, source: 's1', uploaders: ['654321'], members: [member('654321', 'Test Student'), member('777001', 'Partner One')] },
      { id: OTHER, source: 's2', uploaders: ['777002'], members: [member('777002', 'Solo Student'), { name: 'Nobody Known', matched: false }] },
    ]);
    write('results/ex1/results.json', [
      { id: SUB_ID, graded: true, flags: [], review: [] },
      { id: OTHER, graded: true, flags: [], review: [] },
    ]);
    moodle = await startFakeMoodle([
      { course: 2577, cmid: 101, section: 'תרגילי בית', name: 'מטלת בית 1', students: [student(11, 'Test Student'), student(12, 'Partner One'), student(13, 'Solo Student')] },
    ]);
    server = await startTestServer(root, { GRADER_MOODLE_URL: moodle.url, MOODLE_USERNAME: FAKE_USER, MOODLE_PASSWORD: FAKE_PASSWORD });
    return server;
  }

  test('previews, publishes the chosen group to every member after a confirm, and notifies no one', async ({ page }, info) => {
    const { url } = await start(info);
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(String(e)));
    await page.goto(`${url}/#/ex/ex1/moodle`);
    const panel = page.locator('[data-k="publish"]');
    await panel.locator('input[name="publish-mode"][value="comments"]').check();
    await panel.locator('[data-k="publish-preview"]').click();

    const ready = panel.locator(`[data-k="publish-group"][data-id="${SUB_ID}"]`);
    await expect(ready).toHaveAttribute('data-status', 'ready');
    await expect(ready).toContainText('Test Student');
    await expect(ready).toContainText('Partner One');
    await expect(ready.locator('input[type="checkbox"]')).toBeChecked();
    const held = panel.locator(`[data-k="publish-group"][data-id="${OTHER}"]`);
    await expect(held).toHaveAttribute('data-status', 'held');
    await expect(held).toContainText('Nobody Known');
    await expect(held.locator('input[type="checkbox"]')).toHaveCount(0);
    expect(moodle!.state.requests.filter((r) => r.method === 'POST').map((r) => r.path)).toEqual(['/login/index.php']);

    let question = '';
    page.once('dialog', (dialog) => {
      question = dialog.message();
      void dialog.accept();
    });
    await panel.locator('[data-k="publish-confirm"]').click();
    await expect(panel.locator('[data-k="publish-result"]')).toContainText(SUB_ID);
    await expect(panel.locator(`[data-k="publish-result"] [data-id="${SUB_ID}"]`)).toHaveAttribute('data-ok', 'true');
    // A link to the assignment's grading page on the site published to.
    await expect(panel.locator(`[data-k="publish-result"] [data-k="moodle-links"] a[href="${moodle!.url}/mod/assign/view.php?action=grading&id=101"]`)).toHaveAttribute('target', '_blank');
    expect(question).toContain('2 סטודנטים');
    expect(question).toContain('ללא הודעה לסטודנטים');
    const [a, b, solo] = moodle!.state.assignments[0].students;
    expect([a.grade, b.grade, solo.grade]).toEqual([100, 100, null]);
    expect(a.comments).toBe('ציון: 100');
    expect(moodle!.state.notifications).toEqual([]);
    // The plan is spent: publishing again needs a new preview.
    await expect(panel.locator('[data-k="publish-confirm"]')).toBeDisabled();
    expect(errors).toEqual([]);
  });

  test('the dry run button sends the chosen groups, and the report shows each member and the notification count', async ({ page }, info) => {
    const { url } = await start(info);
    const root = info.outputPath('data');
    const dir = path.join(root, 'results/ex1/moodle-publish');
    fs.mkdirSync(dir, { recursive: true });
    const planId = '0123abcd';
    const row = { grade: '', comments: '', feedbackFiles: [], modified: '1700000000', attempt: '0' };
    const plan = {
      id: planId,
      ex: 'ex1',
      mode: 'grade',
      created: '2026-12-15T00:00:00.000Z',
      courses: [{ dept: CS, course: 2577, cmid: 101, assignment: 'מטלת בית 1' }],
      groups: [
        {
          id: SUB_ID,
          status: 'ready',
          reasons: [],
          grade: 100,
          students: [
            { name: 'Test Student', participantId: '654321', dept: CS, userid: 11, moodle: row, change: true },
            { name: 'Partner One', participantId: '777001', dept: CS, userid: 12, moodle: row, change: true },
          ],
        },
      ],
    };
    const after = { grade: '100.00', comments: '', feedbackFiles: [] };
    const before = { grade: '', comments: '', feedbackFiles: [] };
    fs.writeFileSync(path.join(dir, 'plan.json'), JSON.stringify(plan));
    fs.writeFileSync(
      path.join(dir, `dry-run-${planId}.json`),
      JSON.stringify({
        planId,
        mode: 'grade',
        at: '2026-12-15T00:00:00.000Z',
        rebuilt: false,
        pages: [{ dept: CS, url: 'http://127.0.0.1:8085/mod/assign/view.php?action=grading&id=101' }],
        differences: [],
        messages: [`${CS}: שינויי הציון נשמרו`],
        groups: [
          {
            id: SUB_ID,
            ok: false,
            students: [
              { name: 'Test Student', dept: CS, before, after, ok: true },
              { name: 'Partner One', dept: CS, before, after: before, ok: false, problem: 'Moodle has the grade -, not 100' },
            ],
          },
        ],
        notified: { waiting: 0, notifications: 0, emails: 0 },
      }),
    );
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(String(e)));
    let dialogs = 0;
    page.on('dialog', (d) => {
      dialogs++;
      void d.dismiss();
    });
    // The local Moodle's login, as the test server reads it (GRADER_MIRROR_ENV).
    fs.writeFileSync(path.join(root, 'mirror.env'), 'GRADER_MOODLE_URL=http://127.0.0.1:8085\nMOODLE_USERNAME=teacher\nMOODLE_PASSWORD=mirror-pw-1\n');
    await page.goto(`${url}/#/ex/ex1/moodle`);
    const result = page.locator('[data-k="publish-dry-run-result"]');
    await expect(result.locator('[data-k="dry-run-student"][data-ok="true"]')).toContainText('Test Student');
    await expect(result.locator('[data-k="dry-run-student"][data-ok="false"]')).toContainText('Moodle has the grade -, not 100');
    await expect(result).toContainText('0 ממתינות');
    // The links and the login come first, above the table. On this PC the links go to the mirror itself.
    const links = result.locator('[data-k="moodle-links"]');
    await expect(links.locator('a[href="http://127.0.0.1:8085/mod/assign/view.php?action=grading&id=101"]')).toHaveAttribute('target', '_blank');
    await expect(result.locator('[data-k="mirror-login"]')).toContainText('teacher');
    await expect(result.locator('[data-k="mirror-login"]')).toContainText('mirror-pw-1');
    expect((await links.boundingBox())!.y).toBeLessThan((await result.locator('table').boundingBox())!.y);

    let body: unknown;
    await page.route('**/api/jobs', async (route) => {
      body = route.request().postDataJSON();
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ id: 'job-1', kind: 'publish', exercise: 'ex1', status: 'running', started: Date.now() }) });
    });
    const panel = page.locator('[data-k="publish"]');
    await panel.locator('[data-k="publish-rebuild"] input').check();
    await panel.locator('[data-k="publish-dry-run"]').click();
    await expect.poll(() => body).toEqual({ kind: 'publish', exercise: 'ex1', options: { planId, groups: [SUB_ID], dryRun: true, rebuild: true } });
    expect(dialogs).toBe(0);
    expect(moodle!.state.requests).toEqual([]);
    expect(errors).toEqual([]);
  });

  test('a dismissed confirm publishes nothing', async ({ page }, info) => {
    const { url } = await start(info);
    await page.goto(`${url}/#/ex/ex1/moodle`);
    const panel = page.locator('[data-k="publish"]');
    await panel.locator('[data-k="publish-preview"]').click();
    await expect(panel.locator(`[data-k="publish-group"][data-id="${SUB_ID}"]`)).toHaveAttribute('data-status', 'ready');
    page.once('dialog', (dialog) => void dialog.dismiss());
    await panel.locator('[data-k="publish-confirm"]').click();
    await page.waitForTimeout(500);
    expect(moodle!.state.requests.filter((r) => r.method === 'POST').map((r) => r.path)).toEqual(['/login/index.php']);
  });
});
