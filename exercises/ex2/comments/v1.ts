import { defineComments, type CommentDef } from '../../../grader/comments';
import { perQuestion } from '../../../grader/queries/comments';
import { EX2 } from '../exercise';
import { SECTIONS } from '../sections';

/**
 * Exercise 2 comments table, version 1 (DRAFT: not frozen until the grader signs it off, docs/signoff/ex2.md).
 * The same kinds for every question, question by question (Q1's per part, up to 3 points), then Q5's outer join
 * and the notes. Every deduction is 1 point (per part in Q1). `by`: auto = decided by the checks, ai = the AI may suggest it.
 */
export const DEFS: Record<string, CommentDef> = {
  ...perQuestion(EX2.questions, SECTIONS, {
    MISSING: { text: 'לא הוגשה תשובה', points: 1, by: 'auto' },
    ERROR: { text: 'השאילתה אינה רצה ב-SQL Server (שגיאה בשאילתה)', points: 1, by: 'auto' },
    FORBIDDEN: { text: 'שימוש בתצפית (view) או בטבלה זמנית, בניגוד להנחיות', points: 1, by: 'auto' },
    COLUMNS: { text: 'עמודות חסרות או שגויות בפלט', points: 1, by: 'ai' },
    DUPLICATES: { text: 'שורות כפולות בתוצאה', points: 1, by: 'ai' },
    CONDITION: { text: 'תנאי סינון שגוי או חסר', points: 1, by: 'ai' },
    JOIN: { text: 'צירוף שגוי או חסר בין הטבלאות', points: 1, by: 'ai' },
    LOGIC: { text: 'השאילתה אינה מחזירה את הנדרש', points: 1, by: 'ai' },
  }),
  Q5_NO_OUTER_JOIN: { text: 'שאלה 5 – לא נעשה שימוש בצירוף חיצוני (OUTER JOIN) כנדרש', points: 1, section: 'q5', by: 'auto' },
  OTHER_DIALECT: { text: 'נכתב בתחביר של מערכת אחרת – התקבל ללא הורדת נקודות', points: 0, by: 'auto' },
  OCR_SOURCE: { text: 'השאילתות הוגשו כתמונה – נבדקו ידנית', points: 0, by: 'auto' },
};

export const C = defineComments(DEFS, 1, SECTIONS);
