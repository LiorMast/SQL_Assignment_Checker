import fs from 'node:fs';
import path from 'node:path';
import { MIRROR_DIR } from '../../tools/moodle-local/live';
import { copyExercise, gradingUrl, mails, mirrorEnv, notifications, rebuildMirror, runAssignCron, runCli, startMirror, syncMirror, waiting } from '../../tools/moodle-local/mirror';
import { surveyMoodle } from '../../tools/moodle-local/survey';
import { writeFileAtomic } from '../files';
import { resultsDir } from '../paths';
import type { MoodleReader } from './client';
import type { GradingRow } from './grading-page';
import { PLAN_ID, prepare, type GradingPage, type Mode, type Plan, type PublishLog } from './publish';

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
  /** The mirror's grading page of the assignment in each course (its address on this PC). */
  pages: GradingPage[];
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

/** The mirror's own data root for a dry run: copies of the exercise's data, removed afterwards. */
const SCRATCH = path.join(MIRROR_DIR, 'dry-run');
const publishFile = (ex: string, name: string) => path.join(SCRATCH, 'results', ex, 'moodle-publish', name);

/**
 * Publishes the plan `planId` (its chosen groups, or every ready one) on the local mirror instead of the live site.
 * The live site only gets GETs (`client` can only read): the publish's own checks, then its grading tables, which are
 * copied into the running mirror (or, with `rebuild`, a fresh survey the mirror is rebuilt from). The publish then
 * runs on the mirror as a child process whose data root is a copy, so the client there refuses the live site and the
 * real plan stays as it is. Writes the report next to the plan.
 */
export async function dryRun(ex: string, planId: string, groupIds: string[] | undefined, client: MoodleReader, options: { rebuild: boolean }, log: (line: string) => void = () => {}): Promise<DryRun> {
  const { saved, ids, courses } = await prepare(ex, planId, groupIds, client, log);
  if (options.rebuild) {
    log('Surveying the live Moodle (read-only) and rebuilding the local Moodle from it: a few minutes');
    rebuildMirror(await surveyMoodle(client, log));
  } else {
    const { username } = mirrorEnv();
    log('Copying the live grading tables into the local Moodle');
    startMirror();
    log(syncMirror([...courses.values()], username));
  }

  fs.rmSync(SCRATCH, { recursive: true, force: true });
  fs.mkdirSync(SCRATCH, { recursive: true });
  try {
    copyExercise(ex, SCRATCH);
    const child = (what: string, ...args: string[]) => {
      const r = runCli(SCRATCH, 'grader/publish.ts', ex, ...args);
      if (r.code !== 0) throw new Error(`the ${what} on the local Moodle failed:\n${r.out.trim()}`);
    };
    const readJson = <T>(name: string) => JSON.parse(fs.readFileSync(publishFile(ex, name), 'utf8')) as T;
    const report: DryRun = {
      planId,
      mode: saved.mode,
      at: new Date().toISOString(),
      rebuilt: options.rebuild,
      pages: [...courses.values()].map((c) => ({ dept: c.plan.dept, url: gradingUrl(c.plan.cmid) })),
      differences: [],
      messages: [],
      groups: [],
      notified: { waiting: 0, notifications: 0, emails: 0 },
    };

    child('preview', '--mode', saved.mode);
    const local = readJson<Plan>('plan.json');
    report.differences = planDifferences(saved, local, ids);
    if (!report.differences.length) {
      runAssignCron(); // anything already waiting is sent now, so what follows counts only this publish
      const before = { notifications: notifications(), emails: mails() };
      // A publish whose own check finds a member without the values exits 1 and still writes its log: that is a result.
      const published = runCli(SCRATCH, 'grader/publish.ts', ex, '--confirm', local.id, '--groups', ids.join(','));
      if (!fs.existsSync(publishFile(ex, `log-${local.id}.json`))) throw new Error(`the publish on the local Moodle failed:\n${published.out.trim()}`);
      const publishLog = readJson<PublishLog>(`log-${local.id}.json`);
      // Only the exercise's assignments: the sync cleared their flags, so any grade waiting there is this publish's.
      // A stale flag elsewhere on the mirror (the assign cron mails only the last day's grades) is no one's alarm.
      report.notified.waiting = waiting([...courses.values()].map((c) => c.plan.cmid));
      runAssignCron();
      report.notified.notifications = notifications() - before.notifications;
      report.notified.emails = mails() - before.emails;
      child('preview after the publish', '--mode', saved.mode);
      report.messages = publishLog.messages;
      report.groups = reportGroups(saved, publishLog, readJson<Plan>('plan.json'));
    }
    writeFileAtomic(dryRunFile(ex, planId), JSON.stringify(report, null, 2));
    return report;
  } finally {
    fs.rmSync(SCRATCH, { recursive: true, force: true });
  }
}
