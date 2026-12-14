import { defineComments, type CommentDef } from '../../../grader/comments';
import { SECTIONS } from '../sections';

/**
 * Exercise 1 comments table ("טבלת הערות"), version 1 (DRAFT: not frozen until the grader signs it off).
 * Comments are numbered in the order below. `by`: auto = decided by the checks, ai = the AI may suggest it.
 */
const def = (section: keyof typeof SECTIONS, by: 'auto' | 'ai', text: string, points: number, unit?: { max: number }): CommentDef => ({
  text,
  points,
  section,
  by,
  ...(unit ? { perUnit: true, max: unit.max } : {}),
});

export const DEFS = {
  // ERD
  ERD_MISSING_ENTITY: def('erd', 'ai', 'ישות חסרה בתרשים ה-ERD', 4, { max: 16 }),
  ERD_MISSING_RELATIONSHIP: def('erd', 'ai', 'קשר חסר בתרשים', 3, { max: 12 }),
  ERD_WRONG_CARDINALITY: def('erd', 'ai', 'עוצמת קשר (קרדינליות) שגויה', 2, { max: 10 }),
  ERD_ISA: def('erd', 'ai', 'ההורשה (ISA) של רכב חשמלי/רכב דלק לא מומשה כנדרש', 4),
  ERD_WEAK_ENTITY: def('erd', 'ai', 'מקטע כביש לא מומש כישות חלשה כנדרש', 3),
  ERD_RELATIONSHIP_ATTRIBUTE: def('erd', 'ai', 'תאריך השיבוץ האחרון חסר או אינו מוגדר כתכונת קשר', 3),
  ERD_MISSING_ATTRIBUTES: def('erd', 'ai', 'תכונות חסרות בתרשים', 1, { max: 6 }),
  ERD_KEYS_NOT_MARKED: def('erd', 'ai', 'מפתחות לא סומנו בתרשים', 3),
  ERD_UNREADABLE: def('erd', 'ai', 'התרשים אינו קריא או לא שורטט בתוכנה – נבדק ידנית', 0),

  // Tables in 3NF
  NF_NOT_3NF: def('nf', 'ai', 'טבלה שאינה בנרמול 3', 4, { max: 12 }),
  NF_KEYS_NOT_MARKED: def('nf', 'ai', 'מפתחות ראשיים/זרים לא סומנו או לא צוינה הטבלה שאליה מפנה המפתח הזר', 5),
  NF_MISMATCH_ERD: def('nf', 'ai', 'אי-התאמה בין התרשים לטבלאות', 3),

  // Constraints
  FEW_CONSTRAINTS: def('constraints', 'auto', 'פחות מ-4 אילוצים שלא ניתן לממש ברמת הטבלה', 3, { max: 12 }),
  CONSTRAINT_ENFORCEABLE: def('constraints', 'ai', 'אילוץ שניתן לממש ברמת הטבלה הוצג כאילוץ שלא ניתן לממש בה', 2, { max: 8 }),

  // DDL
  DDL_ERRORS: def('ddl', 'auto', 'שגיאות בהרצת ה-DDL ב-SQL Server', 2, { max: 10 }),
  DDL_TABLE_ORDER: def('ddl', 'auto', 'סדר יצירת הטבלאות שגוי (הפניה לטבלה שטרם נוצרה)', 2),
  MISSING_TABLE: def('ddl', 'auto', 'טבלה חסרה ב-DDL', 3, { max: 12 }),
  NO_PK: def('ddl', 'auto', 'טבלה ללא מפתח ראשי', 2, { max: 8 }),
  MISSING_FK: def('ddl', 'auto', 'מפתח זר חסר', 2, { max: 10 }),
  MISSING_CHECK: def('ddl', 'auto', 'אילוץ ברמת הטבלה חסר (רשימת ערכים, טווח או השוואה)', 1, { max: 10 }),
  NO_IDENTITY: def('ddl', 'auto', 'מספר רץ אוטומטי (IDENTITY) לא הוגדר לנסיעה', 2),
  INEFFICIENT_TYPES: def('ddl', 'auto', 'טיפוסי נתונים לא יעילים', 1, { max: 6 }),
  DDL_MISMATCH_TABLES: def('ddl', 'ai', 'אי-התאמה בין ה-DDL לטבלאות בנרמול 3', 2),
  MISSING_DDL: def('ddl', 'auto', 'לא הוגש DDL', 35),
  OTHER_DIALECT: def('ddl', 'auto', 'נכתב בתחביר של מערכת אחרת – התקבל ללא הורדת נקודות', 0),
  OCR_SOURCE: def('ddl', 'auto', 'ה-DDL הוגש כתמונה – נבדק ידנית', 0),

  // Added for the fact-sheet review (appended so that the numbers above stay as they were).
  ERD_REDUNDANT_ENTITY: def('erd', 'ai', 'ישות מיותרת בתרשים (שאינה נדרשת בסיפור)', 2, { max: 6 }),
  ERD_WRONG_RELATIONSHIP: def('erd', 'ai', 'קשר שגוי בתרשים (בין ישויות שאינן קשורות כך בסיפור)', 3, { max: 9 }),
  NF_MISSING_TABLE: def('nf', 'ai', 'טבלה חסרה בטבלאות בנרמול 3', 3, { max: 12 }),
  DDL_MISSING_CONSTRAINT: def('ddl', 'ai', 'אילוץ הנובע מהסיפור חסר ב-DDL', 1, { max: 6 }),
} satisfies Record<string, CommentDef>;

export const C = defineComments(DEFS, 1, SECTIONS);
