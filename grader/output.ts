import ExcelJS from 'exceljs';
import fs from 'node:fs';
import path from 'node:path';
import type { ExerciseInfo } from '../exercises/registry';
import { pointsLabel, type Comment } from './comments';
import { gradeOf, feedbackText, signed } from './grade';
import { applyEdits, loadEdits, type AppliedEdits, type GradeEdits } from './edits';
import { writeFileAtomic, sha256 } from './files';
import { courseList, courseOf, coursesOf } from './courses';
import { courseSheetName, DATA_SHEET, readExcelChanges } from './excel-import';
import { loadManifest } from './manifest';
import { isEmptyChanges } from './sheet-changes';
import type { StudentResult } from './types';

export { gradeOf };

/**
 * Writes results.json (the automatic results, as graded) and, with the grader's hand edits
 * (manual-submissions/<ex>/grade-edits.json) applied, grades.xlsx, feedback/<id>.txt,
 * summary.html into `dir`.
 */
export interface OutputReport extends AppliedEdits {
  /** Outputs that could not be written (English: file name and message); the others were still written. */
  failed: string[];
  excelBlocked?: 'open' | 'changed';
}

/** Holds the hash of the last grades.xlsx this code wrote, to tell whether it was changed in Excel since. */
export const GRADES_HASH_FILE = '.grades-xlsx.sha256';

/**
 * Writes grades.xlsx unless it is open in Excel (`~$grades.xlsx` next to it) or was changed in Excel
 * since the last write and those changes are not imported yet. `overwriteExcel` writes anyway.
 */
export async function writeGradesWorkbook(
  dir: string,
  exercise: ExerciseInfo,
  automatic: StudentResult[],
  edits: GradeEdits | undefined,
  overwriteExcel: boolean,
  courses: Record<string, string> = {},
): Promise<{ written: boolean; reason?: 'open' | 'changed' }> {
  const file = path.join(dir, 'grades.xlsx');
  const hashFile = path.join(dir, GRADES_HASH_FILE);
  if (!overwriteExcel) {
    if (fs.existsSync(path.join(dir, '~$grades.xlsx'))) return { written: false, reason: 'open' };
    if (fs.existsSync(file)) {
      const known = fs.existsSync(hashFile) ? fs.readFileSync(hashFile, 'utf8').trim() : undefined;
      if (known !== sha256(fs.readFileSync(file)) && !isEmptyChanges(await readExcelChanges(file, exercise, automatic, edits))) {
        return { written: false, reason: 'changed' };
      }
    }
  }
  const buffer = await workbookBuffer(exercise, automatic, edits, courses);
  writeFileAtomic(file, buffer);
  writeFileAtomic(hashFile, sha256(buffer));
  return { written: true };
}

export async function writeOutputs(
  dir: string,
  exercise: ExerciseInfo,
  results: StudentResult[],
  options: { overwriteExcel?: boolean } = {},
): Promise<OutputReport> {
  const failed: string[] = [];
  const attempt = async <T>(name: string, run: () => T | Promise<T>): Promise<T | undefined> => {
    try {
      return await run();
    } catch (error) {
      failed.push(`${name}: ${error instanceof Error ? error.message : String(error)}`);
      return undefined;
    }
  };
  await attempt('results.json', () => writeFileAtomic(path.join(dir, 'results.json'), JSON.stringify(results, null, 2)));
  const edits = loadEdits(exercise.key);
  const applied = applyEdits(results, exercise.comments, edits);
  const edited: ExerciseInfo = { ...exercise, comments: applied.comments };
  for (const r of applied.results) await attempt(`feedback/${r.id}.txt`, () => writeFileAtomic(path.join(dir, 'feedback', `${r.id}.txt`), feedback(edited, r)));
  let excelBlocked: OutputReport['excelBlocked'];
  await attempt('grades.xlsx', async () => {
    const courses = coursesOf(loadManifest(exercise.key));
    excelBlocked = (await writeGradesWorkbook(dir, exercise, results, edits, options.overwriteExcel ?? false, courses)).reason;
  });
  await attempt('summary.html', () => writeFileAtomic(path.join(dir, 'summary.html'), summaryHtml(edited, applied.results)));
  return { ...applied, failed, ...(excelBlocked ? { excelBlocked } : {}) };
}

/** The console summary after the reports are written. */
export function printSummary(dir: string, applied: OutputReport) {
  const results = applied.results;
  const grades = results.map(gradeOf).filter((g): g is number => g !== undefined);
  const average = grades.length ? (grades.reduce((a, b) => a + b, 0) / grades.length).toFixed(1) : '-';
  const review = results.filter((r) => r.review.length || !r.graded).length;
  const rel = (p: string) => path.relative(process.cwd(), p);
  const groups = results.filter((r) => r.group).length;
  const edited = results.filter((r) => r.edited).length;
  console.log(`\n${results.length} submission(s)${groups ? ` (${groups} group(s))` : ''} · average ${average} · ${review} need manual review`);
  const checked = results.filter((r) => r.checked).length;
  if (edited || checked) console.log(`  ${edited} with hand edits, ${checked} marked as checked (grade-edits.json)`);
  for (const warning of applied.warnings) console.warn(`  ! grade-edits.json: ${warning}`);
  if (applied.excelBlocked === 'changed') console.warn('  ! grades.xlsx was not rewritten: it was changed in Excel (import the changes in the GUI, ציונים tab)');
  else if (applied.excelBlocked === 'open') console.warn('  ! grades.xlsx was not rewritten: it is open in Excel');
  for (const failure of applied.failed) console.warn(`  ! failed to write ${failure}`);
  console.log(`  ${rel(path.join(dir, 'grades.xlsx'))}`);
  console.log(`  ${rel(path.join(dir, 'summary.html'))}`);
  console.log(`  ${rel(path.join(dir, 'feedback'))}/<id>.txt\n`);
}

/** Keeps IDs numeric like in the course workbook, unless that would drop a leading zero. */
const idCell = (id: string) => (/^[1-9]\d*$/.test(id) ? Number(id) : id);

interface GradeRow {
  id: string;
  group?: string;
  review: string[];
}

/** grades.xlsx rows of a result: one per student of a group (a group without IDs keeps one row under its name). */
function gradeRows(r: StudentResult): GradeRow[] {
  if (!r.group) return [{ id: r.id, review: r.review }];
  if (!r.students?.length) return [{ id: r.group, group: r.group, review: r.review }];
  return r.students.map((id) => ({ id, group: r.group, review: r.review }));
}

/**
 * The hidden sheet of grades.xlsx (automatic results, comments table and edits): the merge base for detecting
 * changes made in Excel (`readExcelChanges` compares the visible sheet with what it was written from).
 */
export { DATA_SHEET };
/** Excel holds up to 32767 characters in a cell; longer values continue in the next rows under the same key. */
const CHUNK = 30000;

/**
 * Same layout as the course's grades workbook (a grades sheet per course when there are several, by `courses`):
 * students in A–E, comments table in G–I, with the hand edits applied. A hidden sheet (DATA_SHEET) holds the automatic
 * results, the comments table and the edits it was written from, the merge base for detecting changes made in Excel;
 * keep writing it.
 */
export async function writeWorkbook(file: string, exercise: ExerciseInfo, automatic: StudentResult[], edits?: GradeEdits, courses: Record<string, string> = {}) {
  writeFileAtomic(file, await workbookBuffer(exercise, automatic, edits, courses));
}

/** `courses`: each submission's course by ID (`coursesOf`); several courses give a grades sheet per course. */
async function workbookBuffer(exercise: ExerciseInfo, automatic: StudentResult[], edits: GradeEdits | undefined, courses: Record<string, string>): Promise<Uint8Array> {
  const applied = applyEdits(automatic, exercise.comments, edits);
  return writeVisibleSheets({ ...exercise, comments: applied.comments }, applied.results, courses, (workbook) => {
    const data = workbook.addWorksheet(DATA_SHEET, { state: 'hidden' });
    const comments: Comment[] = Object.values(exercise.comments);
    const meta = { format: 1, exercise: exercise.key, title: exercise.title, sheetName: exercise.sheetName, gradeHeader: exercise.gradeHeader, commentsVersion: exercise.commentsVersion };
    const values: [string, unknown][] = [
      ['meta', meta],
      ['comments', comments],
      ['edits', edits ?? { version: 1 }],
      ...automatic.map((r): [string, unknown] => [`result:${r.group ?? r.id}`, r]),
    ];
    for (const [key, value] of values) {
      const json = JSON.stringify(value);
      for (let at = 0; at < json.length || at === 0; at += CHUNK) data.addRow([key, json.slice(at, at + CHUNK)]);
    }
  });
}

/**
 * The visible sheets: the grades sheet (one per course when the results come from several, `courses` by submission ID)
 * and the details sheet.
 */
async function writeVisibleSheets(
  exercise: ExerciseInfo,
  results: StudentResult[],
  courses: Record<string, string>,
  addMore: (workbook: ExcelJS.Workbook) => void,
): Promise<Uint8Array> {
  const workbook = new ExcelJS.Workbook();
  const hasGroups = results.some((r) => r.group);
  const list = courseList(results.map((r) => courseOf(courses, r.id)));
  if (!list.length) addGradesSheet(workbook, exercise.sheetName, exercise, results, hasGroups);
  else {
    for (const course of list) {
      const ofCourse = results.filter((r) => courseOf(courses, r.id) === course);
      addGradesSheet(workbook, courseSheetName(exercise.sheetName, course), exercise, ofCourse, hasGroups);
    }
  }

  const rows = results.flatMap((r) => gradeRows(r).map((g) => ({ r, g })));
  const details = workbook.addWorksheet('פירוט', { views: [{ rightToLeft: true, state: 'frozen', ySplit: 1 }] });
  details.columns = [
    { header: 'זהות', width: 14 },
    { header: 'מספר הערה', width: 11 },
    { header: 'תוכן הערה', width: 70 },
    { header: 'ניקוד להפחתה', width: 13 },
    { header: 'פירוט', width: 90 },
    ...(hasGroups ? [{ header: 'קבוצה', width: 11 }] : []),
  ];
  details.getRow(1).font = { bold: true };
  for (const { r, g } of rows) {
    const group = g.group ? [g.group] : [];
    for (const f of r.flags) details.addRow([idCell(g.id), f.no, f.text, f.points, f.detail ?? null, ...group]);
    for (const reason of g.review) details.addRow([idCell(g.id), null, 'לבדיקה ידנית', null, reason, ...group]);
  }
  addMore(workbook);
  return (await workbook.xlsx.writeBuffer()) as unknown as Uint8Array;
}

/** A grades sheet as in the course's workbook: the results' students in A–E, the comments table in G–I. */
function addGradesSheet(workbook: ExcelJS.Workbook, name: string, exercise: ExerciseInfo, results: StudentResult[], hasGroups: boolean): void {
  const sheet = workbook.addWorksheet(name, { views: [{ rightToLeft: true, state: 'frozen', ySplit: 2 }] });
  sheet.columns = [14, 12, 30, 50, hasGroups ? 11 : 4, 4, 11, 95, 18].map((width) => ({ width }));
  sheet.mergeCells('A1:C1');
  sheet.getCell('A1').value = exercise.title;
  sheet.mergeCells('G1:I1');
  sheet.getCell('G1').value = `טבלת הערות – גרסה ${exercise.commentsVersion}`;
  const headers: [string, string][] = [
    ['A2', 'זהות'],
    ['B2', exercise.gradeHeader],
    ['C2', 'מספרי הערות  (מתוך טבלת הערות בצד שמאל)'],
    ['D2', 'לבדיקה ידנית'],
    ...(hasGroups ? ([['E2', 'קבוצה']] as [string, string][]) : []),
    ['G2', 'מספר הערה'],
    ['H2', 'תוכן הערה'],
    ['I2', 'ניקוד להפחתה'],
  ];
  for (const [cell, text] of headers) sheet.getCell(cell).value = text;
  sheet.getRow(1).font = { bold: true, size: 12 };
  sheet.getRow(2).font = { bold: true };

  const rows = results.flatMap((r) => gradeRows(r).map((g) => ({ r, g })));
  rows.forEach(({ r, g }, i) => {
    const row = sheet.getRow(3 + i);
    const numbers = r.flags.map((f) => f.no);
    row.getCell(1).value = idCell(g.id);
    row.getCell(2).value = gradeOf(r) ?? null;
    row.getCell(3).value = numbers.length === 1 ? numbers[0] : numbers.join(',') || null;
    row.getCell(4).value = g.review.join('; ') || null;
    row.getCell(4).alignment = { wrapText: true, vertical: 'top' };
    if (g.group) row.getCell(5).value = g.group;
  });
  Object.values(exercise.comments).forEach((c, i) => {
    const row = sheet.getRow(3 + i);
    row.getCell(7).value = c.no;
    row.getCell(8).value = c.text;
    row.getCell(9).value = pointsLabel(c);
  });
}

/** Feedback text for the student. Manual-review reasons are for the grader and are left out. */
function feedback(exercise: ExerciseInfo, r: StudentResult): string {
  return feedbackText(exercise.title, r);
}

export const escapeHtml = (text: string) =>
  text.replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]!);

/** One card per submission (grade, comments) for a fast visual check of the auto-grade. */
function summaryHtml(exercise: ExerciseInfo, results: StudentResult[]): string {
  const grades = results.map(gradeOf).filter((g): g is number => g !== undefined);
  const average = grades.length ? (grades.reduce((a, b) => a + b, 0) / grades.length).toFixed(1) : '–';
  const reviewCount = results.filter((r) => r.review.length).length;
  const cards = results.map((r) => {
    const grade = gradeOf(r);
    const flags = r.flags
      .map(
        (f) =>
          `<li class="${f.points ? 'deduct' : 'note'}"><span class="no">${f.no}</span><span class="text">${escapeHtml(f.text)}` +
          `${f.detail ? `<small>${escapeHtml(f.detail)}</small>` : ''}</span><span class="pts">${f.points ? `−${f.points}` : '0'}</span></li>`,
      )
      .join('');
    const review = r.review.map((reason) => `<p class="review">לבדיקה ידנית: ${escapeHtml(reason)}</p>`).join('');
    return `<article class="card${r.review.length ? ' needs-review' : ''}">
  <div class="body">
    <header><h2>${escapeHtml(r.id)}${r.memberNames?.length ? `<small>${r.memberNames.map(escapeHtml).join(', ')}</small>` : ''}</h2><span class="grade">${grade ?? '–'}</span></header>
    ${r.edited || r.checked ? `<p class="edited">${[r.checked ? 'נבדק' : '', r.edited ? 'נערך ידנית' : '', r.adjustment ? `תיקון ידני ${signed(r.adjustment)}` : ''].filter(Boolean).join(' · ')}</p>` : ''}
    ${review}
    ${flags ? `<ul>${flags}</ul>` : grade === undefined ? '' : '<p class="ok">ללא הערות</p>'}
    <a class="feedback" href="feedback/${encodeURIComponent(r.id)}.txt">משוב לסטודנט</a>
  </div>
</article>`;
  });

  return `<!doctype html>
<html lang="he" dir="rtl">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(exercise.title)} – סיכום</title>
<style>
  :root { --bg: #f5f5f4; --card: #fff; --text: #1c1917; --muted: #78716c; --line: #e7e5e4; --bad: #b91c1c; --warn: #b45309; --good: #15803d; }
  * { box-sizing: border-box; }
  body { margin: 0; padding: 24px; font-family: system-ui, "Segoe UI", Arial, sans-serif; background: var(--bg); color: var(--text); }
  h1 { margin: 0 0 4px; font-size: 22px; }
  .stats { margin: 0 0 20px; color: var(--muted); }
  .grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(340px, 1fr)); gap: 16px; }
  .card { background: var(--card); border: 1px solid var(--line); border-radius: 10px; overflow: hidden; display: flex; flex-direction: column; }
  .card.needs-review { border-color: var(--warn); box-shadow: 0 0 0 2px #fde68a; }
  .body { padding: 12px 14px 14px; display: flex; flex-direction: column; gap: 8px; flex: 1; }
  header { display: flex; justify-content: space-between; align-items: baseline; }
  h2 { margin: 0; font-size: 17px; font-variant-numeric: tabular-nums; }
  .grade { font-size: 26px; font-weight: 700; font-variant-numeric: tabular-nums; }
  ul { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 6px; }
  li { display: grid; grid-template-columns: 28px 1fr auto; gap: 8px; font-size: 14px; line-height: 1.4; }
  .no { color: var(--muted); font-variant-numeric: tabular-nums; }
  .pts { font-weight: 600; white-space: nowrap; }
  li.deduct .pts { color: var(--bad); }
  li.note { color: var(--muted); }
  small { display: block; color: var(--muted); font-size: 12px; word-break: break-word; }
  .review { margin: 0; color: var(--warn); font-size: 14px; white-space: pre-line; }
  .ok { margin: 0; color: var(--good); }
  .edited { margin: 0; font-size: 13px; font-weight: 600; color: #1d4ed8; }
  .feedback { margin-top: auto; font-size: 13px; color: #1d4ed8; }
</style>
</head>
<body>
<h1>${escapeHtml(exercise.title)}</h1>
<p class="stats">${results.some((r) => r.edited) ? `${results.filter((r) => r.edited).length} נערכו ידנית · ` : ''}${results.length} הגשות${results.some((r) => r.group) ? ` (${results.reduce((n, r) => n + (r.students?.length || 1), 0)} סטודנטים)` : ''} · ממוצע ${average} · ${reviewCount} לבדיקה ידנית · טבלת הערות גרסה ${exercise.commentsVersion}</p>
<main class="grid">
${cards.join('\n')}
</main>
</body>
</html>
`;
}
