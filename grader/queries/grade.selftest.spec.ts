import { expect, test, type TestInfo } from '@playwright/test';
import type { Extract } from '../ai/extract';
import { defineComments } from '../comments';
import { Grader } from '../grader';
import type { StudentResult } from '../types';
import { perQuestion } from './comments';
import { gradeAnswers, type QueryArtifacts } from './grade';
import type { QueryReview } from './pipeline';
import type { AnswerRun } from './run';
import type { QueryExercise } from './types';

const spec: QueryExercise = {
  ex: 'exq',
  questions: [
    { key: 'q1a', section: 'q1', title: 'שאלה 1א' },
    { key: 'q1b', section: 'q1', title: 'שאלה 1ב' },
    { key: 'q2', section: 'q2', title: 'שאלה 2' },
    { key: 'q5', section: 'q5', title: 'שאלה 5', requires: ['outer-join'] },
  ],
  forbid: ['view', 'temp-table'],
  files: { brief: '', solution: '', schema: '', data: '', queries: '' },
};
const SECTIONS = { q1: { title: 'שאלה 1', points: 20 }, q2: { title: 'שאלה 2', points: 20 }, q5: { title: 'שאלה 5', points: 20 } };
const C = defineComments(
  {
    ...perQuestion(spec.questions, SECTIONS, {
      MISSING: { text: 'לא הוגשה תשובה', points: 'question', by: 'auto' },
      ERROR: { text: 'השאילתה אינה רצה', points: 5, by: 'auto' },
      FORBIDDEN: { text: 'שימוש ב-VIEW או בטבלה זמנית', points: 5, by: 'auto' },
      LOGIC: { text: 'שגיאה בלוגיקה', points: 10, by: 'ai' },
    }),
    Q5_NO_OUTER_JOIN: { text: 'שאלה 5 – ללא OUTER JOIN', points: 10, section: 'q5', by: 'auto' },
    OTHER_DIALECT: { text: 'תחביר של מערכת אחרת', points: 0, by: 'auto' },
    OCR_SOURCE: { text: 'הוגש כתמונה', points: 0, by: 'auto' },
  },
  1,
  SECTIONS,
);

const LEFT = 'SELECT * FROM A LEFT JOIN B ON A.x = B.x';
const answer = (key: string, sql: string, over: Partial<AnswerRun> = {}): AnswerRun => ({ key, sql, ran: sql, renames: [], unresolved: [], removed: [], ok: true, match: true, ...over });
const failed = (key: string, sql = 'SELECT nope', over: Partial<AnswerRun> = {}) => answer(key, sql, { ok: false, match: false, error: { number: 207, message: "Invalid column name 'nope'." }, ...over });
const extractOf = (answers: AnswerRun[], over: Partial<Extract> = {}): Extract => ({
  submitters: [],
  approval: { found: false },
  sections: [],
  answers: answers.map((a) => ({ key: a.key, sql: a.sql, page: 1 })),
  ai: true,
  verified: Object.fromEntries(answers.map((a) => [a.key, !a.unverified])),
  sqlSource: Object.fromEntries(answers.map((a) => [a.key, 'ai' as const])),
  ...over,
});
const reviewOf = (failedQueries: { key: string; cause: string; note: string }[] = [], over: object = {}): QueryReview =>
  ({ ai: true, suggestions: [], checklist: [], reviewNotes: [], failedQueries, ...over }) as QueryReview;

/** Grades the answers (an extract of exactly them, their run, and the review) unless `over` replaces a part. */
async function grade(info: TestInfo, answers: AnswerRun[], over: Partial<QueryArtifacts> = {}): Promise<StudentResult> {
  const g = new Grader(info, { softAssert: false });
  await gradeAnswers(spec, C, { extract: extractOf(answers), run: { answers, missing: [], reviews: [] }, review: reviewOf(), reviewedThisRun: true, ...over }, g);
  return g.result({ id: 'x', source: 'x' });
}
const flags = (r: StudentResult) => r.flags.map((f) => `${f.key}:${f.points}`).sort();
const all = (q5 = LEFT) => [answer('q1a', 'SELECT 1'), answer('q1b', 'SELECT 2'), answer('q2', 'SELECT 3'), answer('q5', q5)];

test('a correct submission costs nothing and asks for no review', async ({}, info) => {
  const r = await grade(info, all());
  expect(flags(r)).toEqual([]);
  expect(r.review).toEqual([]);
});

test('an unanswered question costs its points and a part its share; without the AI extract it is left to the grader', async ({}, info) => {
  const some = [answer('q1b', 'SELECT 2'), answer('q5', LEFT)];
  expect(flags(await grade(info, some))).toEqual(['Q1_MISSING:10', 'Q2_MISSING:20']);

  const r = await grade(info, some, { extract: extractOf(some, { ai: false }) });
  expect(flags(r)).toEqual([]);
  expect(r.review).toContain('לא נמצאה תשובה לשאלה 1א, שאלה 2 והחילוץ נעשה ללא AI (ייתכן שהתשובה מופיעה כתמונה) – יש לבדוק ידנית');
});

test("a failed answer is deducted only as the student's own error in their own text", async ({}, info) => {
  const answers = [failed('q1a'), failed('q1b', 'SELECT nope', { unverified: true }), failed('q2', 'SELECT FleetName FROM tblFleet', { unresolved: ['FleetName'] }), failed('q5', LEFT)];
  const r = await grade(info, answers, {
    review: reviewOf([
      { key: 'q1a', cause: 'student-error', note: 'עמודה שאינה קיימת' },
      { key: 'q1b', cause: 'student-error', note: 'x' },
      { key: 'q2', cause: 'schema-name', note: 'שם צי אינו קיים בסכמה' },
      { key: 'q5', cause: 'pdf-artifact', note: 'שבירת שורה' },
    ]),
  });
  expect(flags(r)).toEqual(['Q1_ERROR:5']);
  expect(r.flags[0].detail).toBe('שאלה 1א: עמודה שאינה קיימת');
  expect(r.review).toContain(
    'שאילתות שנכשלו ב-SQL Server ולא ירדו עליהן נקודות – יש לבדוק ידנית: שאלה 1ב (הטקסט לא אומת מול ה-PDF), שאלה 2 (שם שאינו בסכמת הייחוס: FleetName), שאלה 5 (פגם בהעתקה מה-PDF)',
  );
});

test('every part of a question that failed by the student counts', async ({}, info) => {
  const answers = [failed('q1a'), failed('q1b'), answer('q2', 'SELECT 3'), answer('q5', LEFT)];
  const errors = reviewOf(['q1a', 'q1b'].map((key) => ({ key, cause: 'student-error', note: '' })));
  expect(flags(await grade(info, answers, { review: errors }))).toEqual(['Q1_ERROR:10']);
});

test('a timed-out answer, or one no current review classified, is left to the grader', async ({}, info) => {
  const answers = [answer('q1a', 'SELECT 1'), answer('q1b', 'SELECT 2'), failed('q2', 'SELECT 3', { error: undefined, timedOut: true }), failed('q5', LEFT)];
  const r = await grade(info, answers, { review: reviewOf([{ key: 'q5', cause: 'student-error', note: '' }]), reviewedThisRun: false });
  expect(flags(r)).toEqual([]);
  expect(r.review).toContain('שאילתות שלא הסתיימו תוך 10 שניות ונעצרו (לא ירדו נקודות): שאלה 2');
  expect(r.review).toContain('שאילתות שנכשלו ב-SQL Server ולא ירדו עליהן נקודות – יש לבדוק ידנית: שאלה 5 (ללא סיווג AI)');
  expect(r.review.some((x) => x.startsWith('סקירת ה-AI נעשתה על הרצת שאילתות אחרת'))).toBe(true);
});

test("forbidden and required constructs are flagged on the student's own text only", async ({}, info) => {
  const view = 'CREATE VIEW V AS SELECT 3 AS x\nGO\nSELECT * FROM V';
  expect(flags(await grade(info, all('SELECT * FROM A JOIN B ON A.x = B.x').map((a) => (a.key === 'q2' ? answer('q2', view) : a))))).toEqual([
    'Q2_FORBIDDEN:5',
    'Q5_NO_OUTER_JOIN:10',
  ]);
  // A set operator instead of the outer join is still no outer join.
  expect(flags(await grade(info, all('SELECT x FROM A EXCEPT SELECT x FROM B')))).toEqual(['Q5_NO_OUTER_JOIN:10']);

  const unsure = [answer('q1a', 'SELECT * INTO #t FROM A', { unverified: true }), answer('q1b', 'SELECT 2'), answer('q2', 'SELECT 3'), answer('q5', 'SELECT 1', { unverified: true })];
  const r = await grade(info, unsure);
  expect(flags(r)).toEqual([]);
  expect(r.review).toContain('מבנים שלא אומתו מול טקסט ה-PDF (לא ירדו נקודות) – יש לבדוק ידנית: שאלה 1א: טבלה זמנית, שאלה 5: ללא צירוף חיצוני (LEFT/RIGHT/FULL JOIN)');
});

test("another dialect and OCR'd text are 0-point notes, and OCR'd text never costs points", async ({}, info) => {
  const answers = [answer('q1a', 'SELECT 1'), answer('q1b', 'SELECT 2'), answer('q2', 'SELECT 3 LIMIT 1', { dialect: 'mysql' }), failed('q5', 'SELECT * FROM A JOIN B')];
  const extract = extractOf(answers, { sqlSource: { q1a: 'ai', q1b: 'ai', q2: 'ai', q5: 'ocr' } });
  const r = await grade(info, answers, { extract, review: reviewOf([{ key: 'q5', cause: 'student-error', note: '' }]) });
  expect(flags(r)).toEqual(['OCR_SOURCE:0', 'OTHER_DIALECT:0']);
  expect(r.flags.find((f) => f.key === 'OTHER_DIALECT')?.detail).toBe('שאלה 2: MySQL');
  expect(r.review).toContain('תשובות שחולצו מתמונה (OCR) – יש לבדוק ידנית את הרצתן ואת תוצאותיהן: שאלה 5');
});

test("the review's suggestions cost nothing; an answer that ended its transaction and a run that failed are left to the grader", async ({}, info) => {
  const place = { page: 1, x: 0.5, y: 0.5, detail: 'חסר תנאי', facts: [] };
  const answers = all().map((a) => (a.key === 'q2' ? { ...a, endedTransaction: true } : a));
  const r = await grade(info, answers, { review: reviewOf([], { suggestions: [{ key: 'Q2_LOGIC', detail: 'חסר תנאי', evidence: 'WHERE', reason: 'r', places: [place] }] }) });
  expect(flags(r)).toEqual([]);
  expect((r.suggestions ?? []).map((s) => s.key)).toEqual(['Q2_LOGIC']);
  expect(r.review).toContain('שאלה 2 סיימה את הטרנזקציה שבה רצה (COMMIT / ROLLBACK): התשובות שאחריה רצו אולי על נתונים שהשתנו – יש לבדוק ידנית');

  const broken = await grade(info, all(), { run: { answers: [], missing: [], reviews: ['הרצת השאילתות נכשלה (x) – יש לבדוק ידנית'], error: 'x' } });
  expect(flags(broken)).toEqual([]);
  expect(broken.review).toEqual(['הרצת השאילתות נכשלה (x) – יש לבדוק ידנית']);

  const none = await grade(info, all(), { run: undefined, review: { ai: false } });
  expect(none.review).toEqual(['השאילתות לא הורצו ב-SQL Server – יש לבדוק ידנית', 'בדיקת AI לא זמינה – יש לבדוק ידנית את נכונות השאילתות']);
});
