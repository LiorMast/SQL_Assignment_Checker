import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { pipelines } from '../exercises/pipelines';
import { exercises } from '../exercises/registry';
import { extractAll } from './ai/extract';
import { reviewAll } from './ai/review';
import { aiStats } from './ai/run';
import { loadEdits } from './edits';
import { firstLine } from './grader';
import { busyMessage, tryLock } from './lock';
import { loadManifest, SUBMISSION_ID } from './manifest';
import { resolveMembers } from './moodle/members';
import { manualDir, resultsDir, ROOT, workDir } from './paths';
import { runPool } from './pool';
import { prepare } from './prepare/prepare';
import type { Submission } from './types';

const USAGE = `Usage: npm run grade -- <exercise> [--student <subId>] [--refresh-ai] [--skip-ai] [--workers=<n>]

  exercises: ${Object.keys(exercises).join(', ')}

  npm run grade -- ex1                      prepare and grade every submission in exercises/ex1/הגשות/
  npm run grade -- ex1 --student 123456     re-grade one submission as the last full grade prepared it, and keep the
                                            others' results (a new or changed manual submission needs a full grade)
  npm run grade -- ex1 --refresh-ai         ask the AI again instead of using its cached answers
  npm run grade -- ex1 --skip-ai            no AI: Ex1's DDL is taken from the pages (a query exercise's answers can't
                                            be), and the AI's part goes to manual review
  npm run grade -- ex1 --workers=4          Playwright's number of workers`;

/** SQL runs in flight (the sandbox itself runs one at a time; this overlaps the reading and the dialect fallback). */
const SQL_CONCURRENCY = 4;

type AiOptions = { refresh: boolean; skipAi: boolean };
interface Options {
  student?: string;
  ai: AiOptions;
  /** Passed on to Playwright. */
  playwright: string[];
}

/** The options after the exercise, or the first argument that isn't one (the run then stops before any work). */
function parseOptions(args: string[]): Options | { unknown: string } {
  const o: Options = { ai: { refresh: false, skipAi: false }, playwright: [] };
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--refresh-ai') o.ai.refresh = true;
    else if (arg === '--skip-ai') o.ai.skipAi = true;
    else if (arg === '--student' && SUBMISSION_ID.test(args[i + 1] ?? '')) o.student = args[++i];
    else if (/^--workers=\d+$/.test(arg)) o.playwright.push(arg);
    else return { unknown: arg };
  }
  return o;
}

async function main(): Promise<number> {
  const [exercise, ...args] = process.argv.slice(2);
  if (!exercise || !exercises[exercise]) {
    console.error(USAGE);
    return 1;
  }
  const options = parseOptions(args);
  if ('unknown' in options) {
    console.error(`Invalid argument: ${options.unknown}\n\n${USAGE}`);
    return 1;
  }

  const lock = tryLock(exercise, 'grade');
  if ('heldBy' in lock) {
    console.error(busyMessage(exercise, lock.heldBy));
    return 1;
  }
  try {
    return await grade(exercise, options);
  } finally {
    lock.release();
  }
}

const duration = (ms: number) => {
  const s = Math.round(ms / 1000);
  return `${Math.floor(s / 60)}m${String(s % 60).padStart(2, '0')}s`;
};

async function stage(name: string, run: () => Promise<unknown>): Promise<void> {
  const started = Date.now();
  await run();
  console.log(`${name}: done in ${duration(Date.now() - started)}\n`);
}

/** Every submission, prepared again: prepare rebuilds .work/<ex>/ for everyone. */
async function prepareAll(exercise: string): Promise<Submission[] | undefined> {
  const { submissions: all, warnings } = await prepare(exercise);
  console.log(`Prepared ${all.length} submission(s) from exercises/${exercise}/הגשות/`);
  for (const warning of warnings) console.warn(`  ! ${warning}`);
  if (all.length) return all;
  console.error(`Nothing to grade: put the Moodle download in exercises/${exercise}/הגשות/ (or a folder in manual-submissions/${exercise}/)`);
  return undefined;
}

/** The newest mtime in a folder, itself and everything under it: a file added, replaced or removed changes it. */
function newestChange(dir: string): number {
  const entries = fs.readdirSync(dir, { recursive: true }).map((f) => path.join(dir, String(f)));
  return Math.max(...[dir, ...entries].map((f) => fs.lstatSync(f).mtimeMs));
}

/**
 * --student's submission as the last full grade prepared it. Preparing again would rebuild .work/<ex>/ for everyone,
 * losing the other submissions' artifacts and members, so this never prepares: a submission that wasn't prepared, or
 * whose manual folder (manual-submissions/<ex>/<participant ID>, or <ID number> for m<ID number>) changed since, is
 * the reason (English) it can't be graded alone.
 */
function preparedOne(exercise: string, id: string): Submission | { refused: string } {
  const dir = path.join(workDir(exercise), id);
  const sub = fs.existsSync(dir) ? loadManifest(exercise).find((s) => s.id === id) : undefined;
  if (!sub) return { refused: `Submission ${id} has not been prepared` };
  const folder = id.replace(/^m/, '');
  const manual = path.join(manualDir(exercise), folder);
  if (fs.statSync(manual, { throwIfNoEntry: false })?.isDirectory() && newestChange(manual) > fs.statSync(dir).mtimeMs) {
    return { refused: `manual-submissions/${exercise}/${folder}/ changed after submission ${id} was prepared` };
  }
  return sub;
}

/** prepare → extract → members → SQL → AI review, then Playwright grades from their artifacts. */
async function grade(exercise: string, { student, ai, playwright }: Options): Promise<number> {
  // A broken edits file would only fail when the reports are written, after the whole run.
  loadEdits(exercise);
  const started = Date.now();
  let prepared: Submission[] | undefined;
  if (student) {
    const one = preparedOne(exercise, student);
    if ('refused' in one) {
      console.error(`${one.refused}. Run a full grade first (npm run grade -- ${exercise}); AI answers are cached.`);
      return 1;
    }
    prepared = [one];
  } else {
    prepared = await prepareAll(exercise);
  }
  if (!prepared) return 1;
  await stage('extract', () => extractAll(exercise, prepared, ai));
  const subs = resolveMembers(exercise, prepared);
  const gradable = subs.filter((s) => s.mainPdf && !s.error);
  await stage('sql', () =>
    // runSql writes its own failures as review reasons; this only keeps one submission's surprise from stopping the rest.
    runPool(gradable, SQL_CONCURRENCY, (s) => pipelines[exercise].runSql(s).catch((error) => console.error(`sql ${s.id}: ${firstLine(error)}`))),
  );
  await stage('review', () => reviewAll(exercise, subs, ai));
  console.log(`AI: ${aiStats.calls} call(s); stages done in ${duration(Date.now() - started)}`);

  const grep = student ? ['--grep', `${student.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`] : [];
  const run = spawnSync(process.execPath, [require.resolve('@playwright/test/cli'), 'test', `--project=${exercise}`, ...grep, ...playwright], {
    cwd: ROOT,
    stdio: 'inherit',
    env: { ...process.env, GRADER_EXERCISE: exercise, GRADER_PARTIAL: student ? '1' : '' },
  });
  console.log(`Total: ${duration(Date.now() - started)}`);
  if (run.status === 0) return 0;
  // Every deduction is a failed test, so exit code 1 is the normal outcome of a grading run, once the reporter wrote
  // the results. Without them it is Playwright's own failure (a bad option, a test file that doesn't compile).
  const results = path.join(resultsDir(exercise), 'results.json');
  if (run.status === 1 && fs.existsSync(results) && fs.statSync(results).mtimeMs >= started) return 0;
  console.error('The grade run produced no results: Playwright failed before the grading finished (see its output above).');
  return run.status ?? 1;
}

main().then(
  (code) => process.exit(code),
  (error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  },
);
