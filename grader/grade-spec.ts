import { test } from './fixtures';
import type { Grader } from './grader';
import { loadManifest } from './manifest';
import { PROCEDURE_C } from './procedure-comments';
import type { Submission } from './types';

/**
 * Generates one test per submission in the manifest (written by `prepare`).
 * Every exercise's grade.spec.ts is just `defineGradeSpec('exN', gradeExN)`.
 * Procedure notes (Submission.notes, keys of PROCEDURE_C) become 0-point comments plus a review reason;
 * free-text `reviews` become review reasons. A submission with `error` is not graded.
 */
export function defineGradeSpec(exercise: string, gradeExercise: (s: Submission, g: Grader) => Promise<void>) {
  for (const submission of loadManifest(exercise)) {
    test.describe(() => {
      test.use({ submission });
      const details = { annotation: { type: 'student', description: submission.id } };

      test(submission.id, details, async ({ g }) => {
        if (submission.error) {
          g.review(submission.error, { fatal: true });
          g.complete();
          return;
        }
        for (const key of submission.notes ?? []) {
          const comment = PROCEDURE_C[key as keyof typeof PROCEDURE_C];
          if (!comment) {
            g.review(`הערת נוהל לא מוכרת: ${key}`);
            continue;
          }
          g.flag(comment);
          g.review(comment.text);
        }
        for (const reason of submission.reviews ?? []) g.review(reason);
        await gradeExercise(submission, g);
        g.complete();
      });
    });
  }
}
