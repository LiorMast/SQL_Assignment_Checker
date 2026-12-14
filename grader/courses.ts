// A submission's course (its Moodle department), for splitting the grades tab and grades.xlsx by course. Used by the
// server and the browser: no node: imports.
import { hebrew } from './text';
import type { Submission } from './types';

/** The course of a submission that has no department (e.g. a hand-added one with no matched member). */
export const NO_COURSE = 'ללא קורס';

/** Each submission's course by its ID: its Moodle department folder, else its first member's department. */
export function coursesOf(subs: Submission[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const s of subs) {
    const dept = s.dept ?? s.members?.find((m) => m.dept)?.dept;
    if (dept) out[s.id] = dept;
  }
  return out;
}

/** The course of the submission `id` in `courses` (from `coursesOf`). */
export const courseOf = (courses: Record<string, string>, id: string): string => courses[id] ?? NO_COURSE;

/**
 * The courses to split by, in Hebrew order with NO_COURSE last: empty when the submissions come from fewer than two
 * departments (nothing to split; a submission without one then goes with the rest).
 */
export function courseList(courses: Iterable<string>): string[] {
  const list = [...new Set(courses)].sort((a, b) => Number(a === NO_COURSE) - Number(b === NO_COURSE) || hebrew.compare(a, b));
  return list.filter((c) => c !== NO_COURSE).length > 1 ? list : [];
}
