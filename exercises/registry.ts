import type { Comment } from '../grader/comments';
import { PROCEDURE_C } from '../grader/procedure-comments';
import { COMMENTS_VERSION as ex1Version, C as ex1 } from './ex1/comments';
import { SECTIONS as ex1Sections } from './ex1/sections';
import { sectionParts } from '../grader/queries/types';
import { COMMENTS_VERSION as ex2Version, C as ex2 } from './ex2/comments';
import { EX2 } from './ex2/exercise';
import { SECTIONS as ex2Sections } from './ex2/sections';

export interface ExerciseInfo {
  /** The exercise's folder name and command-line name, e.g. ex1. */
  key: string;
  title: string;
  /** Sheet name and grade column header, as in the course's grades workbook. */
  sheetName: string;
  gradeHeader: string;
  comments: Record<string, Comment>;
  /** Version of the comments table (exercises/<ex>/comments/vN.ts), shown in grades.xlsx and summary.html. */
  commentsVersion: number;
  sections: Record<string, { title: string; points: number }>;
  /** Section → the parts of the document the extract finds (sections[].kind) that it grades: an automatic comment of
   *  the section is pinned on their pages. */
  sectionParts?: Record<string, string[]>;
}

/** Adds the submission-procedure comments (101+), which apply to every exercise. */
const defineExercise = (key: string, info: Omit<ExerciseInfo, 'key'>): ExerciseInfo => ({ key, ...info, comments: { ...info.comments, ...PROCEDURE_C } });

/** Every gradable exercise. Each one also needs a project in playwright.config.ts. */
export const exercises: Record<string, ExerciseInfo> = {
  ex1: defineExercise('ex1', {
    title: 'מטלה 1 – ERD, נרמול ו-DDL (Track The Move)',
    sheetName: 'ציוני מטלה 1',
    gradeHeader: 'ציון מטלה 1',
    comments: ex1,
    commentsVersion: ex1Version,
    sections: ex1Sections,
    sectionParts: { erd: ['erd'], nf: ['tables'], constraints: ['constraints'], ddl: ['ddl'] },
  }),
  ex2: defineExercise('ex2', {
    title: 'מטלה 2 – שאילתות SQL (Track The Move)',
    sheetName: 'ציוני מטלה 2',
    gradeHeader: 'ציון מטלה 2',
    comments: ex2,
    commentsVersion: ex2Version,
    sections: ex2Sections,
    sectionParts: sectionParts(EX2.questions),
  }),
};
