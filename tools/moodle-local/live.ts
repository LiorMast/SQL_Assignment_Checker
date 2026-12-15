import path from 'node:path';
import { ROOT } from '../../grader/paths';
import type { GradingRow } from '../../grader/moodle/grading-page';
import type { PageShape } from './shape';

/** The local mirror's folder: its Moodle code, the survey, the seed data and the Docker volumes. Git-ignored. */
export const MIRROR_DIR = path.join(ROOT, '.cache', 'moodle-local');
export const LIVE_FILE = path.join(MIRROR_DIR, 'live.json');
/** The mirror's URL and logins (made by seed-data.ts): `set -a; . .cache/moodle-local/env` points the grader at the mirror. */
export const MIRROR_ENV = path.join(MIRROR_DIR, 'env');

/** What the read-only survey of the live Moodle saw (`survey.ts`); the mirror is built from it. Holds student data. */
export interface LiveSurvey {
  surveyed: string;
  /** The point release, e.g. "4.5.16" (the first heading of the site's /UPGRADING.md). */
  release: string;
  site: { theme: string; lang: string; dir: string; userTimezone: string };
  courses: LiveCourse[];
}

export interface LiveCourse {
  id: number;
  dept: string;
  /** The course edit form's fields (opened, never saved), without the session key. */
  settings: Record<string, string>;
  sections: { number: number; name: string }[];
  /** Every student on the grading pages, with their Moodle user id. */
  students: { userid: number; name: string }[];
  assignments: LiveAssignment[];
}

export interface LiveAssignment {
  cmid: number;
  name: string;
  section: string;
  /** The assignment edit form's fields (opened, never saved), without the session key. */
  settings: Record<string, string>;
  shape: PageShape;
  /** Every row of the grading table: which students have a submission record (attempt) and a grade record (modified). */
  rows: GradingRow[];
  /** The grading worksheet, as Moodle sends it. */
  worksheet: string;
}
