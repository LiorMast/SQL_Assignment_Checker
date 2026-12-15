// What a SQL-query exercise (Ex2, Ex3, …) declares; the kit in grader/queries/ does the rest.
import type { Construct } from './constructs';

/** One answer the brief asks for: a question, or a part of one (Q1's א/ב/ג). */
export interface QueryQuestion {
  /** The answer key in extract.json and queries.sql: 'q2', 'q1a'. */
  key: string;
  /** The section (exercises/<ex>/sections.ts) whose points it counts towards. */
  section: string;
  /** How the grader and the AI see it: 'שאלה 1א'. */
  title: string;
  /** Constructs the answer must use (Q5: outer joins only); a missing one is flagged. */
  requires?: Construct[];
}

export interface QueryExercise {
  ex: string;
  questions: QueryQuestion[];
  /** Constructs no answer may use. */
  forbid: Construct[];
  /** Under ROOT: the brief and the staff's solution document (the AI reads them), the schema the queries run on (the
   *  solution of the exercise it builds on), the test data, and the staff's queries, corrected, with their accepted
   *  variants (grader/queries/reference.ts). */
  files: { brief: string; solution: string; schema: string; data: string; queries: string };
}

/** Section → its questions' answer keys: the parts of the document the extract maps to pages (ExerciseInfo.sectionParts). */
export const sectionParts = (questions: QueryQuestion[]): Record<string, string[]> =>
  Object.fromEntries([...new Set(questions.map((q) => q.section))].map((s) => [s, questions.filter((q) => q.section === s).map((q) => q.key)]));
