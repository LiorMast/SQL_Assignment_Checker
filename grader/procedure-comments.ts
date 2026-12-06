import { defineComments } from './comments';

/** Procedure comments (101+), shared by all exercises. All are notes: 0 points. */
export const PROCEDURE_C = defineComments(
  {
    NOT_PDF: { text: 'ההגשה לא הוגשה כקובץ PDF כנדרש', points: 0 },
    GROUP_SIZE: { text: 'ההגשה אינה בזוג ולא נמצא אישור מהמרצה', points: 0 },
    DUPLICATE_UPLOAD: { text: 'אותו קובץ הוגש על ידי שני בני הזוג', points: 0 },
    LATE: { text: 'הוגש באיחור', points: 0 },
    MANUAL: { text: 'הוגש ידנית', points: 0 },
  },
  101,
);
