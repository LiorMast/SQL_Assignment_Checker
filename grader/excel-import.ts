import ExcelJS from 'exceljs';
import type { ExerciseInfo } from '../exercises/registry';
import { editsProblem, type GradeEdits } from './apply-edits';
import type { Comment } from './comments';
import { compareSheet, type Cell, type Grid, type SheetBase, type SheetChanges } from './sheet-changes';
import type { StudentResult } from './types';

/** Server-only: reads grades.xlsx after it was edited in Excel; `compareSheet` (sheet-changes.ts) turns the differences into hand edits. */

/**
 * Name of the hidden sheet in grades.xlsx: rows of [key, JSON chunk] (the chunks of one key joined in order) with
 * the data the visible sheets were written from: `meta`, `comments` (the exercise's table, before the edits),
 * `edits` and `result:<group or id>` (each automatic result). Written by this code and by the old grades-viewer page.
 */
export const DATA_SHEET = 'grader-data';

/** Between the exercise's sheet name and the course in the name of a course's grades sheet. */
const COURSE_SEPARATOR = ' – ';

/**
 * The name of a course's grades sheet when grades.xlsx has one per course: "ציוני מטלה 1 – הנדסת מחשבים". Excel
 * refuses : \ / ? * [ ] in a sheet name and more than 31 characters.
 */
export const courseSheetName = (sheetName: string, course: string) =>
  `${sheetName}${COURSE_SEPARATOR}${course.replace(/[:\\/?*[\]]/g, '-')}`.slice(0, 31);

/** A cell's plain value (rich text, formula results and hyperlinks reduced to text/number). */
function cellValue(cell: ExcelJS.Cell): string | number | undefined {
  let v = cell.value as unknown;
  if (v === null || v === undefined) return undefined;
  if (typeof v === 'object') {
    const o = v as { result?: unknown; richText?: { text: string }[]; text?: unknown };
    if (o.richText) v = o.richText.map((t) => t.text).join('');
    else if ('result' in o) v = o.result;
    else if (o.text !== undefined) v = o.text;
    else return undefined;
  }
  if (typeof v === 'number') return v;
  if (typeof v === 'string') return v;
  return undefined;
}

/** A sheet's values by row (index 0 is row 1). */
function gridOf(sheet: ExcelJS.Worksheet): Grid {
  const grid: Grid = [];
  for (let i = 1; i <= sheet.rowCount; i++) {
    const row = sheet.getRow(i);
    const cells: Cell[] = [];
    for (let c = 1; c <= Math.max(row.cellCount, 1); c++) cells.push(cellValue(row.getCell(c)));
    grid.push(cells);
  }
  return grid;
}

/** What grades.xlsx was written from (its hidden sheet): the automatic results, the comments table and the edits. */
export type WorkbookBase = SheetBase;

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const isComment = (c: unknown): c is Comment => isObject(c) && typeof c.key === 'string' && typeof c.no === 'number' && typeof c.text === 'string' && typeof c.points === 'number';
const isResult = (r: unknown): r is StudentResult =>
  isObject(r) && typeof r.id === 'string' && typeof r.graded === 'boolean' && Array.isArray(r.review) && Array.isArray(r.flags) && r.flags.every((f) => isObject(f) && typeof f.no === 'number' && typeof f.points === 'number');

/**
 * The hidden sheet of a loaded grades.xlsx; undefined when it is missing, unreadable, or written for another exercise.
 * It is the merge base for telling what was changed in Excel: the visible sheet was written from it.
 */
export function workbookBase(workbook: ExcelJS.Workbook, exercise?: string): WorkbookBase | undefined {
  const data = workbook.getWorksheet(DATA_SHEET);
  if (!data) return undefined;
  const chunks = new Map<string, string>();
  data.eachRow((row) => {
    const key = cellValue(row.getCell(1));
    const chunk = cellValue(row.getCell(2));
    if (typeof key === 'string') chunks.set(key, (chunks.get(key) ?? '') + (chunk === undefined ? '' : String(chunk)));
  });
  try {
    const meta = JSON.parse(chunks.get('meta') ?? '{}') as unknown;
    if (exercise && isObject(meta) && meta.exercise !== undefined && meta.exercise !== exercise) return undefined;
    const comments = JSON.parse(chunks.get('comments') ?? 'null') as unknown;
    const edits = JSON.parse(chunks.get('edits') ?? 'null') as unknown;
    if (!Array.isArray(comments) || !comments.every(isComment) || editsProblem(edits)) return undefined;
    const automatic = [...chunks].filter(([key]) => key.startsWith('result:')).map(([, json]) => JSON.parse(json) as unknown);
    if (!automatic.every(isResult)) return undefined;
    return { automatic, comments: Object.fromEntries(comments.map((c) => [c.key, c])), edits: edits as GradeEdits };
  } catch {
    return undefined;
  }
}

/** The hidden sheet of grades.xlsx (see `workbookBase`). */
export async function readWorkbookBase(file: string, exercise?: string): Promise<WorkbookBase | undefined> {
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.readFile(file);
  return workbookBase(workbook, exercise);
}

/**
 * Lists what was changed in Excel: the visible sheet of grades.xlsx compared with what it was written from (the
 * hidden sheet), so a re-grade or an app edit made since is never taken for an Excel change. Only when the hidden
 * sheet is missing is the sheet compared with `automatic` and `edits` (the current data). The current data also
 * decide what can be applied (`compareSheet`).
 */
export async function readExcelChanges(file: string, exercise: ExerciseInfo, automatic: StudentResult[], edits?: GradeEdits): Promise<SheetChanges> {
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.readFile(file);
  // The grades sheet, or one per course: read as one sheet (they share the header rows' layout).
  const sheets = workbook.worksheets.filter((s) => s.name === exercise.sheetName || s.name.startsWith(`${exercise.sheetName}${COURSE_SEPARATOR}`));
  if (!sheets.length) return { groups: [], comments: [], warnings: [`הגיליון "${exercise.sheetName}" לא נמצא בקובץ`] };
  const grid: Grid = sheets.flatMap((sheet, i) => (i === 0 ? gridOf(sheet) : gridOf(sheet).slice(2)));
  const base = workbookBase(workbook, exercise.key) ?? { automatic, comments: exercise.comments, edits };
  return compareSheet(grid, exercise, base, { automatic, edits });
}
