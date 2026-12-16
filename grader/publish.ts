import fs from 'node:fs';
import { parseArgs } from 'node:util';
import { envValue } from './env';
import { busyMessage, tryLock } from './lock';
import { MoodleClient } from './moodle/client';
import { COURSES } from './moodle/fetch';
import { SUBMISSION_ID } from './manifest';
import { dryRun, dryRunFile, type DryRun, type RowValue } from './moodle/dry-run';
import { logFile, MODES, PLAN_ID, preview, publish, type Mode, type Plan, type PlanGroup, type PublishLog } from './moodle/publish';
import { materialDir } from './paths';

const USAGE = `Usage: npm run publish -- <exercise> --mode grade|comments|pdf
       npm run publish -- <exercise> --confirm <plan id> [--groups <submission id>,…]
       npm run publish -- <exercise> --confirm <plan id> --dry-run [--groups …] [--rebuild]

  Publishes the exercise's grades to Moodle (courses ${COURSES.map((c) => c.id).join(' and ')}), with no notification to students.
  --mode previews: it only reads Moodle, and writes the plan to results/<exercise>/moodle-publish/plan.json.
    grade     the grade only (Moodle's comments are left as they are)
    comments  the grade and the comments, one per line
    pdf       the grade and the checked PDF as a feedback file
  --confirm publishes that plan: every ready group, or only --groups. Every member of a group gets its grade.
  --dry-run publishes that plan on the local Moodle mirror instead (tools/moodle-local/). It copies the live grading
    tables into the mirror (the live site is only read), publishes there, and reports what each member got and
    whether anyone was notified. The plan stays as it is. --rebuild rebuilds the mirror from a fresh survey of the
    live site first (a few minutes).
  Needs MOODLE_USERNAME and MOODLE_PASSWORD in .env.`;

const MODE_TEXT: Record<Mode, string> = { grade: 'the grade only', comments: 'the grade and the comments', pdf: 'the grade and the checked PDF' };
const names = (g: PlanGroup) => g.students.map((s) => s.name).join(', ');

function printPlan(plan: Plan): void {
  const by = (status: PlanGroup['status']) => plan.groups.filter((g) => g.status === status);
  const ready = by('ready');
  console.log(`\nPlan ${plan.id}: ${MODE_TEXT[plan.mode]}`);
  const section = (title: string, groups: PlanGroup[], line: (g: PlanGroup) => string[]) => {
    if (!groups.length) return;
    console.log(`\n${title} (${groups.length}):`);
    for (const g of groups) for (const [i, l] of line(g).entries()) console.log(i ? `      ${l}` : `  ${g.id}  ${l}`);
  };
  section('Ready', ready, (g) => [`${names(g)}  → ${g.grade}`]);
  section('Unchanged: Moodle already has them', by('unchanged'), (g) => [names(g)]);
  section('Held: a member cannot be placed in Moodle; fix the members in the grades tab', by('held'), (g) => [names(g), ...g.reasons]);
  section('Skipped: not checked yet', by('skipped'), (g) => [`${names(g)}: ${g.reasons.join('; ')}`]);
  if (!ready.length) {
    console.log('\nNothing to publish.');
    return;
  }
  const students = ready.reduce((n, g) => n + g.students.length, 0);
  console.log(`\nTo publish the ${ready.length} ready group(s) (${students} student(s)), with no notification to students:`);
  console.log(`  npm run publish -- ${plan.ex} --confirm ${plan.id}`);
}

/** A row as the dry run's report shows it: the grade, then whether comments or files are there. */
function cell(v: RowValue | undefined): string {
  if (!v) return 'not on the grading table';
  return [v.grade || 'no grade', v.comments ? 'comments' : '', v.feedbackFiles.length ? `files: ${v.feedbackFiles.join(', ')}` : ''].filter(Boolean).join(', ');
}

/** Prints the dry run's report; true when it found nothing wrong. */
function printDryRun(ex: string, report: DryRun): boolean {
  console.log(`\nDry run of plan ${report.planId} (${MODE_TEXT[report.mode]}) on the local Moodle, ${report.rebuilt ? 'rebuilt from a fresh survey of' : 'synced from'} the live site`);
  if (report.differences.length) {
    console.log('\nThe local Moodle differs from the live site, so nothing was published there:');
    for (const d of report.differences) console.log(`  ${d}`);
    console.log('Run the dry run again with --rebuild.');
    return false;
  }
  for (const m of report.messages) console.log(`Local Moodle: ${m}`);
  for (const g of report.groups) {
    console.log(`${g.ok ? 'ok        ' : 'PROBLEM   '}  ${g.id}`);
    for (const s of g.students) console.log(`      ${s.name} (${s.dept}): ${cell(s.before)}  →  ${cell(s.after)}${s.problem ? `   PROBLEM: ${s.problem}` : ''}`);
  }
  const n = report.notified;
  const quiet = n.waiting + n.notifications + n.emails === 0;
  console.log(`\n${quiet ? 'No one notified' : 'NOTIFIED'}: ${n.waiting} waiting to be mailed, ${n.notifications} notification(s), ${n.emails} email(s).`);
  console.log('Local grading pages (the teacher login is in .cache/moodle-local/env):');
  for (const p of report.pages) console.log(`  ${p.dept}: ${p.url}`);
  console.log(`Report: ${dryRunFile(ex, report.planId)}`);
  return quiet && report.groups.every((g) => g.ok);
}

function printLog(ex: string, log: PublishLog): boolean {
  for (const m of log.messages) console.log(m);
  for (const g of log.groups) {
    console.log(`${g.ok ? 'ok        ' : 'INCOMPLETE'}  ${g.id}  ${g.students.map((s) => s.name).join(', ')}`);
    for (const s of g.students.filter((x) => !x.ok)) console.log(`      ${s.name} (${s.dept}): ${s.problem}`);
  }
  const bad = log.groups.filter((g) => !g.ok).length;
  console.log(`\nPublished ${log.groups.length - bad} of ${log.groups.length} group(s)${bad ? `; ${bad} incomplete` : ''}. Log: ${logFile(ex, log.planId)}`);
  if (log.pages?.length) console.log('Grading pages in Moodle:');
  for (const p of log.pages ?? []) console.log(`  ${p.dept}: ${p.url}`);
  return !bad;
}

async function main(): Promise<number> {
  let args;
  try {
    args = parseArgs({
      allowPositionals: true,
      options: { mode: { type: 'string' }, confirm: { type: 'string' }, groups: { type: 'string' }, 'dry-run': { type: 'boolean' }, rebuild: { type: 'boolean' } },
    });
  } catch {
    console.error(USAGE);
    return 1;
  }
  const [ex] = args.positionals;
  const { mode, confirm, groups, 'dry-run': dry, rebuild } = args.values;
  const valid = ex && /^ex\d+$/.test(ex) && fs.existsSync(materialDir(ex)) && args.positionals.length === 1;
  const oneAction = !!mode !== !!confirm && (!mode || MODES.includes(mode as Mode)) && (!groups || (confirm && groups.split(',').every((g) => SUBMISSION_ID.test(g))));
  const flags = (!dry || !!confirm) && (!rebuild || !!dry);
  if (!valid || !oneAction || !flags || (confirm && !PLAN_ID.test(confirm))) {
    console.error(USAGE);
    return 1;
  }
  const username = envValue('MOODLE_USERNAME');
  const password = envValue('MOODLE_PASSWORD');
  if (!username || !password) {
    console.error('MOODLE_USERNAME and MOODLE_PASSWORD must be set in .env (see .env.example). A value that starts with # must be in quotes.');
    return 1;
  }
  const lock = tryLock(ex, 'publish');
  if ('heldBy' in lock) {
    console.error(busyMessage(ex, lock.heldBy));
    return 1;
  }
  try {
    const client = new MoodleClient();
    if (mode) {
      try {
        await client.login(username, password);
        printPlan(await preview(ex, mode as Mode, client, (line) => console.log(line)));
        return 0;
      } catch (error) {
        console.error(`Preview failed: ${error instanceof Error ? error.message : error}`);
        return 1;
      }
    }
    if (dry) {
      let report: DryRun;
      try {
        await client.login(username, password);
        report = await dryRun(ex, confirm!, groups?.split(','), client, { rebuild: !!rebuild }, (line) => console.log(line));
      } catch (error) {
        console.error(`Dry run failed: ${error instanceof Error ? error.message : error}`);
        return 1;
      }
      return printDryRun(ex, report) ? 0 : 1;
    }
    let log: PublishLog;
    try {
      await client.login(username, password);
      log = await publish(ex, confirm!, groups?.split(','), client, (line) => console.log(line));
    } catch (error) {
      console.error(`Publish failed: ${error instanceof Error ? error.message : error}`);
      return 1;
    }
    return printLog(ex, log) ? 0 : 1;
  } finally {
    lock.release();
  }
}

main().then(
  (code) => process.exit(code),
  (error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  },
);
