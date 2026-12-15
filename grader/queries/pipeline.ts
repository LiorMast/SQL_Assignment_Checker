// A query exercise's pipeline (exercises/pipelines.ts), built from its spec: the extract asks for one answer per
// question and the student's names, run.ts runs them next to the staff's queries, and the AI review sees each
// answer's run and how its result differs.
import path from 'node:path';
import { z } from 'zod';
import type { ExercisePipeline, SubmissionSql } from '../../exercises/pipelines';
import { loadExtract, SQL_SOURCE_NAMES } from '../ai/extract';
import { CAUSE_NAMES, FAILURE_CAUSES } from '../ai/failure-causes';
import { loadReview, readSameInputs, type ReviewFile } from '../ai/review';
import { materialDir, ROOT } from '../paths';
import { DIALECT_NAMES } from '../sql/dialects';
import { MAX_ROWS } from '../sql/sandbox';
import type { Submission } from '../types';
import type { Diff } from './compare';
import { constructsIn } from './constructs';
import type { Rename } from './names';
import { loadQueryRun, queryRunFile, runQueries, type AnswerRun } from './run';
import type { QueryExercise } from './types';

/** Why an answer failed: the causes of every exercise, and a name the reference schema lacks (the student's own schema
 *  had it, such as a fleet name), which costs nothing. */
export const QUERY_FAILURE_CAUSES = [...FAILURE_CAUSES, 'schema-name'] as const;
export type QueryFailureCause = (typeof QUERY_FAILURE_CAUSES)[number];
export const QUERY_CAUSE_NAMES: Record<string, string> = { ...CAUSE_NAMES, 'schema-name': 'שם שאינו בסכמת הייחוס' };

/** The review's own field: why each answer that failed failed. */
const REVIEW_FIELDS = {
  failedQueries: z.array(z.object({ key: z.string(), cause: z.enum(QUERY_FAILURE_CAUSES), note: z.string() })),
};
export type QueryReview = ReviewFile<{ failedQueries: { key: string; cause: QueryFailureCause; note: string }[] }>;
export const loadQueryReview = (ex: string, id: string): QueryReview | undefined => loadReview(ex, id);
/** Whether the review classified the answers of the query-run.json there is now (another run's failures may differ). */
export const reviewedThisRun = (ex: string, id: string, review: { inputs?: Record<string, string> }): boolean => readSameInputs(review, [queryRunFile(ex, id)]);

/** What a query exercise's fact can be about. */
export const QUERY_FACT_KINDS = ['columns', 'tables', 'join', 'condition', 'grouping', 'distinct', 'construct'] as const;

export function queryPipeline(spec: QueryExercise): ExercisePipeline {
  const file = (f: string) => path.join(ROOT, f);
  const sources = { 'brief.pdf': file(spec.files.brief), 'solution.pdf': file(spec.files.solution), 'queries.sql': file(spec.files.queries), 'schema.sql': file(spec.files.schema) };
  const keys = spec.questions.map((q) => q.key);
  return {
    extract: { parts: keys, answers: keys, names: true, references: { 'schema.sql': sources['schema.sql'] } },
    runSql: (sub) => runQueries(spec, sub),
    review: {
      references: { 'facts.json': path.join(materialDir(spec.ex), 'reference', 'facts.json'), ...sources, 'data.sql': file(spec.files.data) },
      context: (sub) => reviewContext(spec, sub),
      schema: REVIEW_FIELDS,
    },
    facts: { sources, kinds: QUERY_FACT_KINDS },
    submissionSql: (id) => submissionSql(spec, id),
  };
}

const rows = (r: string[][]) => r.map((row) => `    (${row.join(', ')})`);

/** How a result differs from the staff's, for the AI. */
function diffPrompt(d: Diff): string[] {
  return [
    `Result: differs from the staff's query (it returns ${d.expectedRows} rows; this answer ${d.truncated ? `more than ${MAX_ROWS}` : d.actualRows}).`,
    ...(d.missingColumns.length ? [`- No column of the answer holds the values of: ${d.missingColumns.join(', ')}.`] : []),
    ...(d.extraColumns.length ? [`- Columns the staff's query doesn't return: ${d.extraColumns.join(', ')}.`] : []),
    ...(d.missingCount ? [`- ${d.missingCount} of the staff's rows are missing, e.g. (${d.columns.join(', ')}):`, ...rows(d.missingRows)] : []),
    ...(d.extraCount ? [`- ${d.extraCount} rows the staff's query doesn't return, e.g. (${d.columns.join(', ')}):`, ...rows(d.extraRows)] : []),
    ...(d.duplicates ? [`- ${d.duplicates} extra copies of rows the staff's query returns once.`] : []),
  ];
}

const renamePrompt = (r: Rename) => `${r.from} → ${r.table ? `${r.table}.` : ''}${r.to} (${r.by === 'ai' ? 'your name map' : 'closest name'})`;

function answerPrompt(a: AnswerRun): string[] {
  return [
    ...(a.renames.length ? [`Renamed before it ran (costs nothing): ${a.renames.map(renamePrompt).join(', ')}.`] : []),
    ...(a.unresolved.length ? [`Names SQL Server rejected that no reference name resolves: ${a.unresolved.join(', ')}.`] : []),
    ...(a.ok && a.dialect ? [`Ran after an automatic translation from ${DIALECT_NAMES[a.dialect] ?? a.dialect}.`] : []),
    ...(a.timedOut ? ['Stopped after 10 seconds: not classified.'] : []),
    ...(!a.ok && a.error ? [`Failed: error ${a.error.number}: ${a.error.message}`, ...(a.transpiled ? ['An automatic translation from another dialect failed too.'] : [])] : []),
    ...(a.endedTransaction ? ['It committed or rolled back the transaction it ran in.'] : []),
    ...(a.ok && a.noResult ? ['Result: no rows at all (no result set).'] : []),
    ...(a.match ? [`Result: the same rows as the staff's query${a.variantNote ? ` (an accepted variant: ${a.variantNote})` : ''}.`] : []),
    ...(!a.match && a.diff ? diffPrompt(a.diff) : []),
    ...(a.diff && !a.match && a.variantNote ? [`(Compared with the closest accepted variant: ${a.variantNote}.)`] : []),
  ];
}

/** What the review is told about the run: per question, how its answer ran and how its result compares. */
function reviewContext(spec: QueryExercise, sub: Submission): { prompt: string; inputs: string[] } {
  const run = loadQueryRun(spec.ex, sub.id);
  const lines = [
    "## The answers as they ran on SQL Server, on our test data (data.sql), next to the staff's queries (queries.sql)",
    'Rows are compared as a multiset; columns are matched by their values, so their names and order are free.',
  ];
  if (!run || run.error) {
    lines.push('The answers did not run. Leave failedQueries empty.');
    return { prompt: lines.join('\n'), inputs: run ? [queryRunFile(spec.ex, sub.id)] : [] };
  }
  for (const q of spec.questions) {
    const a = run.answers.find((x) => x.key === q.key);
    lines.push('', `### ${q.key} (${q.title})`);
    if (!a) lines.push('No answer was found.');
    else lines.push('```sql', a.sql, '```', `Constructs: ${constructsIn(a.sql).join(', ') || '(none)'}.`, ...answerPrompt(a));
  }
  const failed = run.answers.filter((a) => !a.ok && !a.timedOut).map((a) => a.key);
  lines.push('', failed.length ? `Answers that failed; classify each one in failedQueries: ${failed.join(', ')}.` : 'No answer failed: failedQueries is empty.');
  return { prompt: lines.join('\n'), inputs: [queryRunFile(spec.ex, sub.id)] };
}

const renameLabel = (r: Rename) => `${r.from} → ${r.table ? `${r.table}.` : ''}${r.to} (${r.by === 'ai' ? 'מיפוי השמות של ה-AI' : 'השם הקרוב בסכמה'})`;

/** The result against the staff's query, for the grader (Hebrew). */
function resultLabel(a: AnswerRun): string | undefined {
  if (a.match) return `תואם לפתרון${a.variantNote ? ` (חלופה מקובלת: ${a.variantNote})` : ''}`;
  if (a.ok && a.noResult) return 'לא החזירה תוצאה';
  const d = a.diff;
  if (!d) return undefined;
  const parts = [
    ...(d.missingColumns.length ? [`עמודות חסרות: ${d.missingColumns.join(', ')}`] : []),
    ...(d.missingCount ? [`שורות חסרות: ${d.missingCount} מתוך ${d.expectedRows}`] : []),
    ...(d.extraCount ? [`שורות מיותרות: ${d.extraCount}`] : []),
    ...(d.duplicates ? [`שורות כפולות: ${d.duplicates}`] : []),
    ...(d.truncated ? [`יותר מ-${MAX_ROWS} שורות`] : []),
  ];
  return `שונה מהפתרון – ${parts.join(', ')}`;
}

/** The run per question for the grades tab, with the review's cause for a failed answer when it reviewed this run. */
function submissionSql(spec: QueryExercise, id: string): SubmissionSql | undefined {
  const run = loadQueryRun(spec.ex, id);
  if (!run) return undefined;
  const extract = loadExtract(spec.ex, id);
  const review = loadQueryReview(spec.ex, id);
  const causes = new Map(
    review?.ai && reviewedThisRun(spec.ex, id, review) ? review.failedQueries.map((f) => [f.key, `${QUERY_CAUSE_NAMES[f.cause] ?? f.cause}${f.note ? `: ${f.note}` : ''}`]) : [],
  );
  const sources = [...new Set(run.answers.map((a) => extract?.sqlSource[a.key]).filter((s) => !!s))];
  return {
    source: sources.map((s) => SQL_SOURCE_NAMES[s]).join(', '),
    removed: run.answers.flatMap((a) => a.removed),
    ...(run.error && { error: run.error }),
    statements: spec.questions.flatMap((q, index) => {
      const a = run.answers.find((x) => x.key === q.key);
      if (!a) return [];
      const result = resultLabel(a);
      return [
        {
          index,
          label: q.title,
          sql: a.sql,
          ok: a.ok,
          ...(a.error && { error: `${a.error.number}: ${a.error.message}` }),
          ...(a.dialect && { dialect: DIALECT_NAMES[a.dialect] ?? a.dialect }),
          ...(a.transpiled && { transpiled: a.transpiled }),
          ...(a.timedOut && { timedOut: true }),
          ...(causes.has(q.key) && { cause: causes.get(q.key) }),
          ...(a.unverified && { unverified: true }),
          ...(a.renames.length && { renames: a.renames.map(renameLabel) }),
          ...(result && { result }),
          ...(a.diff && !a.match && { rows: { columns: a.diff.columns, missing: a.diff.missingRows, extra: a.diff.extraRows } }),
        },
      ];
    }),
  };
}
