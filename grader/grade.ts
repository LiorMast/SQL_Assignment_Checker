import type { StudentResult } from './types';

/** The deductions that count: each section's sum capped at the section's points, the rest added as they are. */
export function deductionsOf(result: Pick<StudentResult, 'flags'>): number {
  const sections = new Map<string, { sum: number; cap?: number }>();
  let total = 0;
  for (const f of result.flags) {
    if (!f.section) {
      total += f.points;
      continue;
    }
    const s = sections.get(f.section) ?? { sum: 0, cap: f.sectionPoints };
    s.sum += f.points;
    s.cap ??= f.sectionPoints;
    sections.set(f.section, s);
  }
  for (const s of sections.values()) total += s.cap === undefined ? s.sum : Math.min(s.sum, s.cap);
  return total;
}

/** 100 minus the counted deductions: the grade the comments give, whatever the grader typed. */
export const computedGradeOf = (result: Pick<StudentResult, 'flags'>): number => Math.max(0, 100 - deductionsOf(result));

/** 100 minus the deductions, each section capped at its points (or the grader's hand grade); undefined when the submission could not be graded. */
export function gradeOf(result: StudentResult): number | undefined {
  if (!result.graded) return undefined;
  if (result.manualGrade !== undefined) return result.manualGrade;
  return computedGradeOf(result);
}

/** Feedback text for the student. Manual-review reasons are for the grader and are left out. */
export function feedbackText(title: string, r: StudentResult): string {
  const grade = gradeOf(r);
  const who = [`הגשה: ${r.id}`, `מגישים: ${r.memberNames?.join(', ') || '–'}`];
  const lines = [title, ...who, `ציון: ${grade ?? 'ייקבע לאחר בדיקה ידנית'}`, ''];
  if (r.flags.length) {
    lines.push('הערות:');
    for (const f of r.flags) {
      const points = f.points ? `הורדה של ${f.points} נק'` : f.text.includes('לא ירדו נקודות') ? '' : 'ללא הורדת נקודות';
      lines.push(`• (${f.no}) ${f.text}${points ? ` – ${points}` : ''}`);
      if (f.detail) lines.push(`    פירוט: ${f.detail}`);
    }
  } else if (grade !== undefined) {
    lines.push('לא נמצאו הערות – כל הכבוד!');
  }
  return `${lines.join('\n').trimEnd()}\n`;
}

/** What the grader copies into Moodle: the comment lines and the grade, without any IDs. */
export function moodleFeedback(r: StudentResult): string {
  const grade = gradeOf(r);
  const lines = r.flags.map((f) => `• ${f.text}${f.detail ? ` (${f.detail})` : ''}`);
  return [...lines, `ציון: ${grade ?? 'ייקבע לאחר בדיקה ידנית'}`].join('\n');
}
