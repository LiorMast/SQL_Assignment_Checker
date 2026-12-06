import fs from 'node:fs';
import path from 'node:path';
import { loadExtract, readSql } from '../grader/ai/extract';
import { writeFileAtomic } from '../grader/files';
import { firstLine } from '../grader/grader';
import { workDir } from '../grader/paths';
import { dialectFallback } from '../grader/sql/dialects';
import { runInSandbox } from '../grader/sql/sandbox';
import { splitStatements } from '../grader/sql/split';
import type { Submission } from '../grader/types';
import type { DdlRun } from './ex1/ddl-checks';

/** The stages an exercise runs before Playwright grades it (after prepare, extract and members). */
export interface ExercisePipeline {
  /** Runs the submission's SQL on SQL Server and writes the result into its work folder. */
  runSql(sub: Submission): Promise<void>;
}

/** .work/ex1/<id>/ddl-run.json */
export interface DdlRunFile extends Omit<DdlRun, 'classification'> {
  /** USE / CREATE | DROP DATABASE statements dropped before the run (the sandbox is the database). */
  removed: string[];
  /** SQL Server itself failed (unreachable, connection lost): the statements did not run. */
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
 * Statements that fail with a syntax error are tried as other dialects. A failure of SQL Server itself is written
 * to ddl-run.json as `error` plus a review reason, so grading never deducts for it.
 */
async function runEx1Sql(sub: Submission): Promise<void> {
  const dir = path.join(workDir('ex1'), sub.id);
  const extract = loadExtract('ex1', sub.id);
  const sqlSource = extract?.sqlSource.ddl;
  const sql = sqlSource === 'file' && extract?.sqlFile ? readSql(path.join(dir, extract.sqlFile)) : (extract?.answers.find((a) => a.key === 'ddl')?.sql ?? '');
  const { statements, removed } = splitStatements(sql);
  let out: DdlRunFile = { sqlSource, removed, statements: [], catalog: { tables: [] } };
  if (statements.length) {
    try {
      const { runs, catalog } = await runInSandbox(`s_ex1_${sub.id.toLowerCase().replace(/[^a-z0-9_]/g, '_')}`, statements, { fallback: dialectFallback });
      out = { ...out, statements: runs, catalog };
    } catch (error) {
      const message = firstLine(error);
      out = { ...out, error: message, reviews: [`הרצת ה-DDL ב-SQL Server נכשלה (${message}) – יש לבדוק ידנית`] };
    }
  }
  writeFileAtomic(ddlRunFile(sub.id), JSON.stringify(out, null, 2));
  const failed = out.statements.filter((s) => !s.ok).length;
  console.log(`sql ${sub.id}: ${out.error ? `SQL Server failed – ${out.error}` : `${statements.length} statement(s), ${failed} failed`}`);
}

export const pipelines: Record<string, ExercisePipeline> = {
  ex1: { runSql: runEx1Sql },
};
