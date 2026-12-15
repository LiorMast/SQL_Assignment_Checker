// Runs a submission's answers and the staff's reference queries on the same test data, in one sandbox, and compares
// their results. Every answer runs in its own session and transaction, rolled back after it, so no answer sees what
// another changed. A name SQL Server rejects is renamed (names.ts) and the answer runs again.
import fs from 'node:fs';
import path from 'node:path';
import type sql from 'mssql';
import { loadExtract, type NameMapEntry } from '../ai/extract';
import { writeFileAtomic } from '../files';
import { firstLine } from '../grader';
import { ROOT, workDir } from '../paths';
import { readCatalog } from '../sql/catalog';
import { dialectFallback } from '../sql/dialects';
import { asRunner, execute, withSandbox, type ResultSet, type StatementRun } from '../sql/sandbox';
import { splitBatches } from '../sql/split';
import type { Submission } from '../types';
import { bestVariant, isMatch, type Diff } from './compare';
import { rejectedNames, renameRejected, type RefSchema, type Rename } from './names';
import { parseReferenceQueries, type ReferenceVariant } from './reference';
import type { QueryExercise } from './types';

export interface RunInput {
  /** The sandbox database's name (s_…). */
  sandbox: string;
  /** The reference schema and the test data: must load without an error. */
  setup: string;
  /** The staff's queries per answer key; their keys are the questions. */
  references: Record<string, ReferenceVariant[]>;
  answers: { key: string; sql: string; unverified?: boolean }[];
  /** The AI's name map (extract.names); entries naming nothing in the reference schema are dropped. */
  names: NameMapEntry[];
}

export interface AnswerRun {
  key: string;
  /** The answer as the extract has it. */
  sql: string;
  /** What ran last: the answer with its renames. */
  ran: string;
  renames: Rename[];
  /** Names SQL Server rejected that neither the AI's map nor the reference schema resolve. */
  unresolved: string[];
  /** USE / CREATE DATABASE statements dropped before the run. */
  removed: string[];
  ok: boolean;
  error?: { number: number; message: string };
  timedOut?: boolean;
  /** It ran only in another dialect: that dialect and the T-SQL that ran. */
  dialect?: string;
  transpiled?: string;
  /** Not found verbatim in the PDF text. */
  unverified?: boolean;
  /** It ran but returned no rows at all (a DELETE). */
  noResult?: boolean;
  /** It committed or rolled back the transaction it ran in: the answers after it may have seen other data. */
  endedTransaction?: boolean;
  /** Its result equals a reference variant's. */
  match: boolean;
  /** The variant matched, or the closest one; its note says why that variant is accepted. */
  variant?: number;
  variantNote?: string;
  diff?: Diff;
}

export interface QueryRun {
  answers: AnswerRun[];
  /** Questions with no answer. */
  missing: string[];
  reviews: string[];
}

/** .work/<ex>/<id>/query-run.json; `error` when the run itself failed (nothing ran). */
export type QueryRunFile = QueryRun & { error?: string };

const NAME_ERRORS = new Set([207, 208]);
/** Renames per answer: each pass renames what one error names. */
const MAX_PASSES = 10;

/** Loads the setup, runs the references, then each answer; a reference that fails throws (the run's fault, not the student's). */
export async function runAnswers(input: RunInput): Promise<QueryRun> {
  return withSandbox(input.sandbox, async (db) => {
    const { schema } = await asRunner(db, async (pool) => {
      for (const batch of splitBatches(input.setup).batches) {
        const run = await execute(pool, batch, 0);
        if (!run.ok) throw new Error(`The reference schema or data failed to load: ${run.timedOut ? 'timed out' : run.error?.message}`);
      }
      const catalog = await readCatalog(pool);
      return { schema: { tables: catalog.tables.map((t) => ({ name: t.name, columns: t.columns.map((c) => c.name) })) } satisfies RefSchema };
    });

    const expected: Record<string, ResultSet[]> = {};
    for (const [key, variants] of Object.entries(input.references)) {
      expected[key] = [];
      for (const [i, v] of variants.entries()) {
        const run = await asRunner(db, (pool) => runRolledBack(pool, v.sql));
        if (!run.ok || !run.result) throw new Error(`Reference query ${key}${i ? ` (variant ${i + 1})` : ''} returned no rows: ${run.timedOut ? 'timed out' : (run.error?.message ?? 'no result set')}`);
        expected[key].push(run.result);
      }
    }

    const valid = (e: NameMapEntry) => {
      const table = schema.tables.find((t) => same(t.name, e.table ?? e.means));
      return !!table && (!e.table || table.columns.some((c) => same(c, e.means)));
    };
    const names = input.names.filter(valid);
    const dropped = input.names.filter((e) => !valid(e));
    const reviews = dropped.length
      ? [`מיפוי שמות של ה-AI שאינו בסכמת הייחוס ולא נלקח בחשבון: ${dropped.map((e) => `${e.table ? `${e.table}.` : ''}${e.name} → ${e.means}`).join(', ')}`]
      : [];

    const answers: AnswerRun[] = [];
    for (const answer of input.answers) {
      const variants = input.references[answer.key];
      if (!variants) continue; // finish() in the extract already dropped unknown keys
      const run = await asRunner(db, (pool) => runRenaming(pool, answer.sql, schema, names));
      const compared = run.result ? bestVariant(expected[answer.key], run.result) : undefined;
      answers.push({
        key: answer.key,
        sql: answer.sql,
        ...run.answer,
        ...(answer.unverified && { unverified: true }),
        ...(run.answer.ok && !run.result && { noResult: true }),
        match: !!compared && isMatch(compared.diff),
        ...(compared && { variant: compared.variant, diff: compared.diff }),
        ...(compared && variants[compared.variant].note && { variantNote: variants[compared.variant].note }),
      });
    }
    const answered = new Set(input.answers.map((a) => a.key));
    return { answers, missing: Object.keys(input.references).filter((k) => !answered.has(k)), reviews };
  });
}

type Attempt = Omit<AnswerRun, 'key' | 'sql' | 'match' | 'variant' | 'variantNote' | 'diff' | 'unverified' | 'noResult'>;

/** Runs the answer; while SQL Server rejects a name the reference schema resolves, renames it and runs again. */
async function runRenaming(pool: sql.ConnectionPool, answer: string, schema: RefSchema, names: NameMapEntry[]): Promise<{ answer: Attempt; result?: ResultSet }> {
  let text = answer;
  const renames: Rename[] = [];
  let unresolved: string[] = [];
  for (let pass = 1; ; pass++) {
    const run = await runRolledBack(pool, text);
    const rejected = run.error && NAME_ERRORS.has(run.error.number) ? rejectedNames(run.error.message) : undefined;
    const renamed = !run.ok && rejected && pass < MAX_PASSES ? renameRejected(text, rejected, schema, names) : undefined;
    if (renamed) unresolved = renamed.unresolved;
    if (!renamed?.renames.length) {
      const { result, ...rest } = run;
      return { answer: { ran: text, renames, unresolved, ...rest }, ...(result && { result }) };
    }
    text = renamed.sql;
    renames.push(...renamed.renames);
  }
}

type Run = Pick<AnswerRun, 'removed' | 'ok' | 'error' | 'timedOut' | 'dialect' | 'transpiled' | 'endedTransaction'> & { result?: ResultSet };

/** Runs the SQL's batches in one transaction, then rolls it back. A batch that fails with a syntax error is tried in
 *  other dialects; the first batch that fails ends the run. The result is the last result set any batch returned. */
async function runRolledBack(pool: sql.ConnectionPool, text: string): Promise<Run> {
  const { batches, removed } = splitBatches(text);
  const exec = (stmt: string) => execute(pool, stmt, 0, { rows: true });
  await mustRun(pool, 'BEGIN TRANSACTION');
  let out: Run = { removed, ok: true };
  for (const batch of batches) {
    let run: StatementRun = await exec(batch);
    if (!run.ok && run.error) {
      const alt = await dialectFallback(batch, run, exec);
      if (alt.run.ok || alt.dialect || (alt.run.error && NAME_ERRORS.has(alt.run.error.number))) {
        run = alt.run;
        out = { ...out, ...(alt.dialect && { dialect: alt.dialect }), ...(alt.sql && { transpiled: alt.sql }) };
      }
    }
    if (run.result) out.result = run.result;
    if (!run.ok) {
      out = { ...out, ok: false, ...(run.error && { error: run.error }), ...(run.timedOut && { timedOut: true }) };
      break;
    }
  }
  // A cancelled statement may leave a new connection behind, whose count says nothing about the answer.
  const end = await mustRun(pool, 'SELECT @@TRANCOUNT; IF @@TRANCOUNT > 0 ROLLBACK', { rows: true });
  if (!out.timedOut && end.result?.rows[0]?.[0] === 0) out.endedTransaction = true;
  return out;
}

async function mustRun(pool: sql.ConnectionPool, stmt: string, opts: { rows?: boolean } = {}): Promise<StatementRun> {
  const run = await execute(pool, stmt, 0, opts);
  if (!run.ok) throw new Error(`${stmt} failed: ${run.timedOut ? 'timed out' : run.error?.message}`);
  return run;
}

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

export const queryRunFile = (ex: string, id: string) => path.join(workDir(ex), id, 'query-run.json');

export function loadQueryRun(ex: string, id: string): QueryRunFile | undefined {
  const file = queryRunFile(ex, id);
  return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : undefined;
}

/**
 * The exercise's runSql: runs the extract's answers against the reference queries and writes query-run.json. Never
 * throws: a failed run (SQL Server, the reference files, an unreadable extract) is written there with a review reason.
 */
export async function runQueries(spec: QueryExercise, sub: Submission): Promise<void> {
  let out: QueryRunFile;
  try {
    const extract = loadExtract(spec.ex, sub.id);
    if (!extract) throw new Error('extract.json is missing');
    const read = (file: string) => fs.readFileSync(path.join(ROOT, file), 'utf8');
    out = await runAnswers({
      sandbox: `s_${spec.ex}_${sub.id.toLowerCase().replace(/[^a-z0-9_]/g, '_')}`,
      setup: `${read(spec.files.schema)}\nGO\n${read(spec.files.data)}`,
      references: parseReferenceQueries(read(spec.files.queries)),
      answers: extract.answers.filter((a) => a.sql.trim()).map((a) => ({ key: a.key, sql: a.sql, ...(extract.verified[a.key] === false && { unverified: true }) })),
      names: extract.names ?? [],
    });
  } catch (error) {
    const message = firstLine(error);
    out = { answers: [], missing: [], error: message, reviews: [`הרצת השאילתות נכשלה (${message}) – יש לבדוק ידנית`] };
  }
  writeFileAtomic(queryRunFile(spec.ex, sub.id), JSON.stringify(out, null, 2));
  const failed = out.answers.filter((a) => !a.ok).length;
  const differ = out.answers.filter((a) => a.ok && !a.match).length;
  console.log(`sql ${sub.id}: ${out.error ? `failed – ${out.error}` : `${out.answers.length} answer(s), ${failed} failed, ${differ} differ from the reference`}`);
}
