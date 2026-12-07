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
import { loadManifest } from './manifest';
import { resolveMembers } from './moodle/members';
import { ROOT, workDir } from './paths';
import { runPool } from './pool';
import { prepare } from './prepare/prepare';
import type { Submission } from './types';

const USAGE = `Usage: npm run grade -- <exercise> [--student <subId>] [--refresh-ai] [--skip-ai] [Playwright options, e.g. --workers=4]

  exercises: ${Object.keys(exercises).join(', ')}

  npm run grade -- ex1                      prepare and grade every submission in exercises/ex1/הגשות/
  npm run grade -- ex1 --student 123456     re-grade one submission and keep the others' results; prepare runs
                                            only when its work folder is missing
  npm run grade -- ex1 --refresh-ai         ask the AI again instead of using its cached answers
  npm run grade -- ex1 --skip-ai            no AI: the DDL is taken from the pages, and the AI's part goes to manual review`;

/** Submission IDs: a Moodle participant ID, or m + digits for a manual one. */
const SUBMISSION_ID = /^m?\d{3,9}$/;
/** SQL runs in flight (the sandbox itself runs one at a time; this overlaps the reading and the dialect fallback). */
const SQL_CONCURRENCY = 4;

type AiOptions = { refresh: boolean; skipAi: boolean };

async function main(): Promise<number> {
  const [exercise, ...rest] = process.argv.slice(2);
  if (!exercise || !exercises[exercise]) {
    console.error(USAGE);
    return 1;
  }
  const take = (flag: string) => {
    const at = rest.indexOf(flag);
    if (at >= 0) rest.splice(at, 1);
    return at >= 0;
  };
  const ai: AiOptions = { refresh: take('--refresh-ai'), skipAi: take('--skip-ai') };
  const at = rest.indexOf('--student');
  const student = at >= 0 ? rest.splice(at, 2)[1] : undefined;
  if (at >= 0 && !SUBMISSION_ID.test(student ?? '')) {
    console.error(USAGE);
    return 1;
  }

  const lock = tryLock(exercise, 'grade');
  if ('heldBy' in lock) {
    console.error(busyMessage(exercise, lock.heldBy));
    return 1;
  }
  try {
    return await grade(exercise, student, ai, rest);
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

/**
 * The submissions to grade. With --student: that one as the last prepare left it, without preparing again (prepare
 * rebuilds .work/<ex>/ for everyone, which loses the other submissions' artifacts), unless its work folder is missing.
 */
async function submissions(exercise: string, student: string | undefined): Promise<Submission[] | undefined> {
  const prepared = student && fs.existsSync(path.join(workDir(exercise), student)) ? loadManifest(exercise).find((s) => s.id === student) : undefined;
  if (prepared) return [prepared];
  const { submissions: all, warnings } = await prepare(exercise);
  console.log(`Prepared ${all.length} submission(s) from exercises/${exercise}/הגשות/`);
  for (const warning of warnings) console.warn(`  ! ${warning}`);
  if (!all.length) {
    console.error(`Nothing to grade: put the Moodle download in exercises/${exercise}/הגשות/ (or a folder in manual-submissions/${exercise}/)`);
    return undefined;
  }
  if (!student) return all;
  const one = all.find((s) => s.id === student);
  if (!one) console.error(`No submission with ID ${student}`);
  return one && [one];
}

/** prepare → extract → members → SQL → AI review, then Playwright grades from their artifacts. */
async function grade(exercise: string, student: string | undefined, ai: AiOptions, rest: string[]): Promise<number> {
  // A broken edits file would only fail when the reports are written, after the whole run.
  loadEdits(exercise);
  const started = Date.now();
  const prepared = await submissions(exercise, student);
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
  const run = spawnSync(process.execPath, [require.resolve('@playwright/test/cli'), 'test', `--project=${exercise}`, ...grep, ...rest], {
    cwd: ROOT,
    stdio: 'inherit',
    env: { ...process.env, GRADER_EXERCISE: exercise, GRADER_PARTIAL: student ? '1' : '' },
  });
  console.log(`Total: ${duration(Date.now() - started)}`);
  // Every deduction is a failed test, so exit code 1 is the normal outcome of a grading run.
  return run.status === 0 || run.status === 1 ? 0 : (run.status ?? 1);
}

main().then(
  (code) => process.exit(code),
  (error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  },
);
