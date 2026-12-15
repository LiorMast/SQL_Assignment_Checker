// No imports: the exercises' pipelines build their review schemas from this while grader/ai/review.ts, which imports
// them, is still loading.

/** How the review explains a statement that failed on SQL Server; only 'student-error' may cost points. */
export const FAILURE_CAUSES = ['student-error', 'pdf-artifact', 'other-dialect'] as const;
export type FailureCause = (typeof FAILURE_CAUSES)[number];

/** As the grades tab shows them; a query exercise adds its own causes. */
export const CAUSE_NAMES: Record<string, string> = { 'student-error': 'שגיאת הסטודנט', 'pdf-artifact': 'פגם בהעתקה מה-PDF', 'other-dialect': 'תחביר של מערכת אחרת' };
