// The students page: every group of every exercise, from the resolved members (manifest.json) and the names and
// ID numbers as the PDFs wrote them (extract.json), with what conflicts or is missing. Read only.
import { exercises } from '../exercises/registry';
import { type Extract, loadExtract } from './ai/extract';
import { loadManifest } from './manifest';
import { MEMBER_REVIEWS } from './moodle/result-members';
import { loadRoster, unplacedStudents, type Roster, type RosterName } from './moodle/roster';
import { PROCEDURE_C } from './procedure-comments';
import { hebrew, israeliIdValid, nameKey, sameName } from './text';
import type { Member, Submission } from './types';

/** Problems found here, on top of the member review reasons resolveMembers already wrote (MEMBER_REVIEWS). */
export const STUDENT_ISSUES = {
  NO_EXTRACT: 'שמות המגישים לא נקראו מהמסמך (אין חילוץ AI)',
  NO_ID: 'חסרה ת״ז במסמך: ',
  BAD_ID: 'ת״ז לא תקינה במסמך: ',
  NOT_IN_PDF: 'חבר/ת הקבוצה לא מופיע/ה בשמות שבמסמך: ',
  NOT_IN_GROUP: 'שם שבמסמך אינו בין חברי הקבוצה: ',
  SAME_ID: 'אותה ת״ז לכמה סטודנטים: ',
  TWO_IDS: 'כמה ת״ז שונות לאותו/ה סטודנט/ית: ',
  GROUP_CHANGED: 'הסטודנט/ית בקבוצות שונות בתרגילים שונים: ',
} as const;

const I = STUDENT_ISSUES;
const MEMBER_REVIEW_PREFIXES = Object.values(MEMBER_REVIEWS);

export interface SubmissionRef {
  exercise: string;
  submissionId: string;
}

export interface GroupMember {
  /** The same person in every exercise (Moodle's participant ID is per assignment). */
  key: string;
  /** The roster's name, else the name as the PDF wrote it. */
  name: string;
  dept?: string;
  inRoster: boolean;
  idNumbers: string[];
  /** Spellings in the PDFs that differ from `name`. */
  pdfNames: string[];
}

export interface StudentGroup {
  members: GroupMember[];
  /** The group's submission in each exercise (the same people in each). */
  submissions: SubmissionRef[];
}

export interface StudentIssue {
  text: string;
  /** The submissions it is about; the page links each to its group in the grades tab. */
  refs: SubmissionRef[];
}

export interface StudentsOverview {
  groups: StudentGroup[];
  issues: StudentIssue[];
  /** Roster students on no submission, per exercise. */
  noSubmission: { exercise: string; students: RosterName[] }[];
}

export interface ExerciseData {
  exercise: string;
  roster: Roster;
  subs: Submission[];
  extracts: Map<string, Extract | undefined>;
}

type Submitter = Extract['submitters'][number];

/** A roster student is the same person in every exercise by dept and name; anyone else by the ID number, else the name. */
function personKey(exercise: string, m: Member, roster: Roster): string {
  const r = m.participantId ? roster.byParticipant.get(m.participantId) : undefined;
  if (r) return `r:${r.dept}|${nameKey(r.name)}`;
  if (m.idNumber) return `id:${m.idNumber}`;
  if (m.participantId) return `p:${exercise}:${m.participantId}`;
  return `n:${nameKey(m.name)}`;
}

const isPdfName = (s: Submitter, m: Member) => sameName(s.name, m.name) || (!!s.id && s.id === m.idNumber);

/** Groups, problems and students without a submission, over the given exercises. */
export function studentsOverview(data: ExerciseData[]): StudentsOverview {
  const people = new Map<string, GroupMember & { ids: Set<string>; spellings: Set<string>; groups: Map<string, Set<string>> }>();
  const groups = new Map<string, StudentGroup>();
  const issues = new Map<string, SubmissionRef[]>();
  const issue = (text: string, ref: SubmissionRef) => {
    const refs = issues.get(text) ?? [];
    if (!refs.some((r) => r.exercise === ref.exercise && r.submissionId === ref.submissionId)) refs.push(ref);
    issues.set(text, refs);
  };
  /** Where each ID number and each person was seen, for the problems across submissions. */
  const seen = new Map<string, SubmissionRef[]>();
  const see = (key: string, ref: SubmissionRef) => seen.set(key, [...(seen.get(key) ?? []), ref]);

  for (const { exercise, roster, subs, extracts } of data) {
    for (const sub of subs) {
      const ref = { exercise, submissionId: sub.id };
      const extract = extracts.get(sub.id);
      const submitters = extract?.ai ? extract.submitters : [];
      for (const r of sub.reviews ?? []) if (MEMBER_REVIEW_PREFIXES.some((p) => r.startsWith(p))) issue(r, ref);
      if ((sub.notes ?? []).includes('GROUP_SIZE')) issue(PROCEDURE_C.GROUP_SIZE.text, ref);
      if (!extract?.ai) issue(I.NO_EXTRACT, ref);

      const members = sub.members ?? [];
      const keys: string[] = [];
      for (const m of members) {
        const key = personKey(exercise, m, roster);
        keys.push(key);
        const r = m.participantId ? roster.byParticipant.get(m.participantId) : undefined;
        const p = people.get(key) ?? { key, name: r?.name ?? m.name, ...(r ? { dept: r.dept } : {}), inRoster: !!r, idNumbers: [], pdfNames: [], ids: new Set(), spellings: new Set(), groups: new Map() };
        people.set(key, p);
        const named = submitters.filter((s) => isPdfName(s, m));
        for (const s of named) if (nameKey(s.name) !== nameKey(p.name)) p.spellings.add(s.name);
        const ids = new Set([m.idNumber, ...named.map((s) => s.id)].filter((x): x is string => !!x));
        for (const id of ids) {
          if (!israeliIdValid(id)) {
            issue(`${I.BAD_ID}${p.name} (${id})`, ref);
            continue;
          }
          p.ids.add(id);
          see(`id:${id}`, ref);
        }
        see(`p:${key}`, ref);
        if (extract?.ai && submitters.length && !named.length) issue(`${I.NOT_IN_PDF}${p.name}`, ref);
        else if (extract?.ai && !ids.size) issue(`${I.NO_ID}${p.name}`, ref);
      }
      for (const s of submitters) if (!members.some((m) => isPdfName(s, m))) issue(`${I.NOT_IN_GROUP}${s.name}`, ref);

      const groupKey = keys.length ? [...new Set(keys)].sort().join('\n') : `empty:${exercise}:${sub.id}`;
      const group = groups.get(groupKey) ?? { members: [], submissions: [] };
      group.submissions.push(ref);
      groups.set(groupKey, group);
      for (const key of new Set(keys)) {
        const byExercise = people.get(key)!.groups;
        byExercise.set(exercise, (byExercise.get(exercise) ?? new Set()).add(groupKey));
      }
    }
  }

  const refsOf = (key: string) => seen.get(key) ?? [];
  const byId = new Map<string, string[]>();
  for (const p of people.values()) for (const id of p.ids) byId.set(id, [...(byId.get(id) ?? []), p.key]);
  for (const [id, keys] of byId) {
    if (keys.length > 1) for (const ref of refsOf(`id:${id}`)) issue(`${I.SAME_ID}${id} – ${keys.map((k) => people.get(k)!.name).join(', ')}`, ref);
  }
  for (const p of people.values()) {
    if (p.ids.size > 1) for (const ref of refsOf(`p:${p.key}`)) issue(`${I.TWO_IDS}${p.name} – ${[...p.ids].join(', ')}`, ref);
    const groupKeys = new Set([...p.groups.values()].flatMap((g) => [...g]));
    if (p.groups.size > 1 && groupKeys.size > 1) for (const ref of refsOf(`p:${p.key}`)) issue(`${I.GROUP_CHANGED}${p.name}`, ref);
  }

  const member = (key: string): GroupMember => {
    const { key: k, name, dept, inRoster, ids, spellings } = people.get(key)!;
    return { key: k, name, ...(dept ? { dept } : {}), inRoster, idNumbers: [...ids], pdfNames: [...spellings] };
  };
  const out = [...groups.entries()].map(([groupKey, g]) => ({
    ...g,
    members: groupKey.startsWith('empty:') ? [] : groupKey.split('\n').map(member).sort((a, b) => hebrew.compare(a.name, b.name)),
  }));
  out.sort((a, b) => hebrew.compare(a.members[0]?.name ?? '', b.members[0]?.name ?? ''));
  return {
    groups: out,
    issues: [...issues].map(([text, refs]) => ({ text, refs })),
    noSubmission: data.map(({ exercise, roster, subs }) => ({ exercise, students: unplacedStudents(roster, subs) })).filter((x) => x.students.length),
  };
}

/** The overview of every exercise that has submissions (a manifest). */
export function loadStudents(): StudentsOverview {
  const data = Object.keys(exercises).flatMap((exercise): ExerciseData[] => {
    const subs = loadManifest(exercise);
    if (!subs.length) return [];
    return [{ exercise, roster: loadRoster(exercise), subs, extracts: new Map(subs.map((s) => [s.id, loadExtract(exercise, s.id)])) }];
  });
  return studentsOverview(data);
}
