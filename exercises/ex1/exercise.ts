import fs from 'node:fs';
import path from 'node:path';
import { loadExtract } from '../../grader/ai/extract';
import type { Grader } from '../../grader/grader';
import { workDir } from '../../grader/paths';
import type { Submission } from '../../grader/types';
import { loadDdlRun } from './pipeline';
import { C } from './comments';
import { checkDdl, type FailureCause } from './ddl-checks';
import { model } from './reference/model';
import { SECTIONS } from './sections';

/** The brief: "הגדירו לפחות 4 אילוצים שלא ניתן לפתור ברמת הטבלה". */
const MIN_CONSTRAINTS = 4;

/** .work/ex1/<id>/review.json, written by the AI review (Task 11); the DDL checks read its classification of failed statements. */
interface ReviewFile {
  classification?: Record<number, FailureCause>;
}

function loadReview(id: string): ReviewFile | undefined {
  const file = path.join(workDir('ex1'), id, 'review.json');
  return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : undefined;
}

/**
 * Grades one Ex1 submission from the artifacts of the pipeline (extract.json, ddl-run.json, review.json). A missing
 * or failed artifact is a review reason, never a deduction.
 */
export async function gradeEx1(s: Submission, g: Grader): Promise<void> {
  const extract = loadExtract('ex1', s.id);
  for (const reason of extract?.reviews ?? []) g.review(reason);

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
      checkDdl({ ...ddl, classification: loadReview(s.id)?.classification }, model, g);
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

  // The AI review's suggestions (ERD, 3NF, constraints) are added here, from review.json (Task 11).
}
