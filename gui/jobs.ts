import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { exercises } from '../exercises/registry';
import { busyMessage, lockedBy } from '../grader/lock';
import { SUBMISSION_ID } from '../grader/manifest';
import { MODES, PLAN_ID, type Mode } from '../grader/moodle/publish';
import { DATA_ROOT, resultsDir, ROOT } from '../grader/paths';
import type { EventHub, JobKind, JobSummary } from './events';
import { HttpError } from './http';

/**
 * Runs the pipeline's command-line steps as child processes: one job at a time, the output streamed
 * to the pages (`job-line` events) and kept in a log file. The command line is built from an
 * allowlist (`jobArgs`): no shell, and every option is validated before it reaches a script.
 */

export const JOB_KINDS: readonly JobKind[] = ['fetch', 'grade', 'report', 'publish', 'selftest'];

export interface JobOptions {
  student?: string;
  refreshAi?: boolean;
  skipAi?: boolean;
  /** publish: a preview in this mode… */
  mode?: string;
  /** …or the plan to publish, with the groups (submission IDs) the grader chose… */
  planId?: string;
  groups?: string[];
  /** …on the local Moodle mirror instead (a dry run), rebuilt first with `rebuild`. */
  dryRun?: boolean;
  rebuild?: boolean;
}

const bad = (message: string) => new HttpError(400, message);

function stringOption(value: unknown, label: string): string | undefined {
  if (value === undefined || value === null || value === '') return undefined;
  if (typeof value !== 'string') throw bad(`${label}: ערך לא תקין`);
  return value.trim();
}

/** The script and arguments for a job, validated against the allowlist; throws HttpError(400, Hebrew) for anything else. */
export function jobArgs(kind: JobKind, exercise: string | undefined, o: JobOptions = {}): { script: string; args: string[] } {
  if (!JOB_KINDS.includes(kind)) throw bad('סוג פעולה לא מוכר');
  if (kind === 'selftest') return { script: require.resolve('@playwright/test/cli'), args: ['test', '--project=selftest'] };
  if (!exercise || !Object.hasOwn(exercises, exercise)) throw bad('חסר תרגיל תקין');
  if (kind === 'fetch') return { script: path.join(ROOT, 'grader', 'fetch.ts'), args: [exercise] };
  if (kind === 'report') return { script: path.join(ROOT, 'grader', 'report.ts'), args: [exercise] };
  if (kind === 'publish') return { script: path.join(ROOT, 'grader', 'publish.ts'), args: [exercise, ...publishArgs(o)] };

  // grade
  const args = [exercise];
  const student = stringOption(o.student, 'הגשה');
  if (student !== undefined) {
    if (!SUBMISSION_ID.test(student)) throw bad('מזהה ההגשה אינו תקין');
    args.push('--student', student);
  }
  if (o.refreshAi === true) args.push('--refresh-ai');
  if (o.skipAi === true) args.push('--skip-ai');
  return { script: path.join(ROOT, 'grader', 'cli.ts'), args };
}

/** An on/off option: only true turns it on. */
function flagOption(value: unknown, label: string): boolean {
  if (value === undefined || value === null || value === false) return false;
  if (value !== true) throw bad(`${label}: ערך לא תקין`);
  return true;
}

/**
 * A preview (`--mode`) or a publish of a plan's chosen groups (`--confirm … --groups …`), never both. A publish may be
 * a dry run on the local mirror (`--dry-run`, after a rebuild with `--rebuild`).
 */
function publishArgs(o: JobOptions): string[] {
  const mode = stringOption(o.mode, 'מצב');
  const planId = stringOption(o.planId, 'תוכנית');
  const dryRun = flagOption(o.dryRun, 'הרצת ניסיון');
  const rebuild = flagOption(o.rebuild, 'בנייה מחדש');
  if (rebuild && !dryRun) throw bad('בנייה מחדש של המודל המקומי היא רק בהרצת ניסיון');
  if (mode !== undefined && planId === undefined && o.groups === undefined) {
    if (dryRun) throw bad('הרצת ניסיון היא של תוכנית שנבחרה');
    if (!MODES.includes(mode as Mode)) throw bad('מצב פרסום לא מוכר');
    return ['--mode', mode];
  }
  if (planId === undefined || mode !== undefined) throw bad('יש לבחור תצוגה מקדימה או פרסום של תוכנית');
  if (!PLAN_ID.test(planId)) throw bad('מזהה התוכנית אינו תקין');
  const groups = o.groups;
  if (!Array.isArray(groups) || !groups.length || !groups.every((g) => typeof g === 'string' && SUBMISSION_ID.test(g))) throw bad('רשימת הקבוצות אינה תקינה');
  return ['--confirm', planId, '--groups', groups.join(','), ...(dryRun ? ['--dry-run'] : []), ...(rebuild ? ['--rebuild'] : [])];
}

export interface Resolved {
  file: string;
  args: string[];
}

/** The real command: node running tsx on the script (or Playwright's CLI for the self-tests). */
export function defaultResolve(kind: JobKind, exercise: string | undefined, options: JobOptions): Resolved {
  const { script, args } = jobArgs(kind, exercise, options);
  if (kind === 'selftest') return { file: process.execPath, args: [script, ...args] };
  return { file: process.execPath, args: [require.resolve('tsx/cli'), script, ...args] };
}

const KIND_LABEL: Record<JobKind, string> = {
  fetch: 'הורדה ממודל',
  grade: 'בדיקה',
  report: 'עדכון דוחות',
  publish: 'פרסום למודל',
  selftest: 'בדיקות עצמיות',
};

const MAX_LINES = 5000;
const KEEP_JOBS = 20;
const KILL_AFTER_MS = 5000;

const defaultLogsDir = (exercise?: string) => (exercise ? path.join(resultsDir(exercise), 'logs') : path.join(DATA_ROOT, 'results', 'logs'));

const pad = (n: number) => String(n).padStart(2, '0');
const stamp = (d: Date) => `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;

interface Job {
  summary: JobSummary;
  lines: string[];
  child: ChildProcess;
  log: fs.WriteStream | undefined;
  stopRequested: boolean;
  killTimer?: ReturnType<typeof setTimeout>;
  closed: Promise<void>;
}

export interface JobRunnerOptions {
  /** Where a job's log file goes; the default is results/<ex>/logs (results/logs without an exercise). */
  logsDir?: (exercise?: string) => string;
}

export class JobRunner {
  private readonly jobs: Job[] = [];
  private counter = 0;
  private readonly logsDir: (exercise?: string) => string;

  constructor(
    private readonly hub: EventHub,
    private readonly resolve: (kind: JobKind, exercise: string | undefined, options: JobOptions) => Resolved = defaultResolve,
    options: JobRunnerOptions = {},
  ) {
    this.logsDir = options.logsDir ?? defaultLogsDir;
  }

  private running(): Job | undefined {
    return this.jobs.find((j) => j.summary.status === 'running');
  }

  start(kind: JobKind, exercise: string | undefined, options: JobOptions = {}): JobSummary {
    const running = this.running();
    if (running) throw new HttpError(409, `כבר רצה פעולה: ${running.summary.label}. אפשר להפעיל פעולה חדשה כשתסתיים.`);
    // An exercise name becomes a path (lock, log folder): only a plain key is allowed, for every kind.
    if (exercise !== undefined && !Object.hasOwn(exercises, exercise)) throw bad('שם תרגיל לא תקין');
    // The self-tests belong to no exercise (their log goes to results/logs).
    if (kind === 'selftest') exercise = undefined;
    // The options are checked first: a bad request is a 400 whether or not the exercise is busy.
    const { file, args } = this.resolve(kind, exercise, options);
    if (exercise) {
      const holder = lockedBy(exercise);
      if (holder) throw new HttpError(409, busyMessage(exercise, holder));
    }

    const startedAt = new Date();
    const id = `${startedAt.getTime().toString(36)}-${++this.counter}`;
    const summary: JobSummary = {
      id,
      kind,
      ...(exercise ? { exercise } : {}),
      label: exercise ? `${KIND_LABEL[kind]} · ${exercise}` : KIND_LABEL[kind],
      startedAt: startedAt.toISOString(),
      status: 'running',
    };
    const child = spawn(file, args, { cwd: ROOT, detached: true, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, FORCE_COLOR: '0' } });
    const job: Job = { summary, lines: [], child, log: this.openLog(kind, exercise, startedAt), stopRequested: false, closed: Promise.resolve() };
    this.jobs.push(job);
    while (this.jobs.length > KEEP_JOBS) this.jobs.shift();

    const feed = (stream: NodeJS.ReadableStream) => {
      let rest = '';
      stream.setEncoding('utf8');
      stream.on('data', (chunk: string) => {
        const parts = (rest + chunk).split(/\r?\n/);
        rest = parts.pop() ?? '';
        for (const line of parts) this.addLine(job, line);
      });
      stream.on('end', () => {
        if (rest) this.addLine(job, rest);
        rest = '';
      });
    };
    feed(child.stdout!);
    feed(child.stderr!);

    job.closed = new Promise<void>((resolve) => {
      let finished = false;
      const finish = (code: number | null, error?: Error) => {
        if (finished) return;
        finished = true;
        clearTimeout(job.killTimer);
        if (error) this.addLine(job, `could not start: ${error.message}`);
        if (job.stopRequested) this.killGroup(child, 'SIGKILL'); // browsers the step left behind
        summary.endedAt = new Date().toISOString();
        if (code !== null) summary.exitCode = code;
        summary.status = job.stopRequested ? 'stopped' : code === 0 ? 'done' : 'failed';
        job.log?.end();
        this.hub.broadcast({ type: 'job', job: { ...summary } });
        resolve();
      };
      child.once('error', (error) => finish(null, error));
      child.once('close', (code) => finish(code));
    });
    this.hub.broadcast({ type: 'job', job: { ...summary } });
    return { ...summary };
  }

  stop(id: string): void {
    const job = this.jobs.find((j) => j.summary.id === id);
    if (!job) throw new HttpError(404, 'אין פעולה כזו');
    if (job.summary.status !== 'running') return;
    this.terminate(job);
  }

  /** Stops the running job (if any) and waits for it; for the server's shutdown. */
  async close(): Promise<void> {
    const job = this.running();
    if (!job) return;
    this.terminate(job);
    await job.closed;
  }

  list(): JobSummary[] {
    return this.jobs.map((j) => ({ ...j.summary })).reverse();
  }

  get(id: string): JobSummary & { lines: string[] } {
    const job = this.jobs.find((j) => j.summary.id === id);
    if (!job) throw new HttpError(404, 'אין פעולה כזו');
    return { ...job.summary, lines: [...job.lines] };
  }

  private terminate(job: Job): void {
    if (job.stopRequested) return;
    job.stopRequested = true;
    this.killGroup(job.child, 'SIGTERM');
    job.killTimer = setTimeout(() => this.killGroup(job.child, 'SIGKILL'), KILL_AFTER_MS);
  }

  /** Signals the child's whole process group (the child is its leader: it was spawned detached). */
  private killGroup(child: ChildProcess, signal: NodeJS.Signals): void {
    if (!child.pid) return;
    try {
      process.kill(-child.pid, signal);
    } catch {
      /* already gone */
    }
  }

  private addLine(job: Job, line: string): void {
    job.lines.push(line);
    if (job.lines.length > MAX_LINES) job.lines.splice(0, job.lines.length - MAX_LINES);
    job.log?.write(`${line}\n`);
    this.hub.broadcast({ type: 'job-line', id: job.summary.id, line });
  }

  private openLog(kind: JobKind, exercise: string | undefined, at: Date): fs.WriteStream | undefined {
    try {
      const dir = this.logsDir(exercise);
      fs.mkdirSync(dir, { recursive: true });
      const stream = fs.createWriteStream(path.join(dir, `${stamp(at)}-${kind}.log`));
      stream.on('error', (error) => console.error('writing the job log failed:', error));
      return stream;
    } catch (error) {
      console.error('opening the job log failed:', error);
      return undefined;
    }
  }
}
