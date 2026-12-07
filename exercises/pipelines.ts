import type { ReviewSpec } from '../grader/ai/review';
import type { Submission } from '../grader/types';
import { review as ex1Review, runSql as runEx1Sql } from './ex1/pipeline';

/** The stages an exercise runs before Playwright grades it (after prepare, extract and members). */
export interface ExercisePipeline {
  /** Runs the submission's SQL on SQL Server and writes the result into its work folder. Never throws: a failure is
   *  written there as a review reason. */
  runSql(sub: Submission): Promise<void>;
  /** The exercise's part of the AI review (grader/ai/review.ts). */
  review: ReviewSpec;
}

/** Every exercise's pipeline, by exercise key. */
export const pipelines: Record<string, ExercisePipeline> = {
  ex1: { runSql: runEx1Sql, review: ex1Review },
};
