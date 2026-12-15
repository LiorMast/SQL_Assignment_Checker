// Grades a query exercise's submission from its artifacts: extract.json (the answers as the student wrote them),
// query-run.json (how they ran) and review.json (the AI's classification and suggestions). Deterministic deductions
// only for what the student's own text shows: no answer, an error of theirs, a forbidden or missing construct. A
// result that differs from the staff's is the AI's to suggest and the grader's to decide.
import { loadExtract, type Extract } from '../ai/extract';
import { suggestFromReview } from '../ai/review';
import type { Comment } from '../comments';
import type { Grader } from '../grader';
import { DIALECT_NAMES } from '../sql/dialects';
import type { Submission } from '../types';
import { questionComment } from './comments';
import { CONSTRUCT_NAMES, constructsIn } from './constructs';
import { loadQueryReview, QUERY_CAUSE_NAMES, reviewedThisRun, type QueryReview } from './pipeline';
import { loadQueryRun, type AnswerRun, type QueryRunFile } from './run';
import type { QueryExercise } from './types';

export interface QueryArtifacts {
  extract?: Extract;
  run?: QueryRunFile;
  review?: QueryReview;
  /** The review read this very query-run.json: its classification of the failed answers is about these runs. */
  reviewedThisRun: boolean;
}

export const QUERIES_NOT_RUN = 'השאילתות לא הורצו ב-SQL Server – יש לבדוק ידנית';
export const QUERY_REVIEW_UNAVAILABLE = 'בדיקת AI לא זמינה – יש לבדוק ידנית את נכונות השאילתות';
export const QUERY_REVIEW_OUTDATED =
  'סקירת ה-AI נעשתה על הרצת שאילתות אחרת (query-run.json השתנה מאז) – סיווג השאילתות שנכשלו לא נלקח בחשבון; יש להריץ את הסקירה מחדש או לבדוק ידנית';

/** The exercise's grading function for defineGradeSpec. */
export function gradeQueries(spec: QueryExercise, C: Record<string, Comment>) {
  return async (s: Submission, g: Grader): Promise<void> => {
    const review = loadQueryReview(spec.ex, s.id);
    const artifacts = { extract: loadExtract(spec.ex, s.id), run: loadQueryRun(spec.ex, s.id), review, reviewedThisRun: !!review?.ai && reviewedThisRun(spec.ex, s.id, review) };
    await gradeAnswers(spec, C, artifacts, g);
  };
}

export async function gradeAnswers(spec: QueryExercise, C: Record<string, Comment>, a: QueryArtifacts, g: Grader): Promise<void> {
  const { extract, run, review } = a;
  for (const reason of [...(extract?.reviews ?? []), ...(review?.reviews ?? [])]) g.review(reason);
  if (!run) g.review(QUERIES_NOT_RUN);
  for (const reason of run?.reviews ?? []) g.review(reason);
  if (review?.ai && !a.reviewedThisRun) g.review(QUERY_REVIEW_OUTDATED);

  await g.check('הרצת השאילתות ובדיקת המבנים', async () => {
    const causes = new Map(review?.ai && a.reviewedThisRun ? review.failedQueries.map((f) => [f.key, f]) : []);
    const answers = new Map((extract?.answers ?? []).filter((x) => x.sql.trim()).map((x) => [x.key, x.sql]));
    const runs = new Map((run?.answers ?? []).map((x) => [x.key, x]));
    const ocr = (key: string) => extract?.sqlSource[key] === 'ocr';
    /** The student's own text: not OCR'd, and found verbatim in the PDF text. */
    const own = (key: string) => !ocr(key) && extract?.verified[key] !== false;
    const why = (key: string, r: AnswerRun): string => {
      const c = causes.get(key);
      if (!c) return 'ללא סיווג AI';
      if (c.cause === 'student-error') return ocr(key) ? 'זוהה מתמונה (OCR)' : 'הטקסט לא אומת מול ה-PDF';
      if (c.cause === 'schema-name' && r.unresolved.length) return `${QUERY_CAUSE_NAMES[c.cause]}: ${r.unresolved.join(', ')}`;
      return QUERY_CAUSE_NAMES[c.cause] ?? c.cause;
    };
    const missingNoAi: string[] = [];
    const timedOut: string[] = [];
    const notDeducted: string[] = [];
    const unsure: string[] = [];

    for (const section of new Set(spec.questions.map((q) => q.section))) {
      const questions = spec.questions.filter((q) => q.section === section);
      const hits: Record<string, string[]> = {};
      // A question's own comment names it; one with parts names the part.
      const hit = (kind: string, title: string, detail = '') => (hits[kind] ??= []).push([questions.length > 1 ? title : '', detail].filter(Boolean).join(': '));
      for (const q of questions) {
        const sql = answers.get(q.key);
        if (sql === undefined) {
          if (extract?.ai) hit('MISSING', q.title);
          else missingNoAi.push(q.title);
          continue;
        }
        const r = runs.get(q.key);
        if (r && !r.ok && r.timedOut) timedOut.push(q.title);
        else if (r && !r.ok) {
          const c = causes.get(q.key);
          if (c?.cause === 'student-error' && own(q.key)) hit('ERROR', q.title, c.note);
          else notDeducted.push(`${q.title} (${why(q.key, r)})`);
        }
        if (r?.endedTransaction) g.review(`${q.title} סיימה את הטרנזקציה שבה רצה (COMMIT / ROLLBACK): התשובות שאחריה רצו אולי על נתונים שהשתנו – יש לבדוק ידנית`);
        const used = constructsIn(sql);
        const problems = [
          ...spec.forbid.filter((c) => used.includes(c)).map((c) => ({ kind: 'FORBIDDEN', text: CONSTRUCT_NAMES[c] })),
          ...(q.requires ?? []).filter((c) => !used.includes(c)).map((c) => ({ kind: `NO_${c}`, text: `ללא ${CONSTRUCT_NAMES[c]}` })),
        ];
        for (const p of problems) {
          if (own(q.key)) hit(p.kind, q.title, p.kind === 'FORBIDDEN' ? p.text : '');
          else unsure.push(`${q.title}: ${p.text}`);
        }
      }
      for (const [kind, details] of Object.entries(hits)) {
        const comment = C[questionComment(section, kind)];
        if (!comment) throw new Error(`the comments table has no ${questionComment(section, kind)}`);
        g.flag(comment, details.filter(Boolean).join('; ') || undefined, comment.perUnit ? { times: details.length } : {});
      }
    }

    if (missingNoAi.length) g.review(`לא נמצאה תשובה ל${missingNoAi.join(', ')} והחילוץ נעשה ללא AI (ייתכן שהתשובה מופיעה כתמונה) – יש לבדוק ידנית`);
    if (timedOut.length) g.review(`שאילתות שלא הסתיימו תוך 10 שניות ונעצרו (לא ירדו נקודות): ${timedOut.join(', ')}`);
    if (notDeducted.length) g.review(`שאילתות שנכשלו ב-SQL Server ולא ירדו עליהן נקודות – יש לבדוק ידנית: ${notDeducted.join(', ')}`);
    if (unsure.length) g.review(`מבנים שלא אומתו מול טקסט ה-PDF (לא ירדו נקודות) – יש לבדוק ידנית: ${unsure.join(', ')}`);
    const fromImage = spec.questions.filter((q) => answers.has(q.key) && ocr(q.key)).map((q) => q.title);
    if (fromImage.length) {
      g.flag(C.OCR_SOURCE, fromImage.join(', '));
      g.review(`תשובות שחולצו מתמונה (OCR) – יש לבדוק ידנית את הרצתן ואת תוצאותיהן: ${fromImage.join(', ')}`);
    }
    const dialects = spec.questions.flatMap((q) => {
      const r = runs.get(q.key);
      return r?.ok && r.dialect ? [`${q.title}: ${DIALECT_NAMES[r.dialect] ?? r.dialect}`] : [];
    });
    if (dialects.length) g.flag(C.OTHER_DIALECT, dialects.join(', '));
  });

  if (!review?.ai) g.review(QUERY_REVIEW_UNAVAILABLE);
  else suggestFromReview(review, C, g);
}
