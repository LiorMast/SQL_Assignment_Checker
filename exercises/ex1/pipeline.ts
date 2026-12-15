import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { loadExtract, readSql, SQL_SOURCE_NAMES, type ExtractSpec } from '../../grader/ai/extract';
import type { FactsSpec } from '../../grader/ai/facts';
import { CAUSE_NAMES, FAILURE_CAUSES } from '../../grader/ai/failure-causes';
import { loadReview, readSameInputs, type ReviewFile, type ReviewSpec } from '../../grader/ai/review';
import { writeFileAtomic } from '../../grader/files';
import { firstLine } from '../../grader/grader';
import { materialDir, workDir } from '../../grader/paths';
import { DIALECT_NAMES, dialectFallback } from '../../grader/sql/dialects';
import { runInSandbox, type SandboxRun } from '../../grader/sql/sandbox';
import { isDml, splitStatements } from '../../grader/sql/split';
import type { Submission } from '../../grader/types';
import { mapTables, type DdlRun } from './ddl-checks';
import type { SubmissionSql } from '../pipelines';
import { model, type Rule } from './reference/model';

/** Ex1's extract: the parts of the document, the DDL, and the number of constraints listed. */
export const extract: ExtractSpec = { parts: ['assumptions', 'erd', 'constraints', 'tables', 'ddl'], answers: ['ddl'], constraints: true };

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
    // The extract lists them only for the AI's copy, which is what runs unless an attached file does. OCR'd text the AI
    // didn't copy was checked against nothing: none of it is the student's text for sure.
    const unverified = sqlSource === 'ocr' && !extract?.ai ? statements.map((_, i) => i) : extract?.unverified?.ddl;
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

/** What the automatic DDL checks already decide (reference/model.ts), so that the AI never suggests a comment for it. */
function autoChecksPrompt(): string[] {
  const title = (name: string) => model.entities.find((e) => e.name === name)?.title ?? name;
  const rule = (r: Rule) =>
    r.kind === 'enum'
      ? `${title(r.entity)}: ${r.title} (a list of values)`
      : r.kind === 'range'
        ? `${title(r.entity)}: ${r.title} (${r.min}–${r.max})`
        : r.kind === 'compare'
          ? `${title(r.entity)}: ${r.title}`
          : `${title(r.entity)}: IDENTITY`;
  return [
    '## Checked automatically in the DDL: never suggest DDL_MISSING_CONSTRAINT for these',
    `- A table for each of: ${model.entities.map((e) => e.title).join(', ')}; a primary key on every table.`,
    `- Foreign keys: ${model.relationships.map((r) => `${title(r.child)} → ${title(r.parent)}`).join(', ')}.`,
    ...model.rules.map((r) => `- ${rule(r)}.`),
    '',
  ];
}

/** What the AI review is told about the DDL run: what the automatic checks decide, the tables it created, the entities
 *  no table name matched (the keys of its table map) and each failed statement with its error. */
function reviewContext(sub: Submission): { prompt: string; inputs: string[] } {
  const run = loadDdlRun(sub.id);
  const lines = [...autoChecksPrompt(), '## The DDL as it ran on SQL Server'];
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

/** The brief and the staff's solution (its document, converted to PDF, and its schema). */
const REFERENCE_SOURCES: Record<string, string> = {
  'brief.pdf': path.join(materialDir('ex1'), 'מטלה 1- סיפור מסגרת והנחיות (1).pdf'),
  'solution.pdf': path.join(materialDir('ex1'), 'פתרון מטלה 1.doc'),
  'schema.sql': path.join(materialDir('ex1'), 'reference', 'schema.sql'),
};

/** What an Ex1 fact can be about. */
export const EX1_FACT_KINDS = [
  'entity',
  'attribute',
  'relationship',
  'cardinality',
  'isa',
  'weak-entity',
  'relationship-attribute',
  'key',
  'table',
  'foreign-key',
  'constraint',
] as const;

/** Ex1's fact sheet is built from the brief and the staff's solution. */
export const facts: FactsSpec = { sources: REFERENCE_SOURCES, kinds: EX1_FACT_KINDS };

/** Ex1's own fields of the review's answer: the table of each entity no name matched, and why each failed statement failed. */
const REVIEW_FIELDS = {
  /** Entity → the student's table for it, for the entities no table name matched. */
  tableMap: z.record(z.string(), z.string()),
  failedStatements: z.array(z.object({ index: z.number().int(), cause: z.enum(FAILURE_CAUSES), note: z.string() })),
};
export type Ex1Review = ReviewFile<z.infer<z.ZodObject<typeof REVIEW_FIELDS>>>;
export const loadEx1Review = (id: string): Ex1Review | undefined => loadReview('ex1', id);

/** Ex1's part of the AI review: the fact sheet, the brief and the staff's solution as references, and how the DDL ran.
 *  (facts.json's path is spelled out here: grader/ai/facts.ts imports the pipelines, so its helper isn't loaded yet.) */
export const review: ReviewSpec = {
  references: { 'facts.json': path.join(materialDir('ex1'), 'reference', 'facts.json'), ...REFERENCE_SOURCES },
  context: reviewContext,
  schema: REVIEW_FIELDS,
};

/** Whether the AI review classified the statements of the ddl-run.json there is now: its indexes are those of that run's
 *  statements, so another run's get no classification (fromReview in exercise.ts, and the cause the grades tab shows). */
export const readsThisRun = (id: string, review: { inputs?: Record<string, string> }): boolean => readSameInputs(review, [ddlRunFile(id)]);

/** How the DDL ran (ddl-run.json), with the AI's cause per failed statement when its review is of this run. */
export function submissionSql(id: string): SubmissionSql | undefined {
  const run = loadDdlRun(id);
  if (!run) return undefined;
  const review = loadEx1Review(id);
  const causes = new Map(review?.ai && readsThisRun(id, review) ? review.failedStatements.map((f) => [f.index, `${CAUSE_NAMES[f.cause] ?? f.cause}${f.note ? `: ${f.note}` : ''}`]) : []);
  return {
    source: (run.sqlSource && SQL_SOURCE_NAMES[run.sqlSource]) ?? '',
    removed: run.removed ?? [],
    ...(run.error ? { error: run.error } : {}),
    statements: run.statements.map((s) => ({
      index: s.index,
      sql: s.sql,
      ok: s.ok,
      ...(s.error ? { error: `${s.error.number}: ${s.error.message}` } : {}),
      ...(s.dialect ? { dialect: DIALECT_NAMES[s.dialect] ?? s.dialect } : {}),
      ...(s.transpiled ? { transpiled: s.transpiled } : {}),
      ...(s.retried ? { retried: true } : {}),
      ...(s.timedOut ? { timedOut: true } : {}),
      ...(causes.has(s.index) ? { cause: causes.get(s.index) } : {}),
      ...(run.unverified?.includes(s.index) ? { unverified: true } : {}),
      ...(!s.ok && isDml(s.sql) ? { uncounted: true } : {}),
    })),
  };
}
