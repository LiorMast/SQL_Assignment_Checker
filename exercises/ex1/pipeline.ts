import fs from 'node:fs';
import path from 'node:path';
import { loadExtract, readSql } from '../../grader/ai/extract';
import type { ReviewSpec } from '../../grader/ai/review';
import { writeFileAtomic } from '../../grader/files';
import { firstLine } from '../../grader/grader';
import { materialDir, workDir } from '../../grader/paths';
import { dialectFallback } from '../../grader/sql/dialects';
import { runInSandbox, type SandboxRun } from '../../grader/sql/sandbox';
import { isDml, splitStatements } from '../../grader/sql/split';
import type { Submission } from '../../grader/types';
import { mapTables, type DdlRun } from './ddl-checks';
import { model } from './reference/model';

/** .work/ex1/<id>/ddl-run.json; the AI review's classification and table map are added when grading. */
export interface DdlRunFile extends Omit<DdlRun, 'classification' | 'tableMap'> {
  /** USE / CREATE | DROP DATABASE statements dropped before the run (the sandbox is the database). */
  removed: string[];
  /** The run failed (SQL Server unreachable, connection lost, an unreadable extract): the statements did not run. */
  error?: string;
  reviews?: string[];
}

export const ddlRunFile = (id: string) => path.join(workDir('ex1'), id, 'ddl-run.json');

export function loadDdlRun(id: string): DdlRunFile | undefined {
  const file = ddlRunFile(id);
  return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : undefined;
}

/**
 * Runs the Ex1 DDL in a sandbox database: the extract's `ddl` answer, or the attached .sql file the extract chose.
 * Statements that fail with a syntax error are tried as other dialects. Any other failure (SQL Server itself, an
 * unreadable extract) is written to ddl-run.json as `error` plus a review reason, so grading never deducts for it.
 */
export async function runSql(sub: Submission): Promise<void> {
  let out: DdlRunFile = { removed: [], statements: [], catalog: { tables: [] } };
  let count = 0;
  try {
    const dir = path.join(workDir('ex1'), sub.id);
    const extract = loadExtract('ex1', sub.id);
    const sqlSource = extract?.sqlSource.ddl;
    const sql = sqlSource === 'file' && extract?.sqlFile ? readSql(path.join(dir, extract.sqlFile)) : (extract?.answers.find((a) => a.key === 'ddl')?.sql ?? '');
    const { statements, removed } = splitStatements(sql);
    // The extract lists them only for the AI's copy, which is what runs unless an attached file does.
    const unverified = extract?.unverified?.ddl;
    out = { ...out, sqlSource, removed, ...(unverified && { unverified }) };
    count = statements.length;
    if (statements.length) {
      const { runs, catalog } = await runInSandbox(`s_ex1_${sub.id.toLowerCase().replace(/[^a-z0-9_]/g, '_')}`, statements, { fallback: dialectFallback });
      out = { ...out, statements: runs, catalog };
    }
  } catch (error) {
    const message = firstLine(error);
    out = { ...out, error: message, reviews: [`הרצת ה-DDL נכשלה (${message}) – יש לבדוק ידנית`] };
  }
  writeFileAtomic(ddlRunFile(sub.id), JSON.stringify(out, null, 2));
  const failed = out.statements.filter((s) => !s.ok).length;
  console.log(`sql ${sub.id}: ${out.error ? `failed – ${out.error}` : `${count} statement(s), ${failed} failed`}`);
}

/** A failed statement as the review sees it: the SQL taken from the document and SQL Server's error. A failed run's
 *  translation from another dialect is shown as information only (its `dialect` is just the last attempt's). */
const failedPrompt = (s: SandboxRun): string[] => [
  '',
  `### index ${s.index}: error ${s.error?.number}: ${s.error?.message}`,
  '```sql',
  s.sql,
  '```',
  ...(s.transpiled ? [`An automatic translation from ${s.dialect ?? 'another dialect'} failed too (information only):`, '```sql', s.transpiled, '```'] : []),
];

/** What the AI review is told about the DDL run: the tables it created, the entities no table name matched (the
 *  keys of its table map) and each failed statement with its error. */
function reviewContext(sub: Submission): { prompt: string; inputs: string[] } {
  const run = loadDdlRun(sub.id);
  const lines = ['## The DDL as it ran on SQL Server'];
  if (!run || run.error) lines.push('The DDL did not run. Leave tableMap and failedStatements empty.');
  else if (!run.statements.length) lines.push('No DDL was found to run. Leave tableMap and failedStatements empty.');
  else {
    const tables = mapTables(run.catalog, model);
    const unmatched = model.entities.filter((e) => !tables.has(e.name));
    // A statement stopped after 10 seconds has no error to classify, and a failed INSERT / UPDATE / … costs nothing.
    const failed = run.statements.filter((s) => !s.ok && !s.timedOut && !isDml(s.sql));
    lines.push(
      `Tables created: ${run.catalog.tables.map((t) => t.name).join(', ') || '(none)'}.`,
      `Entities matched to a table by its name: ${[...tables].map(([e, t]) => `${e} → ${t.name}`).join(', ') || '(none)'}.`,
      `Entities no table name matched (the keys of tableMap): ${unmatched.map((e) => `${e.name} (${e.title})`).join(', ') || '(none)'}.`,
      '',
      failed.length ? 'Statements that failed (index counts from 0); classify each one in failedStatements:' : 'No statement failed: failedStatements is empty.',
      ...failed.flatMap(failedPrompt),
    );
  }
  return { prompt: lines.join('\n'), inputs: run ? [ddlRunFile(sub.id)] : [] };
}

/** Ex1's part of the AI review: the brief and the staff's solution as references, and how the DDL ran. */
export const review: ReviewSpec = {
  references: {
    'brief.pdf': path.join(materialDir('ex1'), 'מטלה 1- סיפור מסגרת והנחיות (1).pdf'),
    'schema.sql': path.join(materialDir('ex1'), 'reference', 'schema.sql'),
  },
  context: reviewContext,
};
