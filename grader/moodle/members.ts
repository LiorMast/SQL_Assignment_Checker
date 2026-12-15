import fs from 'node:fs';
import { z } from 'zod';
import { loadExtract } from '../ai/extract';
import { loadManifest, writeManifest } from '../manifest';
import { pairsFile } from '../paths';
import { israeliIdValid, nameKey, sameName } from '../text';
import type { Member, Submission } from '../types';
import { MEMBER_REVIEWS } from './result-members';
import { loadRoster, type RosterStudent } from './roster';

// Review reasons written here; each run removes its own earlier ones first (the GUI re-runs resolveMembers).
const { UNMATCHED, FUZZY, AMBIGUOUS, NO_NAMES, PAIRS_UNKNOWN, SHARED } = MEMBER_REVIEWS;
const OWN = [UNMATCHED, FUZZY, AMBIGUOUS, NO_NAMES, PAIRS_UNKNOWN];

const Pairs = z.record(z.string(), z.array(z.string()));

/** manual-submissions/<ex>/pairs.json: { "<subId>": ["<participantId>", …] }, the grader's member overrides. */
export function loadPairs(ex: string): Record<string, string[]> {
  const file = pairsFile(ex);
  if (!fs.existsSync(file)) return {};
  const parsed = Pairs.safeParse(JSON.parse(fs.readFileSync(file, 'utf8')));
  if (!parsed.success) throw new Error(`${file}: expected { "<subId>": ["<participantId>", …] }`);
  return parsed.data;
}

const fromRoster = (r: RosterStudent): Member => ({ participantId: r.participantId, name: r.name, dept: r.dept, ...(r.email && { email: r.email }), matched: true });
const unique = (list: RosterStudent[]) => [...new Map(list.map((r) => [r.participantId, r])).values()];

type Match = { student: RosterStudent; fuzzy: boolean } | { candidates: RosterStudent[] };

/** Strict first: an exact token-set match; a fuzzy `sameName` match only when it is the single candidate. */
function matchName(name: string, students: RosterStudent[]): Match {
  const exact = unique(students.filter((r) => nameKey(r.name) === nameKey(name)));
  if (exact.length === 1) return { student: exact[0], fuzzy: false };
  if (exact.length > 1) return { candidates: exact };
  const fuzzy = unique(students.filter((r) => sameName(r.name, name)));
  return fuzzy.length === 1 ? { student: fuzzy[0], fuzzy: true } : { candidates: fuzzy };
}

/** Members of one submission, with its notes and reviews recomputed (other reasons are kept). */
function resolveOne(ex: string, sub: Submission, byParticipant: Map<string, RosterStudent>, students: RosterStudent[], pairIds?: string[]): Submission {
  const extract = loadExtract(ex, sub.id);
  const reviews = (sub.reviews ?? []).filter((r) => !OWN.some((p) => r.startsWith(p)));
  const notes = (sub.notes ?? []).filter((n) => n !== 'GROUP_SIZE');
  const byId = (pid: string): Member => {
    const r = byParticipant.get(pid);
    return r ? fromRoster(r) : { participantId: pid, name: sub.uploaderNames?.[pid] ?? pid, matched: false };
  };
  let members: Member[];
  /** People on the submission; undefined = unknown (no AI extract). */
  let size: number | undefined;
  if (pairIds) {
    // The grader chose the members; their ID numbers still come from the PDF's names.
    const idOf = new Map<string, string>();
    for (const s of extract?.ai ? extract.submitters : []) {
      const match = matchName(s.name, students);
      if ('student' in match && s.id && israeliIdValid(s.id)) idOf.set(match.student.participantId, s.id);
    }
    members = pairIds.map((pid) => {
      const m = byId(pid);
      const id = idOf.get(pid);
      return id ? { ...m, idNumber: id } : m;
    });
    for (const m of members.filter((x) => !x.matched)) reviews.push(`${PAIRS_UNKNOWN}${m.participantId}`);
    size = members.length;
  } else {
    members = (sub.uploaders ?? []).map(byId);
    for (const s of extract?.ai ? extract.submitters : []) {
      const id = s.id && israeliIdValid(s.id) ? s.id : undefined;
      const match = matchName(s.name, students);
      if ('student' in match) {
        if (match.fuzzy) reviews.push(`${FUZZY}"${s.name}" במסמך, "${match.student.name}" במודל`);
        const known = members.find((m) => m.participantId === match.student.participantId);
        if (known) {
          if (id && !known.idNumber) known.idNumber = id;
        } else {
          members.push({ ...fromRoster(match.student), ...(id && { idNumber: id }) });
        }
        continue;
      }
      if (match.candidates.length) reviews.push(`${AMBIGUOUS}${s.name} – ${match.candidates.map((c) => `${c.name} (${c.participantId})`).join(', ')}`);
      else reviews.push(`${UNMATCHED}${[s.name, id].filter(Boolean).join(' ')}`);
      // An uploader the worksheets lack, named by their folder: the PDF's name for them is that member.
      const uploader = members.find((m) => !m.matched && m.participantId && sub.uploaderNames?.[m.participantId] && sameName(m.name, s.name));
      if (uploader) {
        if (id && !uploader.idNumber) uploader.idNumber = id;
        continue;
      }
      members.push({ name: s.name, ...(id && { idNumber: id }), matched: false });
    }
    if (extract?.ai && !extract.submitters.length) reviews.push(NO_NAMES);
    // Group size = the names the PDF lists (an unmatched name, e.g. written in English, may be the uploader, so the
    // member count can be one too many), but at least the members matched in the roster.
    if (extract?.ai && extract.submitters.length) size = Math.max(extract.submitters.length, members.filter((m) => m.matched).length);
  }
  if (size !== undefined && size !== 2 && extract?.ai && !extract.approval.found) notes.push('GROUP_SIZE');
  const out: Submission = { ...sub, members };
  delete out.notes;
  delete out.reviews;
  if (notes.length) out.notes = notes;
  if (reviews.length) out.reviews = reviews;
  return out;
}

/** Each participant in more than one submission gets a review reason on every one of them; nothing is merged. */
function flagShared(all: Submission[]): void {
  const where = new Map<string, { name: string; subs: Submission[] }>();
  for (const s of all) {
    s.reviews = (s.reviews ?? []).filter((r) => !r.startsWith(SHARED));
    const people = s.members ?? (s.uploaders ?? []).map((participantId) => ({ participantId, name: participantId }));
    for (const m of people) {
      if (!m.participantId) continue;
      const entry = where.get(m.participantId) ?? { name: m.name, subs: [] };
      if (!entry.subs.includes(s)) entry.subs.push(s);
      where.set(m.participantId, entry);
    }
  }
  for (const { name, subs } of where.values()) {
    if (subs.length > 1) for (const s of subs) s.reviews!.push(`${SHARED}${name}`);
  }
  for (const s of all) if (!s.reviews?.length) delete s.reviews;
}

/**
 * Members of each submission: the uploader(s) from the worksheets plus the submitters the AI extract found, matched
 * by name (the worksheets have no ID numbers); pairs.json replaces them completely. Adds GROUP_SIZE when the group
 * is not a pair and no approval was found, and review reasons for partners not found and for a student in two
 * submissions. Updates manifest.json and returns the given submissions, resolved.
 */
export function resolveMembers(ex: string, subs: Submission[]): Submission[] {
  const roster = loadRoster(ex);
  const pairs = loadPairs(ex);
  const resolved = subs.map((s) => resolveOne(ex, s, roster.byParticipant, roster.students, pairs[s.id]));
  const all = new Map(loadManifest(ex).map((s) => [s.id, s]));
  for (const s of resolved) all.set(s.id, s);
  const list = [...all.values()];
  flagShared(list);
  writeManifest(ex, list);
  return resolved;
}
