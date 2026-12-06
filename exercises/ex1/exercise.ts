import type { Grader } from '../../grader/grader';
import type { Submission } from '../../grader/types';
import { C } from './comments';

/**
 * Grades one Ex1 submission. STUB until Task 10: it only flags the comment named by GRADER_TEST_STUB_FLAG
 * (used by the runner self-test).
 */
export async function gradeEx1(_s: Submission, g: Grader): Promise<void> {
  const key = process.env.GRADER_TEST_STUB_FLAG as keyof typeof C | undefined;
  if (key && C[key]) g.flag(C[key]);
}
