// Compares a student's query result with the reference query's on the same data. Pure: the run (run.ts) feeds it the
// result sets SQL Server returned. Column names and order are free (the brief lets the student name the columns), so
// columns are matched by their values; rows are compared as a multiset.
import type { ResultSet } from '../sql/sandbox';

/** How a result differs from the reference result. Sample rows are the values as compared (NULL for null). */
export interface Diff {
  /** For each reference column, the index of the student's column that holds it; -1 when none does. */
  columnMap: number[];
  missingColumns: string[];
  /** The student's columns that match no reference column (they cost nothing). */
  extraColumns: string[];
  /** The reference columns the result has: the sample rows' columns. */
  columns: string[];
  /** Rows of the reference the student's result lacks (a row returned fewer times counts here too). */
  missingCount: number;
  /** Rows the reference doesn't have. */
  extraCount: number;
  /** Extra copies of rows the reference has once (or fewer times): a DISTINCT missing. */
  duplicates: number;
  missingRows: string[][];
  extraRows: string[][];
  expectedRows: number;
  actualRows: number;
  /** The student's result had more rows than the sandbox keeps: extraCount is a lower bound. */
  truncated?: boolean;
}

const SAMPLE = 10;
/** A column holds a reference column when at least this share of its values are the reference column's. */
const MIN_OVERLAP = 0.5;
/** NULL as compared: no string value can be it (a student's 'NULL' text is not NULL). */
const NULL = '\u0000';
const shown = (row: string[]) => row.map((v) => (v === NULL ? 'NULL' : v));
const NUMBER = /^-?\d+(?:\.\d+)?$/;

/** A value as compared: char padding trimmed, numbers rounded to 6 decimals in any type, dates without a zero time. */
export function normalize(v: unknown): string {
  if (v === null || v === undefined) return NULL;
  if (typeof v === 'number') return String(Number(v.toFixed(6)));
  if (typeof v === 'bigint') return v.toString();
  if (typeof v === 'boolean') return v ? '1' : '0';
  if (v instanceof Date) {
    const iso = v.toISOString().replace('Z', '');
    return iso.endsWith('T00:00:00.000') ? iso.slice(0, 10) : iso;
  }
  if (Buffer.isBuffer(v)) return `0x${v.toString('hex')}`;
  const s = String(v).trimEnd();
  return NUMBER.test(s.trim()) ? String(Number(Number(s).toFixed(6))) : s;
}

const nameKey = (name: string) => name.toLowerCase().replace(/^.*\./, '').replace(/[\s_[\]"]/g, '');

/** How many values two columns share (as multisets), out of the larger column. */
function overlap(a: string[], b: string[]): number {
  const n = Math.max(a.length, b.length);
  if (!n) return 0;
  const counts = new Map<string, number>();
  for (const v of a) counts.set(v, (counts.get(v) ?? 0) + 1);
  let shared = 0;
  for (const v of b) {
    const c = counts.get(v) ?? 0;
    if (c > 0) {
      shared++;
      counts.set(v, c - 1);
    }
  }
  return shared / n;
}

/** The student's column for each reference column: by values first (greedy, most shared first; ties by name, then
 *  position), then by name for the columns still without one (an empty result has no values to match). */
function matchColumns(expected: ResultSet, actual: ResultSet, want: string[][], got: string[][]): number[] {
  const column = (rows: string[][], i: number) => rows.map((r) => r[i]);
  const pairs: { i: number; j: number; score: number; sameName: boolean }[] = [];
  expected.columns.forEach((e, i) =>
    actual.columns.forEach((a, j) => pairs.push({ i, j, score: overlap(column(want, i), column(got, j)), sameName: nameKey(e) === nameKey(a) })),
  );
  pairs.sort((p, q) => q.score - p.score || Number(q.sameName) - Number(p.sameName) || Math.abs(p.i - p.j) - Math.abs(q.i - q.j));
  const map = expected.columns.map(() => -1);
  const used = new Set<number>();
  const take = (p: (typeof pairs)[number]) => {
    if (map[p.i] !== -1 || used.has(p.j)) return;
    map[p.i] = p.j;
    used.add(p.j);
  };
  for (const p of pairs) if (p.score >= MIN_OVERLAP) take(p);
  for (const p of pairs) if (p.sameName) take(p);
  return map;
}

const count = (rows: string[][]) => {
  const m = new Map<string, { row: string[]; n: number }>();
  for (const row of rows) {
    const key = JSON.stringify(row);
    m.set(key, { row, n: (m.get(key)?.n ?? 0) + 1 });
  }
  return m;
};

export function compareResults(expected: ResultSet, actual: ResultSet): Diff {
  const want = expected.rows.map((r) => r.map(normalize));
  const got = actual.rows.map((r) => r.map(normalize));
  const columnMap = matchColumns(expected, actual, want, got);
  const kept = columnMap.flatMap((j, i) => (j === -1 ? [] : [i]));
  const wantRows = count(want.map((r) => kept.map((i) => r[i])));
  const gotRows = count(got.map((r) => kept.map((i) => r[columnMap[i]])));
  const missingRows: string[][] = [];
  const extraRows: string[][] = [];
  let [missingCount, extraCount, duplicates] = [0, 0, 0];
  for (const [key, { row, n }] of wantRows) {
    const have = gotRows.get(key)?.n ?? 0;
    if (have < n) {
      missingCount += n - have;
      missingRows.push(row);
    } else duplicates += have - n;
  }
  for (const [key, { row, n }] of gotRows) {
    if (wantRows.has(key)) continue;
    extraCount += n;
    extraRows.push(row);
  }
  const used = new Set(columnMap);
  return {
    columnMap,
    missingColumns: expected.columns.filter((_, i) => columnMap[i] === -1),
    extraColumns: actual.columns.filter((_, j) => !used.has(j)),
    columns: kept.map((i) => expected.columns[i]),
    missingCount,
    extraCount,
    duplicates,
    missingRows: missingRows.slice(0, SAMPLE).map(shown),
    extraRows: extraRows.slice(0, SAMPLE).map(shown),
    expectedRows: expected.rows.length,
    actualRows: actual.rows.length,
    ...(actual.truncated && { truncated: true }),
  };
}

/** The result holds every reference column and exactly the reference's rows (extra columns are fine). */
export const isMatch = (d: Diff): boolean => !d.missingColumns.length && !d.missingCount && !d.extraCount && !d.duplicates && !d.truncated;

const distance = (d: Diff) => d.missingColumns.length + d.missingCount + d.extraCount + d.duplicates;

/** The first accepted variant the result matches, else the closest one. */
export function bestVariant(variants: ResultSet[], actual: ResultSet): { variant: number; diff: Diff } {
  const diffs = variants.map((v) => compareResults(v, actual));
  const match = diffs.findIndex(isMatch);
  if (match !== -1) return { variant: match, diff: diffs[match] };
  const variant = diffs.reduce((best, d, i) => (distance(d) < distance(diffs[best]) ? i : best), 0);
  return { variant, diff: diffs[variant] };
}
