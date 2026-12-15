import fs from 'node:fs';
import path from 'node:path';
import { resultsDir } from '../paths';
import type { GradingRow } from './grading-page';
import { PLAN_ID, type Mode, type Plan, type PublishLog } from './publish';

/**
 * A dry run of a publish (docs/superpowers/specs/2026-12-15-moodle-publish-design.md, "Dry run"): the live grading
 * tables are copied into the local mirror, the plan is published there, and the report says what each member got and
 * whether anyone was notified. The live site only gets GETs.
 */

/** What a student's row in Moodle holds. */
export type RowValue = Pick<GradingRow, 'grade' | 'comments' | 'feedbackFiles'>;

export interface DryRunStudent {
  name: string;
  dept: string;
  /** The row on the live site before publishing. */
  before?: RowValue;
  /** The row on the mirror after publishing. */
  after?: RowValue;
  ok: boolean;
  problem?: string;
}

export interface DryRun {
  planId: string;
  mode: Mode;
  at: string;
  /** Whether the mirror was rebuilt from a fresh survey (--rebuild), rather than synced. */
  rebuilt: boolean;
  /** The mirror's grading page of the assignment in each course. */
  pages: { dept: string; url: string }[];
  /** Where the mirror's preview differed from the live one. When there are any, nothing was published on the mirror. */
  differences: string[];
  /** What the mirror answered to each save. */
  messages: string[];
  groups: { id: string; ok: boolean; students: DryRunStudent[] }[];
  /** After the publish and the assign cron: grades waiting to be mailed, new notifications, new emails. */
  notified: { waiting: number; notifications: number; emails: number };
}

export const dryRunFile = (ex: string, planId: string) => path.join(resultsDir(ex), 'moodle-publish', `dry-run-${planId}.json`);

/** The plan's dry-run report; undefined when there is none. */
export function loadDryRun(ex: string, planId: string): DryRun | undefined {
  if (!PLAN_ID.test(planId)) return undefined;
  const file = dryRunFile(ex, planId);
  return fs.existsSync(file) ? (JSON.parse(fs.readFileSync(file, 'utf8')) as DryRun) : undefined;
}

const MEMBER_FIELDS = ['name', 'participantId', 'dept', 'userid', 'change'] as const;
const ROW_FIELDS = ['grade', 'comments', 'feedbackFiles', 'modified', 'attempt'] as const;
const GROUP_FIELDS = ['status', 'reasons', 'grade', 'comments'] as const;

/** Where the mirror's preview of the chosen groups differs from the live one: one line per field. */
export function planDifferences(live: Plan, local: Plan, ids: string[]): string[] {
  const lines: string[] = [];
  const differ = (where: string, field: string, a: unknown, b: unknown) => {
    if (JSON.stringify(a) !== JSON.stringify(b)) lines.push(`${where}: ${field}: live ${JSON.stringify(a ?? null)}, local ${JSON.stringify(b ?? null)}`);
  };
  for (const id of ids) {
    const a = live.groups.find((g) => g.id === id);
    const b = local.groups.find((g) => g.id === id);
    if (!a) continue;
    if (!b) {
      lines.push(`${id}: not in the local preview`);
      continue;
    }
    for (const f of GROUP_FIELDS) differ(id, f, a[f], b[f]);
    differ(id, 'members', a.students.length, b.students.length);
    a.students.forEach((s, i) => {
      const t = b.students[i];
      if (!t) return;
      const where = `${id} ${s.name}`;
      for (const f of MEMBER_FIELDS) differ(where, f, s[f], t[f]);
      for (const f of ROW_FIELDS) differ(where, `moodle.${f}`, s.moodle?.[f], t.moodle?.[f]);
    });
  }
  return lines;
}

const rowValue = (moodle: RowValue | undefined): RowValue | undefined => moodle && { grade: moodle.grade, comments: moodle.comments, feedbackFiles: moodle.feedbackFiles };

/** The report's groups: each member's row before (the live plan) and after (the mirror's second preview), and the publisher's own check. */
export function reportGroups(live: Plan, log: PublishLog, after: Plan): DryRun['groups'] {
  return log.groups.map((g) => {
    const before = live.groups.find((x) => x.id === g.id);
    const now = after.groups.find((x) => x.id === g.id);
    const find = (p: typeof before, s: { name: string; dept: string }) => p?.students.find((x) => x.name === s.name && x.dept === s.dept)?.moodle;
    return {
      id: g.id,
      ok: g.ok,
      students: g.students.map((s) => ({
        name: s.name,
        dept: s.dept,
        before: rowValue(find(before, s)),
        after: rowValue(find(now, s)),
        ok: s.ok,
        ...(s.problem ? { problem: s.problem } : {}),
      })),
    };
  });
}
