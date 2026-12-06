import type { Submission } from '../grader/types';
import { runSql as runEx1Sql } from './ex1/pipeline';

/** The stages an exercise runs before Playwright grades it (after prepare, extract and members). */
export interface ExercisePipeline {
  /** Runs the submission's SQL on SQL Server and writes the result into its work folder. */
  runSql(sub: Submission): Promise<void>;
}

/** Every exercise's pipeline, by exercise key. */
export const pipelines: Record<string, ExercisePipeline> = {
  ex1: { runSql: runEx1Sql },
};
