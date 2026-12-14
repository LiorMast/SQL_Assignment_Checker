import { loadExtract } from '../../grader/ai/extract';
import { loadReview, type ReviewFile } from '../../grader/ai/review';
import type { Comment } from '../../grader/comments';
import type { Grader } from '../../grader/grader';
import type { Submission } from '../../grader/types';
import { C } from './comments';
import { checkDdl, type DdlRun } from './ddl-checks';
import { loadDdlRun, readsThisRun } from './pipeline';
import { model } from './reference/model';
import { SECTIONS } from './sections';

/** The brief: "הגדירו לפחות 4 אילוצים שלא ניתן לפתור ברמת הטבלה". */
const MIN_CONSTRAINTS = 4;

/** When the AI review is unavailable or was skipped: its part is left to the grader. */
export const AI_REVIEW_UNAVAILABLE = 'בדיקת AI לא זמינה – יש לבדוק ידנית את ה-ERD, הנרמול והאילוצים';

/** The AI review classified another DDL run than the one in ddl-run.json now: its classification and map are not used. */
export const AI_REVIEW_OUTDATED =
  'סקירת ה-AI נעשתה על הרצת DDL אחרת (ddl-run.json השתנה מאז) – סיווג הפקודות שנכשלו ומיפוי הטבלאות שלה לא נלקחו בחשבון; יש להריץ את הסקירה מחדש או לבדוק ידנית';

/** The AI review's table map and classification of the failed statements, when the review read this ddl-run.json; none
 *  otherwise (the DDL checks then send what they can't decide to manual review). */
function fromReview(id: string, review: ReviewFile | undefined, g: Grader): Pick<DdlRun, 'tableMap' | 'classification'> {
  if (!review?.ai) return {};
  // Its indexes are those of the statements it saw: another run's statements would get the wrong classification.
  if (!readsThisRun(id, review)) {
    g.review(AI_REVIEW_OUTDATED);
    return {};
  }
  return {
    tableMap: review.tableMap,
    classification: Object.fromEntries(review.failedStatements.map(({ index, cause, note }) => [index, { cause, note }])),
  };
}

/**
 * Grades one Ex1 submission from the artifacts of the pipeline (extract.json, ddl-run.json, review.json). A missing
 * or failed artifact is a review reason, never a deduction; the AI review's suggestions cost nothing until accepted.
 * A review of another DDL run keeps its notes and pending suggestions (they are about the document), not its
 * classification and table map.
 */
export async function gradeEx1(s: Submission, g: Grader): Promise<void> {
  const extract = loadExtract('ex1', s.id);
  const review = loadReview('ex1', s.id);
  for (const reason of extract?.reviews ?? []) g.review(reason);
  for (const reason of review?.reviews ?? []) g.review(reason);

  await g.section(SECTIONS.ddl.title, async () => {
    await g.check('הרצת ה-DDL ובדיקת הטבלאות', async () => {
      const ddl = loadDdlRun(s.id);
      if (!ddl) {
        g.review('ה-DDL לא הורץ ב-SQL Server – יש לבדוק ידנית');
        return;
      }
      for (const reason of ddl.reviews ?? []) g.review(reason);
      if (ddl.error) return;
      if (!ddl.statements.length && !extract?.ai) {
        g.review('לא נמצא DDL בטקסט ההגשה והחילוץ נעשה ללא AI (ייתכן שה-DDL מופיע כתמונה) – יש לבדוק ידנית');
        return;
      }
      const unusedSql = (s.files ?? []).filter((f) => /\.sql$/i.test(f) && f !== extract?.sqlFile);
      if (!ddl.statements.length && unusedSql.length) {
        g.review(`לא נמצא DDL להרצה, אך בהגשה יש קובץ SQL שלא הורץ (${unusedSql.join(', ')}) – יש לבדוק ידנית`);
        return;
      }
      checkDdl({ ...ddl, ...fromReview(s.id, review, g) }, model, g);
    });
  });

  await g.section(SECTIONS.constraints.title, async () => {
    await g.check(`לפחות ${MIN_CONSTRAINTS} אילוצים שלא ניתן לממש ברמת הטבלה`, async () => {
      if (!extract?.ai) {
        g.review('מספר האילוצים שלא ניתן לממש ברמת הטבלה לא נספר (בדיקת AI לא זמינה) – יש לבדוק ידנית');
        return;
      }
      const missing = Math.max(0, MIN_CONSTRAINTS - extract.constraintsListed);
      if (missing) g.flag(C.FEW_CONSTRAINTS, `נמצאו ${extract.constraintsListed}`, { times: missing });
    });
  });

  if (!review?.ai) {
    g.review(AI_REVIEW_UNAVAILABLE);
    return;
  }
  for (const note of review.reviewNotes) g.review(note);
  const comments: Record<string, Comment> = C;
  for (const { key, ...suggestion } of review.suggestions) {
    // A comment counted per item counts its places, one per item; a review.json from before places has `times`.
    const { places, times } = suggestion as { places?: unknown[]; times?: number };
    const items = places?.length || times || 1;
    // review.json may come from another version of the comments table.
    if (comments[key]?.by === 'ai') g.suggest(comments[key], { ...suggestion, times: comments[key].perUnit ? items : undefined });
    else g.review(`הצעת AI להערה שאינה בטבלה (${key}) לא נלקחה בחשבון`);
  }
}
