import type { FactsSpec } from '../grader/ai/facts';
import type { ReviewSpec } from '../grader/ai/review';
import type { Submission } from '../grader/types';
import { facts as ex1Facts, review as ex1Review, runSql as runEx1Sql, submissionSql as ex1SubmissionSql } from './ex1/pipeline';

/** How a submission's SQL ran, as the grades tab shows it. Text for the grader (Hebrew), nothing else to interpret. */
export interface SubmissionSql {
  /** Where the SQL came from (a label). */
  source: string;
  /** Statements dropped before the run (USE, CREATE / DROP DATABASE). */
  removed: string[];
  /** The whole run failed (the statements did not run). */
  error?: string;
  statements: {
    index: number;
    sql: string;
    ok: boolean;
    error?: string;
    /** The other SQL dialect the statement was written in (shown as a retry only when `ok`). */
    dialect?: string;
    /** The T-SQL translated from that dialect. */
    transpiled?: string;
    retried?: boolean;
    timedOut?: boolean;
    /** Why the AI review says the statement failed; only from a review of this very run. */
    cause?: string;
    /** Not found verbatim in the PDF text. */
    unverified?: boolean;
    /** A failed data statement (INSERT, UPDATE…): costs nothing. */
    uncounted?: boolean;
  }[];
}

/** The stages an exercise runs before Playwright grades it (after prepare, extract and members). */
export interface ExercisePipeline {
  /** Runs the submission's SQL on SQL Server and writes the result into its work folder. Never throws: a failure is
   *  written there as a review reason. */
  runSql(sub: Submission): Promise<void>;
  /** The exercise's part of the AI review (grader/ai/review.ts). */
  review: ReviewSpec;
  /** What the exercise's fact sheet is built from (grader/ai/facts.ts). */
  facts?: FactsSpec;
  /** How the submission's SQL ran, for the grades tab; undefined when it did not run. */
  submissionSql?(id: string): SubmissionSql | undefined;
}

/** Every exercise's pipeline, by exercise key. */
export const pipelines: Record<string, ExercisePipeline> = {
  ex1: { runSql: runEx1Sql, review: ex1Review, facts: ex1Facts, submissionSql: ex1SubmissionSql },
};
