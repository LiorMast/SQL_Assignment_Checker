import type { QueryExercise } from '../../grader/queries/types';

/** Ex2 ("Track The Move" queries, updated Dec 8: Q6 and Q7 removed): five questions on Ex1's schema, Q1 in three parts. */
export const EX2: QueryExercise = {
  ex: 'ex2',
  questions: [
    { key: 'q1a', section: 'q1', title: 'שאלה 1א' },
    { key: 'q1b', section: 'q1', title: 'שאלה 1ב' },
    { key: 'q1c', section: 'q1', title: 'שאלה 1ג' },
    { key: 'q2', section: 'q2', title: 'שאלה 2' },
    { key: 'q3', section: 'q3', title: 'שאלה 3' },
    { key: 'q4', section: 'q4', title: 'שאלה 4' },
    // "פתרו את השאילתה באמצעות שימוש בצירופים חיצוניים".
    { key: 'q5', section: 'q5', title: 'שאלה 5', requires: ['outer-join'] },
  ],
  // "את השאילתות הבאות יש לכתוב ללא שימוש בתצפיות (views) או בטבלאות זמניות".
  forbid: ['view', 'temp-table'],
  files: {
    brief: 'exercises/ex2/מטלה 2.pdf',
    solution: 'exercises/ex2/פתרון מטלה 2.doc',
    schema: 'exercises/ex1/reference/schema.sql',
    data: 'exercises/ex2/reference/data.sql',
    queries: 'exercises/ex2/reference/queries.sql',
  },
};
