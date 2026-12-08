import { exercises } from '../../exercises/registry';
import { applyEdits, loadEdits, pendingSuggestions, settled } from '../edits';
import { gradeOf, moodleFeedback } from '../grade';
import { loadManifest } from '../manifest';
import { readRawResults } from '../results';
import type { Submission } from '../types';
import { MEMBERS_CHANGED, staleIds } from './result-members';
import { loadRoster, rosterName, type RosterName } from './roster';

export interface MoodleRow {
  participantId: string;
  name: string;
  /** The grade after the grader's edits (a hand-typed grade included); undefined when the submission was not graded. */
  grade?: number;
  /** The group's feedback: comment lines only, no names and no ID numbers. */
  feedback: string;
  submissionId: string;
  status: 'graded' | 'review' | 'ungraded';
  /** Why the row needs a look before it is entered, when the page should say it: the members changed after grading. */
  reason?: string;
}

export interface MoodleEntries {
  courses: { dept: string; rows: MoodleRow[] }[];
  /** Roster students who are on no submission. */
  noSubmission: RosterName[];
  /** Members that cannot get a row in Moodle: not in the roster, or on more than one submission (`reason`). */
  unmatched: { submissionId: string; name: string; id?: string; reason?: string }[];
}

export const IN_TWO_GROUPS = 'מופיע/ה בשתי הגשות';
export const NOT_IN_ROSTER = 'לא נמצא/ה ברשימת Moodle';

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** Longest first, so a longer name is removed whole rather than a shorter one inside it. */
const alternatives = (list: string[]) => [...new Set(list)].sort((a, b) => b.length - a.length);

/**
 * The feedback is pasted into Moodle as it is, and a comment's detail is free text (an SQL error quoting the student's
 * INSERT, the AI, the grader), so nothing in it may identify anyone: every run of 8–9 digits (an ID number), the given
 * participant IDs as whole numbers, and the given names as whole words are removed. It does not depend on who the
 * group's members are now.
 */
function redactor(names: string[], participantIds: string[]): (text: string) => string {
  const words = alternatives(names.map((n) => n.trim()).filter((n) => n.length > 2)).map((n) => n.split(/\s+/).map(escape).join('\\s+'));
  const byName = words.length ? new RegExp(`(?<![\\p{L}\\p{M}\\p{N}])(?:${words.join('|')})(?![\\p{L}\\p{M}\\p{N}])`, 'giu') : undefined;
  const byNumber = new RegExp(`(?<!\\d)(?:${['\\d{8,9}', ...alternatives(participantIds).map(escape)].join('|')})(?!\\d)`, 'g');
  return (text) => (byName ? text.replace(byName, '…') : text).replace(byNumber, '…');
}

const hebrew = new Intl.Collator('he');

/** What the grader types into Moodle's quick-grading table, per course: each member of each submission, with the group's grade and feedback. */
export function moodleEntries(ex: string): MoodleEntries {
  const roster = loadRoster(ex);
  const subs: Submission[] = loadManifest(ex);
  const raw = readRawResults(ex) ?? [];
  const stale = new Set(staleIds(subs, raw));
  const results = new Map(applyEdits(raw, exercises[ex].comments, loadEdits(ex)).results.map((r) => [r.id, r]));
  const people = [...roster.students, ...subs.flatMap((s) => s.members ?? [])];
  const redact = redactor(
    people.map((p) => p.name),
    people.flatMap((p) => (p.participantId ? [p.participantId] : [])),
  );

  const groupsOf = new Map<string, number>();
  for (const s of subs) for (const m of new Set((s.members ?? []).map((x) => x.participantId))) if (m) groupsOf.set(m, (groupsOf.get(m) ?? 0) + 1);

  const byDept = new Map<string, MoodleRow[]>();
  const unmatched: MoodleEntries['unmatched'] = [];
  const placed = new Set<string>();
  for (const s of subs) {
    const r = results.get(s.id);
    const members = s.members ?? [];
    const changed = stale.has(s.id);
    for (const m of members) {
      const student = m.participantId ? roster.byParticipant.get(m.participantId) : undefined;
      if (!student) {
        unmatched.push({ submissionId: s.id, name: m.name, ...(m.idNumber ? { id: m.idNumber } : {}), reason: NOT_IN_ROSTER });
        continue;
      }
      placed.add(student.participantId);
      const twice = (groupsOf.get(student.participantId) ?? 0) > 1;
      if (twice) unmatched.push({ submissionId: s.id, name: student.name, reason: IN_TWO_GROUPS });
      // A pending suggestion changes the grade, and the row-level states (stale members, a student in two groups) are
      // not what the grader checked: those stay highlighted after "נבדק".
      const status = !r?.graded ? 'ungraded' : !settled(r) || pendingSuggestions(r) || twice || changed ? 'review' : 'graded';
      const grade = r ? gradeOf(r) : undefined;
      const row: MoodleRow = {
        participantId: student.participantId,
        name: student.name,
        ...(grade !== undefined ? { grade } : {}),
        feedback: r?.graded ? redact(moodleFeedback(r)) : '',
        submissionId: s.id,
        status,
        ...(changed ? { reason: MEMBERS_CHANGED } : {}),
      };
      byDept.set(student.dept, [...(byDept.get(student.dept) ?? []), row]);
    }
  }
  const courses = [...byDept.entries()]
    .sort(([a], [b]) => hebrew.compare(a, b))
    .map(([dept, rows]) => ({ dept, rows: rows.sort((a, b) => hebrew.compare(a.name, b.name)) }));
  const noSubmission = roster.students
    .filter((s) => !placed.has(s.participantId))
    .sort((a, b) => hebrew.compare(a.name, b.name))
    .map(rosterName);
  return { courses, noSubmission, unmatched };
}
