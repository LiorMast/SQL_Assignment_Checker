// A result's copy of its submission's members, and whether the result is older than them. No node: imports:
// the grades page (browser) shows MEMBERS_CHANGED.
import { PROCEDURE_C } from '../procedure-comments';
import type { StudentResult, Submission } from '../types';

/** Review reasons resolveMembers writes into the manifest (each run replaces its own); a grade run copies them into the result. */
export const MEMBER_REVIEWS = {
  UNMATCHED: 'שותף/ה לא זוהה/תה ברשימת המודל: ',
  FUZZY: 'שם שותף/ה זוהה בהתאמה חלקית: ',
  AMBIGUOUS: 'שותף/ה תואם/ת לכמה סטודנטים במודל: ',
  NO_NAMES: 'לא נמצאו במסמך שמות המגישים',
  PAIRS_UNKNOWN: 'משתתף מ-pairs.json לא נמצא בגיליונות Moodle: ',
  SHARED: 'הסטודנט/ית מופיע/ה בשתי הגשות: ',
} as const;

/** On a graded result none of whose members has a participant ID: grades.xlsx has no row for its grade. */
export const NO_IDS = 'לא נמצאו מזהי משתתפים להגשה – יש להשלים ידנית ב-grades.xlsx';

/** On a result that is older than its submission's members (see `staleIds`). */
export const MEMBERS_CHANGED = 'חברי הקבוצה שונו – יש להריץ בדיקה מחדש לעדכון הערות הנוהל';

const isMembersReview = (reason: string) => reason === NO_IDS || Object.values(MEMBER_REVIEWS).some((p) => reason.startsWith(p));
const studentsOf = (sub: Submission) => (sub.members ?? []).map((m) => m.participantId).filter((id): id is string => !!id);

/** Gives the result the submission's members (group, students, memberNames, idNumbers: grades.xlsx has a row per student), with NO_IDS added or removed. */
export function applyMembers(r: Pick<StudentResult, 'graded' | 'review' | 'group' | 'students' | 'memberNames' | 'idNumbers'>, sub: Submission): void {
  const students = studentsOf(sub);
  const members = sub.members ?? [];
  Object.assign(r, { group: sub.id, students, memberNames: members.map((m) => m.name), idNumbers: members.flatMap((m) => (m.idNumber ? [m.idNumber] : [])) });
  const noIds = r.graded && !students.length;
  if (noIds && !r.review.includes(NO_IDS)) r.review.push(NO_IDS);
  else if (!noIds && r.review.includes(NO_IDS)) r.review = r.review.filter((x) => x !== NO_IDS);
}

const same = (a: string[], b: string[]) => [...new Set(a)].sort().join('\n') === [...new Set(b)].sort().join('\n');

/**
 * What the members imply now (the GROUP_SIZE note, the member review reasons, NO_IDS) against what the graded result
 * holds. They differ when the members changed after the grade run: only a re-grade updates the notes and the feedback.
 */
function needsRegrade(sub: Submission, r: StudentResult): boolean {
  if (!r.graded) return false;
  const size = PROCEDURE_C.GROUP_SIZE;
  if ((sub.notes ?? []).includes(size.key) !== r.flags.some((f) => f.no === size.no)) return true;
  const now = [...(sub.reviews ?? []), ...(studentsOf(sub).length ? [] : [NO_IDS])].filter(isMembersReview);
  return !same(now, r.review.filter(isMembersReview));
}

/** The submissions whose results are older than their members; derived each time, so it lasts until a re-grade. */
export function staleIds(subs: Submission[], results: StudentResult[]): string[] {
  const byId = new Map(results.map((r) => [r.id, r]));
  return subs.filter((s) => byId.has(s.id) && needsRegrade(s, byId.get(s.id)!)).map((s) => s.id);
}
