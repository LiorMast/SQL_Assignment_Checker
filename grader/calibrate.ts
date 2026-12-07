import path from 'node:path';
import { exercises } from '../exercises/registry';
import type { GradeEdits } from './apply-edits';
import type { Comment } from './comments';
import { loadEdits } from './edits';
import { editsFile, resultsDir } from './paths';
import { readRawResults } from './results';
import type { StudentResult } from './types';

const USAGE = `Usage: npm run calibrate -- <exercise>

  How the grader decided the AI's suggestions in the GUI's grades tab, per comment: accepted, rejected and
  still pending (results/<exercise>/results.json with manual-submissions/<exercise>/grade-edits.json), plus
  the automatic comments the grader removed and the comments the grader added by hand. The comments whose
  suggestions are rejected most come first: that is where exercises/<exercise>/ai/review.md (or the
  reference model) needs tuning.

  exercises: ${Object.keys(exercises).join(', ')}`;

/** One comment's numbers over every result. */
export interface CalibrationRow {
  no: number;
  key: string;
  /** AI suggestions, and the grader's decisions on them. */
  suggested: number;
  accepted: number;
  rejected: number;
  pending: number;
  /** Comments the checks gave, and how many of them the grader removed. */
  automatic: number;
  removed: number;
  /** Comments the grader gave by hand where the checker neither gave nor suggested them. */
  added: number;
}

/** The share of the decided suggestions that were rejected; -1 when none is decided yet. */
export const rejectedShare = (r: CalibrationRow): number => (r.accepted + r.rejected ? r.rejected / (r.accepted + r.rejected) : -1);

/**
 * Per comment number: the AI suggestions accepted, rejected and pending, the automatic comments given and removed,
 * and the comments added by hand. The highest share of rejected suggestions comes first, then the most rejected,
 * then the most removed. Pure: `comments` names the numbers (hand-added ones are MANUAL_<no>).
 */
export function calibration(results: StudentResult[], edits: GradeEdits | undefined, comments: Record<string, Comment>): CalibrationRow[] {
  const keys = new Map(Object.values(comments).map((c) => [c.no, c.key]));
  const rows = new Map<number, CalibrationRow>();
  const row = (no: number) => {
    if (!rows.has(no)) rows.set(no, { no, key: keys.get(no) ?? `MANUAL_${no}`, suggested: 0, accepted: 0, rejected: 0, pending: 0, automatic: 0, removed: 0, added: 0 });
    return rows.get(no)!;
  };
  for (const r of results) {
    const g = edits?.groups?.[r.group ?? r.id];
    for (const s of r.suggestions ?? []) {
      const it = row(s.no);
      it.suggested++;
      it[g?.suggestions?.[s.no] ?? 'pending']++;
    }
    for (const f of r.flags) {
      const it = row(f.no);
      it.automatic++;
      if (g?.flags?.[f.no] === null) it.removed++;
    }
    const given = new Set([...r.flags, ...(r.suggestions ?? [])].map((f) => f.no));
    for (const [no, edit] of Object.entries(g?.flags ?? {})) {
      if (edit !== null && !given.has(Number(no))) row(Number(no)).added++;
    }
  }
  return [...rows.values()].sort((a, b) => rejectedShare(b) - rejectedShare(a) || b.rejected - a.rejected || b.removed - a.removed || a.no - b.no);
}

/** The rows as a console table. */
export function calibrationTable(rows: CalibrationRow[]): string {
  const head = ['no', 'comment', 'suggested', 'accepted', 'rejected', 'pending', 'rejected %', 'automatic', 'removed', 'added'];
  const cells = rows.map((r) => {
    const share = rejectedShare(r);
    return [r.no, r.key, r.suggested, r.accepted, r.rejected, r.pending, share < 0 ? '-' : `${Math.round(share * 100)}%`, r.automatic, r.removed, r.added].map(String);
  });
  const widths = head.map((h, i) => Math.max(h.length, ...cells.map((c) => c[i].length)));
  // The comment's key is text: left-aligned; the numbers are right-aligned.
  const line = (c: string[]) => c.map((v, i) => (i === 1 ? v.padEnd(widths[i]) : v.padStart(widths[i]))).join('  ');
  return [line(head), ...cells.map(line)].join('\n');
}

async function main(): Promise<number> {
  const [key] = process.argv.slice(2);
  const exercise = key ? exercises[key] : undefined;
  if (!exercise) {
    console.error(USAGE);
    return 1;
  }
  const results = readRawResults(key);
  if (!results) {
    console.error(`No ${path.relative(process.cwd(), path.join(resultsDir(key), 'results.json'))}: run "npm run grade -- ${key}" first`);
    return 1;
  }
  const edits = loadEdits(key);
  if (!edits) console.log(`No hand edits yet (${path.relative(process.cwd(), editsFile(key))}): every suggestion is pending.\n`);
  const rows = calibration(results, edits, exercise.comments);
  if (!rows.length) {
    console.log('No comments were given or suggested.');
    return 0;
  }
  console.log(calibrationTable(rows));
  const sum = (field: 'suggested' | 'accepted' | 'rejected' | 'pending') => rows.reduce((n, r) => n + r[field], 0);
  console.log(`\nAI suggestions: ${sum('suggested')} (${sum('accepted')} accepted, ${sum('rejected')} rejected, ${sum('pending')} pending) in ${results.length} result(s)`);
  return 0;
}

if (require.main === module) {
  main().then(
    (code) => process.exit(code),
    (error) => {
      console.error(error instanceof Error ? error.message : error);
      process.exit(1);
    },
  );
}
