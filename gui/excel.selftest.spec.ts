import { test, expect } from '@playwright/test';
import ExcelJS from 'exceljs';
import fs from 'node:fs';
import path from 'node:path';
import { C } from '../exercises/ex1/comments';
import { exercises } from '../exercises/registry';
import { applyEdits } from '../grader/apply-edits';
import type { GradeEdits } from '../grader/edits';
import { DATA_SHEET, readExcelChanges, readWorkbookBase } from '../grader/excel-import';
import { sha256 } from '../grader/files';
import { gradeOf } from '../grader/grade';
import { GRADES_HASH_FILE, writeGradesWorkbook, writeWorkbook } from '../grader/output';
import { changesToEdits, isEmptyChanges } from '../grader/sheet-changes';
import type { StudentResult } from '../grader/types';
import { ex1Results, flag, SUB_ID } from './test-fixtures';

const ex = exercises.ex1;
const no = (key: keyof typeof C) => C[key].no;
const OTHER = '234561';
const THIRD = '345612';
/** The fixture's group (one deduction, two AI suggestions) and two plain ones. */
const results = (): StudentResult[] => [
  ...ex1Results(),
  { id: OTHER, graded: false, flags: [], review: ['סיבה לבדיקה'] },
  { id: THIRD, graded: true, flags: [], review: [] },
];

/** The rows (from 3) whose column A (the identity) equals the key. */
function rowsOf(sheet: ExcelJS.Worksheet, key: string): ExcelJS.Row[] {
  const rows = [];
  for (let i = 3; i <= sheet.rowCount; i++) if (String(sheet.getRow(i).getCell(1).value ?? '') === key) rows.push(sheet.getRow(i));
  if (!rows.length) throw new Error(`no row for ${key}`);
  return rows;
}
const setCell = (sheet: ExcelJS.Worksheet, key: string, col: number, value: ExcelJS.CellValue) => rowsOf(sheet, key).forEach((r) => (r.getCell(col).value = value));

/** Changes grades.xlsx as a grader would in Excel (the grades sheet), or as `edit` gets the whole workbook. */
async function editInExcel(file: string, edit: (sheet: ExcelJS.Worksheet, workbook: ExcelJS.Workbook) => void) {
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.readFile(file);
  edit(workbook.getWorksheet(ex.sheetName)!, workbook);
  await workbook.xlsx.writeFile(file);
}

async function workbookFile(name: string, edit?: (sheet: ExcelJS.Worksheet) => void, edits?: GradeEdits) {
  const file = path.join(test.info().outputPath(), name);
  await writeWorkbook(file, ex, results(), edits);
  if (edit) await editInExcel(file, edit);
  return file;
}

const flagOf = (key: keyof typeof C): StudentResult['flags'][number] => ({ key, no: C[key].no, text: C[key].text, points: C[key].points });
/** The fixture group's comments in Excel: DDL_ERRORS taken out. */
const dropDdlErrors = (sheet: ExcelJS.Worksheet) => setCell(sheet, SUB_ID, 3, null);

const editedFile = () =>
  workbookFile('edited.xlsx', (sheet) => {
    dropDdlErrors(sheet);
    setCell(sheet, THIRD, 3, `${no('NO_PK')}`);
    setCell(sheet, OTHER, 2, 77);
    for (let i = 3; i <= sheet.rowCount; i++) {
      const row = sheet.getRow(i);
      if (row.getCell(7).value === no('NO_PK')) row.getCell(8).value = 'נוסח מ-Excel';
    }
  });

test.describe('excel import', () => {
  test('reads the differences', async () => {
    const changes = await readExcelChanges(await editedFile(), ex, results());
    expect(changes.warnings).toEqual([]);
    expect(changes.groups).toEqual([
      { name: SUB_ID, removed: [no('DDL_ERRORS')], added: [] },
      { name: OTHER, removed: [], added: [], grade: 77, adjust: -23, graded: true },
      { name: THIRD, removed: [], added: [no('NO_PK')] },
    ]);
    expect(changes.comments).toEqual([{ no: no('NO_PK'), text: 'נוסח מ-Excel' }]);
  });

  test('the edits reproduce the sheet', async () => {
    const automatic = results();
    const changes = await readExcelChanges(await editedFile(), ex, automatic);
    const applied = applyEdits(automatic, ex.comments, changesToEdits(changes, undefined, automatic));
    expect(Object.fromEntries(applied.results.map((r) => [r.id, r.flags.map((f) => f.no)]))).toEqual({ [SUB_ID]: [], [OTHER]: [], [THIRD]: [no('NO_PK')] });
    expect(gradeOf(applied.results.find((r) => r.id === OTHER)!)).toBe(77);
    expect(applied.comments.NO_PK.text).toBe('נוסח מ-Excel');
  });

  test('a file written by the pipeline has no changes, and it keeps the AI suggestions out of the sheet', async () => {
    const changes = await readExcelChanges(await workbookFile('plain.xlsx'), ex, results());
    expect(changes.warnings).toEqual([]);
    expect(isEmptyChanges(changes)).toBe(true);
    // A pending suggestion costs nothing: its comment is not among the fixture group's numbers.
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.readFile(await workbookFile('plain2.xlsx'));
    expect(rowsOf(workbook.getWorksheet(ex.sheetName)!, SUB_ID)[0].getCell(3).value).toBe(no('DDL_ERRORS'));
  });

  test('an accepted suggestion is in the sheet, and not an Excel change', async () => {
    const edits: GradeEdits = { version: 1, groups: { [SUB_ID]: { suggestions: { [no('ERD_ISA')]: 'accepted' } } } };
    const file = await workbookFile('accepted.xlsx', undefined, edits);
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.readFile(file);
    expect(String(rowsOf(workbook.getWorksheet(ex.sheetName)!, SUB_ID)[0].getCell(3).value).split(',').map(Number)).toEqual([no('ERD_ISA'), no('DDL_ERRORS')].sort((a, b) => a - b));
    expect(isEmptyChanges(await readExcelChanges(file, ex, results(), edits))).toBe(true);
    // Taking the accepted comment out in Excel removes that flag, and the edits say so.
    await editInExcel(file, (sheet) => setCell(sheet, SUB_ID, 3, no('DDL_ERRORS')));
    const changes = await readExcelChanges(file, ex, results(), edits);
    expect(changes.groups).toEqual([{ name: SUB_ID, removed: [no('ERD_ISA')], added: [] }]);
    const applied = applyEdits(results(), ex.comments, changesToEdits(changes, edits, results()));
    expect(applied.results[0].flags.map((f) => f.no)).toEqual([no('DDL_ERRORS')]);
  });

  test('a typed grade is compared with the capped grade: the cap-bound grade follows the comments, another value is typed', async () => {
    // THIRD has ERD 16 + 12 = 28 (grade 72). Adding ERD_ISA (4) in Excel asks 32 but counts 30 (the section's cap): grade 70, not 68.
    const automatic = results();
    automatic[2].flags = [flag('ERD_MISSING_ENTITY', 16), flag('ERD_MISSING_RELATIONSHIP', 12)];
    const numbers = `${no('ERD_MISSING_ENTITY')},${no('ERD_MISSING_RELATIONSHIP')},${no('ERD_ISA')}`;
    const file = async (name: string, grade: number) => {
      const f = path.join(test.info().outputPath(), name);
      await writeWorkbook(f, ex, automatic);
      await editInExcel(f, (sheet) => {
        setCell(sheet, THIRD, 3, numbers);
        setCell(sheet, THIRD, 2, grade);
      });
      return f;
    };
    const capped = await readExcelChanges(await file('capped.xlsx', 70), ex, automatic);
    expect(capped.groups).toEqual([{ name: THIRD, removed: [], added: [no('ERD_ISA')] }]); // no typed grade
    const typed = await readExcelChanges(await file('typed.xlsx', 65), ex, automatic);
    expect(typed.groups).toEqual([{ name: THIRD, removed: [], added: [no('ERD_ISA')], grade: 65, adjust: -5 }]);
    // The edits give the grade the sheet shows.
    const applied = applyEdits(automatic, ex.comments, changesToEdits(capped, undefined, automatic));
    expect(gradeOf(applied.results[2])).toBe(70);
  });

  test('unknown comment numbers are warnings', async () => {
    const file = await workbookFile('unknown.xlsx', (sheet) => setCell(sheet, THIRD, 3, 999));
    const changes = await readExcelChanges(file, ex, results());
    expect(changes.warnings.some((w) => w.includes('999'))).toBe(true);
    expect(changes.groups).toEqual([]);
  });

  test('a restored automatic comment removes the earlier null', () => {
    const before = { version: 1 as const, groups: { [SUB_ID]: { flags: { [no('DDL_ERRORS')]: null } } } };
    const edits = changesToEdits({ groups: [{ name: SUB_ID, removed: [], added: [no('DDL_ERRORS')] }], comments: [], warnings: [] }, before, results());
    expect(edits.groups![SUB_ID].flags).toEqual({});
    expect(before.groups[SUB_ID].flags[no('DDL_ERRORS')]).toBeNull();
  });

  test('groups from two courses get a grades sheet each, and changes on either sheet are read', async () => {
    const [CS, CE] = ['מדעי המחשב', 'הנדסת מחשבים'];
    const file = path.join(test.info().outputPath(), 'courses.xlsx');
    await writeWorkbook(file, ex, results(), undefined, { [SUB_ID]: CS, [OTHER]: CE, [THIRD]: CE });
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.readFile(file);
    const [ceName, csName] = [`${ex.sheetName} – ${CE}`, `${ex.sheetName} – ${CS}`];
    expect(workbook.worksheets.map((s) => s.name)).toEqual([ceName, csName, 'פירוט', DATA_SHEET]);
    const [ce, cs] = [workbook.getWorksheet(ceName)!, workbook.getWorksheet(csName)!];
    expect([rowsOf(ce, OTHER).length, rowsOf(ce, THIRD).length, rowsOf(cs, SUB_ID).length]).toEqual([1, 1, 1]);
    expect(() => rowsOf(ce, SUB_ID)).toThrow();
    expect(() => rowsOf(cs, THIRD)).toThrow();
    // Each sheet has the comments table.
    const firstNo = Object.values(ex.comments)[0].no;
    expect([ce, cs].map((s) => s.getRow(3).getCell(7).value)).toEqual([firstNo, firstNo]);
    expect(isEmptyChanges(await readExcelChanges(file, ex, results()))).toBe(true);

    // A comment on the second sheet, a grade on the first, and a table text changed on the second sheet only.
    await editInExcel(file, (_sheet, wb) => {
      dropDdlErrors(wb.getWorksheet(csName)!);
      setCell(wb.getWorksheet(ceName)!, OTHER, 2, 77);
      const table = wb.getWorksheet(csName)!;
      for (let i = 3; i <= table.rowCount; i++) if (table.getRow(i).getCell(7).value === no('NO_PK')) table.getRow(i).getCell(8).value = 'נוסח מ-Excel';
    });
    const changes = await readExcelChanges(file, ex, results());
    expect(changes.warnings).toEqual([]);
    expect(changes.groups).toEqual([
      { name: SUB_ID, removed: [no('DDL_ERRORS')], added: [] },
      { name: OTHER, removed: [], added: [], grade: 77, adjust: -23, graded: true },
    ]);
    expect(changes.comments).toEqual([{ no: no('NO_PK'), text: 'נוסח מ-Excel' }]);
  });

  test('groups from one course keep the single grades sheet', async () => {
    const file = path.join(test.info().outputPath(), 'one-course.xlsx');
    await writeWorkbook(file, ex, results(), undefined, { [SUB_ID]: 'A', [OTHER]: 'A', [THIRD]: 'A' });
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.readFile(file);
    expect(workbook.worksheets.map((s) => s.name)).toEqual([ex.sheetName, 'פירוט', DATA_SHEET]);
  });

  test('trailing whitespace in a table text is not a change', async () => {
    const edits: GradeEdits = { version: 1, comments: { [no('NO_PK')]: { text: '  נוסח עם רווחים בקצוות  ' } } };
    const file = await workbookFile('spaces.xlsx', undefined, edits);
    expect(await readExcelChanges(file, ex, results(), edits)).toEqual({ groups: [], comments: [], warnings: [] });
    // Without the hidden sheet (compared with the current data) too.
    await editInExcel(file, (_sheet, workbook) => workbook.removeWorksheet(workbook.getWorksheet(DATA_SHEET)!.id));
    expect(await readExcelChanges(file, ex, results(), edits)).toEqual({ groups: [], comments: [], warnings: [] });
  });

  test('a re-grade after the file was written is not an Excel change', async () => {
    const dir = test.info().outputPath();
    const file = path.join(dir, 'grades.xlsx');
    await writeGradesWorkbook(dir, ex, results(), undefined, false);
    fs.rmSync(path.join(dir, GRADES_HASH_FILE)); // a grades.xlsx written before the hash file existed
    // A re-grade: the fixture group lost its comment, another got one.
    const regraded = results();
    regraded[0].flags.shift();
    regraded[2].flags.push(flagOf('NO_PK'));
    // The hidden sheet holds what the file was written from, suggestions included.
    const base = await readWorkbookBase(file, ex.key);
    expect(base?.automatic).toEqual(results());
    expect(base?.edits).toEqual({ version: 1 });
    expect(Object.keys(base?.comments ?? {})).toEqual(Object.keys(ex.comments));
    expect(await readWorkbookBase(file, 'ex2')).toBeUndefined();
    expect(await readExcelChanges(file, ex, regraded, undefined)).toEqual({ groups: [], comments: [], warnings: [] });
    expect(await writeGradesWorkbook(dir, ex, regraded, undefined, false)).toEqual({ written: true });
  });

  test("an Excel change and a later re-grade of another group: only Excel's change is reported and imported", async () => {
    const dir = test.info().outputPath();
    const file = path.join(dir, 'grades.xlsx');
    await writeGradesWorkbook(dir, ex, results(), undefined, false);
    await editInExcel(file, dropDdlErrors);
    const regraded = results();
    regraded[2].flags.push(flagOf('NO_PK'));
    expect(await writeGradesWorkbook(dir, ex, regraded, undefined, false)).toEqual({ written: false, reason: 'changed' });
    const changes = await readExcelChanges(file, ex, regraded, undefined);
    expect(changes).toEqual({ groups: [{ name: SUB_ID, removed: [no('DDL_ERRORS')], added: [] }], comments: [], warnings: [] });
    const edits = changesToEdits(changes, undefined, regraded);
    expect(edits).toEqual({ version: 1, groups: { [SUB_ID]: { flags: { [no('DDL_ERRORS')]: null } } } });
    const applied = applyEdits(regraded, ex.comments, edits).results;
    expect(applied[0].flags).toEqual([]);
    expect(applied[2].flags.map((f) => f.no)).toEqual([no('NO_PK')]); // the re-grade stays
  });

  test('an app edit made after the Excel save is not an Excel change', async () => {
    const dir = test.info().outputPath();
    const file = path.join(dir, 'grades.xlsx');
    const automatic = results();
    await writeGradesWorkbook(dir, ex, automatic, undefined, false);
    await editInExcel(file, dropDdlErrors);
    // Then, in the app: a grade, a hand-added comment, a table text, a new comment and a decided suggestion.
    const app: GradeEdits = {
      version: 1,
      comments: { [no('NO_PK')]: { text: 'נוסח מהאפליקציה' }, 201: { text: 'הערה ידנית', points: 2 } },
      groups: { [THIRD]: { adjust: -5, flags: { 201: {} } }, [SUB_ID]: { suggestions: { [no('ERD_MISSING_ENTITY')]: 'rejected' } } },
    };
    const changes = await readExcelChanges(file, ex, automatic, app);
    expect(changes).toEqual({ groups: [{ name: SUB_ID, removed: [no('DDL_ERRORS')], added: [] }], comments: [], warnings: [] });
    const edits = changesToEdits(changes, app, automatic);
    expect(edits.groups![SUB_ID]).toEqual({ suggestions: { [no('ERD_MISSING_ENTITY')]: 'rejected' }, flags: { [no('DDL_ERRORS')]: null } });
    expect(edits.comments).toEqual(app.comments);
  });

  test('a change for a group that no longer has a result is a warning and skipped', async () => {
    const file = await workbookFile('gone.xlsx', (sheet) => {
      dropDdlErrors(sheet);
      setCell(sheet, THIRD, 3, `${no('NO_PK')}`);
    });
    const changes = await readExcelChanges(file, ex, results().slice(0, 2)); // THIRD's submission is gone
    expect(changes.groups).toEqual([{ name: SUB_ID, removed: [no('DDL_ERRORS')], added: [] }]);
    expect(changes.warnings).toHaveLength(1);
    expect(changes.warnings[0]).toContain(THIRD);
    expect(changes.warnings[0]).toMatch(/[א-ת]/);
  });

  test('without the hidden sheet, the sheet is compared with the current data', async () => {
    const file = await workbookFile('no-data.xlsx', dropDdlErrors);
    await editInExcel(file, (_sheet, workbook) => workbook.removeWorksheet(workbook.getWorksheet(DATA_SHEET)!.id));
    const regraded = results();
    regraded[2].flags.push(flagOf('NO_PK'));
    expect((await readExcelChanges(file, ex, regraded)).groups).toEqual([
      { name: SUB_ID, removed: [no('DDL_ERRORS')], added: [] },
      { name: THIRD, removed: [no('NO_PK')], added: [] },
    ]);
  });

  test('a grade typed for an ungraded group counts even when it equals the computed grade', async () => {
    const automatic = results();
    const file = await workbookFile('ungraded.xlsx', (sheet) => setCell(sheet, OTHER, 2, 100));
    const changes = await readExcelChanges(file, ex, automatic);
    expect(changes.groups).toEqual([{ name: OTHER, removed: [], added: [], grade: 100, graded: true }]);
    const applied = applyEdits(automatic, ex.comments, changesToEdits(changes, undefined, automatic));
    expect(gradeOf(applied.results.find((r) => r.id === OTHER)!)).toBe(100);
  });
});

test.describe('excel guard', () => {
  const setup = () => {
    const dir = test.info().outputPath();
    return { dir, file: path.join(dir, 'grades.xlsx'), hashFile: path.join(dir, GRADES_HASH_FILE) };
  };

  test('writes and records the hash', async () => {
    const { dir, file, hashFile } = setup();
    expect(await writeGradesWorkbook(dir, ex, results(), undefined, false)).toEqual({ written: true });
    expect(fs.readFileSync(hashFile, 'utf8').trim()).toBe(sha256(fs.readFileSync(file)));
  });

  test('an unchanged file without a hash file is overwritten', async () => {
    const { dir, hashFile } = setup();
    await writeGradesWorkbook(dir, ex, results(), undefined, false);
    fs.rmSync(hashFile);
    expect((await writeGradesWorkbook(dir, ex, results(), undefined, false)).written).toBe(true);
  });

  test('a file changed in Excel is kept', async () => {
    const { dir, file } = setup();
    await writeGradesWorkbook(dir, ex, results(), undefined, false);
    await editInExcel(file, (sheet) => (sheet.getCell('C3').value = null));
    const before = fs.readFileSync(file);
    expect(await writeGradesWorkbook(dir, ex, results(), undefined, false)).toEqual({ written: false, reason: 'changed' });
    expect(fs.readFileSync(file).equals(before)).toBe(true);
  });

  test('an open file is kept', async () => {
    const { dir } = setup();
    fs.writeFileSync(path.join(dir, '~$grades.xlsx'), '');
    expect(await writeGradesWorkbook(dir, ex, results(), undefined, false)).toEqual({ written: false, reason: 'open' });
  });

  test('overwriteExcel writes anyway', async () => {
    const { dir, file } = setup();
    fs.writeFileSync(path.join(dir, '~$grades.xlsx'), '');
    expect(await writeGradesWorkbook(dir, ex, results(), undefined, true)).toEqual({ written: true });
    expect(fs.existsSync(file)).toBe(true);
  });
});
