// What GET /api/exercises/:ex/submissions/:id returns, shared by the server and the grades tab (types only).
import type { SubmissionSql } from '../../exercises/pipelines';
import type { Member } from '../../grader/types';

export type { SubmissionSql };

export interface SubmissionDetails {
  members: Member[];
  /** The procedure notes that apply (late, not a PDF…), as the comments table words them. */
  notes: string[];
  /** The student's own files, relative to the work folder (`files/…`). */
  files: string[];
  /** main.pdf exists in the work folder. */
  pdf: boolean;
  /** File names under `images/` (the ERD and other pictures of the PDF). */
  images: string[];
  pages: { page: number; source: 'text' | 'ocr' }[];
  /** Only for an exercise that runs SQL and has a result of it. */
  sql?: SubmissionSql;
}
