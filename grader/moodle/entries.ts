import fs from 'node:fs';
import path from 'node:path';
import { exercises } from '../../exercises/registry';
import { applyEdits, loadEdits } from '../edits';
import { gradeOf, moodleFeedback } from '../grade';
import { loadManifest } from '../manifest';
import { resultsDir } from '../paths';
import type { Member, StudentResult, Submission } from '../types';
import { loadRoster, type RosterStudent } from './roster';

export interface MoodleRow {
  participantId: string;
  name: string;
  /** The grade after the grader's edits (a hand-typed grade included); undefined when the submission was not graded. */
  grade?: number;
  /** The group's feedback: comment lines only, no names and no ID numbers. */
  feedback: string;
  submissionId: string;
  status: 'graded' | 'review' | 'ungraded';
}

export interface MoodleEntries {
  courses: { dept: string; rows: MoodleRow[] }[];
  /** Roster students who are on no submission. */
  noSubmission: RosterStudent[];
  /** Members that cannot get a row in Moodle: not in the roster, or on more than one submission (`reason`). */
  unmatched: { submissionId: string; name: string; id?: string; reason?: string }[];
}

export const IN_TWO_GROUPS = 'מופיע/ה בשתי הגשות';
export const NOT_IN_ROSTER = 'לא נמצא/ה ברשימת Moodle';

/** results.json as the grader wrote it; none (or a damaged file) gives no results. */
function readResults(ex: string): StudentResult[] {
  try {
    const data: unknown = JSON.parse(fs.readFileSync(path.join(resultsDir(ex), 'results.json'), 'utf8'));
    return Array.isArray(data) ? (data as StudentResult[]).filter((r) => r && typeof r.id === 'string') : [];
  } catch {
    return [];
  }
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** The feedback goes to a group, so it names nobody: the members' names and numbers are removed if a comment's detail quotes them. */
function redact(text: string, members: Member[]): string {
  const secrets = members.flatMap((m) => [m.name, m.idNumber, m.participantId]).filter((s): s is string => !!s && s.length > 2);
  return secrets.reduce((t, s) => t.replace(new RegExp(escape(s), 'g'), '…'), text);
}

const hebrew = new Intl.Collator('he');

/** What the grader types into Moodle's quick-grading table, per course: each member of each submission, with the group's grade and feedback. */
export function moodleEntries(ex: string): MoodleEntries {
  const roster = loadRoster(ex);
  const info = exercises[ex];
  const results = new Map(applyEdits(readResults(ex), info.comments, loadEdits(ex)).results.map((r) => [r.id, r]));
  const subs: Submission[] = loadManifest(ex);

  const groupsOf = new Map<string, number>();
  for (const s of subs) for (const m of new Set((s.members ?? []).map((x) => x.participantId))) if (m) groupsOf.set(m, (groupsOf.get(m) ?? 0) + 1);

  const byDept = new Map<string, MoodleRow[]>();
  const unmatched: MoodleEntries['unmatched'] = [];
  const placed = new Set<string>();
  for (const s of subs) {
    const r = results.get(s.id);
    const members = s.members ?? [];
    const pending = (r?.suggestions ?? []).some((x) => x.status !== 'accepted' && x.status !== 'rejected');
    for (const m of members) {
      const student = m.participantId ? roster.byParticipant.get(m.participantId) : undefined;
      if (!student) {
        unmatched.push({ submissionId: s.id, name: m.name, ...(m.idNumber ? { id: m.idNumber } : {}), reason: NOT_IN_ROSTER });
        continue;
      }
      placed.add(student.participantId);
      const twice = (groupsOf.get(student.participantId) ?? 0) > 1;
      if (twice) unmatched.push({ submissionId: s.id, name: student.name, reason: IN_TWO_GROUPS });
      const status = !r?.graded ? 'ungraded' : r.review.length || pending || twice ? 'review' : 'graded';
      const grade = r ? gradeOf(r) : undefined;
      const row: MoodleRow = {
        participantId: student.participantId,
        name: student.name,
        ...(grade !== undefined ? { grade } : {}),
        feedback: r?.graded ? redact(moodleFeedback(r), members) : '',
        submissionId: s.id,
        status,
      };
      byDept.set(student.dept, [...(byDept.get(student.dept) ?? []), row]);
    }
  }
  const courses = [...byDept.entries()]
    .sort(([a], [b]) => hebrew.compare(a, b))
    .map(([dept, rows]) => ({ dept, rows: rows.sort((a, b) => hebrew.compare(a.name, b.name)) }));
  const noSubmission = roster.students.filter((s) => !placed.has(s.participantId)).sort((a, b) => hebrew.compare(a.name, b.name));
  return { courses, noSubmission, unmatched };
}
