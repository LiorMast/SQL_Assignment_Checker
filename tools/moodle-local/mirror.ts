import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { parseEnv } from 'node:util';
import { writeFileAtomic } from '../../grader/files';
import type { MoodleCourse } from '../../grader/moodle/publish';
import { DATA_ROOT, ROOT } from '../../grader/paths';
import { LIVE_FILE, MIRROR_DIR, MIRROR_ENV, type LiveSurvey } from './live';

/**
 * Driving the local mirror (README.md) from TypeScript: start it, rebuild it, sync the live grading state into it, run
 * the project's CLIs against it, and read its database and mailbox. Used by check.ts and the publish's dry run.
 */

export const MIRROR_DB = 'grader-moodle-local-db-1';
export const MIRROR_MOODLE = 'grader-moodle-local-moodle-1';
export const MAILPIT = 'http://127.0.0.1:8025';
const TOOLS = path.join(ROOT, 'tools', 'moodle-local');
const COMPOSE = ['compose', '-f', path.join(TOOLS, 'docker-compose.yml')];
const composeEnv = () => ({ ...process.env, MIRROR_DIR });

export interface MirrorEnv {
  url: string;
  username: string;
  password: string;
}

/** The mirror's URL and teacher login (made by seed-data.ts). Refuses any URL but 127.0.0.1's. */
export function mirrorEnv(file = MIRROR_ENV): MirrorEnv {
  if (!fs.existsSync(file)) throw new Error(`no local Moodle yet (${file} is missing): run the dry run with --rebuild`);
  const env = parseEnv(fs.readFileSync(file, 'utf8'));
  let host = '';
  try {
    host = new URL(env.GRADER_MOODLE_URL ?? '').hostname;
  } catch {
    // not a URL: refused below
  }
  if (host !== '127.0.0.1') throw new Error(`${file}: GRADER_MOODLE_URL is not the local mirror`);
  return { url: env.GRADER_MOODLE_URL!, username: env.MOODLE_USERNAME ?? '', password: env.MOODLE_PASSWORD ?? '' };
}

/** A grading table's full name as Moodle's first and last name: the last word is the last name. */
export function splitName(name: string): { firstname: string; lastname: string } {
  const words = name.split(' ');
  return { firstname: words.slice(0, -1).join(' ') || name, lastname: words.length > 1 ? words[words.length - 1] : '' };
}

/** Starts the mirror's containers, or leaves them running. */
export function startMirror(): void {
  execFileSync('docker', [...COMPOSE, 'up', '-d', '--wait'], { env: composeEnv(), stdio: ['ignore', 'ignore', 'pipe'] });
}

/** Rebuilds the mirror from `survey` (setup.sh, a few minutes). */
export function rebuildMirror(survey: LiveSurvey): void {
  fs.mkdirSync(MIRROR_DIR, { recursive: true });
  writeFileAtomic(LIVE_FILE, JSON.stringify(survey, null, 2));
  const code = path.join(MIRROR_DIR, 'moodle', '.mirror-code');
  const tag = survey.release || !fs.existsSync(code) ? undefined : fs.readFileSync(code, 'utf8').split(' ')[0];
  const r = spawnSync(path.join(TOOLS, 'setup.sh'), [], { stdio: 'inherit', env: { ...process.env, ...(tag ? { MOODLE_TAG: tag } : {}) } });
  if (r.status !== 0) throw new Error('rebuilding the local Moodle failed (setup.sh): see its output above');
}

/** Brings each course's assignment in the running mirror in line with the live grading table read (sync.php). */
export function syncMirror(courses: MoodleCourse[], teacher: string): string {
  const input = {
    teacher,
    courses: courses.map((c) => ({
      id: c.plan.course,
      cmid: c.plan.cmid,
      students: c.table.rows.map((r) => ({ userid: r.userid, ...splitName(r.name) })),
      rows: c.table.rows,
    })),
  };
  const dir = path.join(MIRROR_DIR, 'seed');
  fs.mkdirSync(dir, { recursive: true });
  writeFileAtomic(path.join(dir, 'sync.json'), JSON.stringify(input));
  try {
    return execFileSync('docker', [...COMPOSE, 'exec', '-T', '-u', 'www-data', 'moodle', 'php', '/tools/sync.php', '/seed/sync.json'], { env: composeEnv(), encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  } catch (error) {
    const e = error as { stdout?: string; stderr?: string };
    throw new Error(`copying the live grading tables into the local Moodle failed:\n${`${e.stdout ?? ''}${e.stderr ?? ''}`.trim()}`);
  }
}

/** Runs one of the project's CLIs (`script`, from the repository root) on the data root `root`, against the mirror. */
export function runCli(root: string, script: string, ...args: string[]): { code: number | null; out: string } {
  const env = mirrorEnv();
  const r = spawnSync(process.execPath, ['--import', 'tsx', path.join(ROOT, script), ...args], {
    cwd: ROOT,
    encoding: 'utf8',
    env: { ...process.env, GRADER_DATA_ROOT: root, GRADER_MOODLE_URL: env.url, MOODLE_USERNAME: env.username, MOODLE_PASSWORD: env.password },
  });
  return { code: r.status, out: `${r.stdout}${r.stderr}` };
}

/** Copies what a publish of `ex` reads (results, work folder, manual submissions, worksheets) into the data root `root`. */
export function copyExercise(ex: string, root: string): void {
  for (const rel of [`results/${ex}/results.json`, `.work/${ex}`, `manual-submissions/${ex}`, `exercises/${ex}/moodle`]) {
    const from = path.join(DATA_ROOT, rel);
    if (fs.existsSync(from)) fs.cpSync(from, path.join(root, rel), { recursive: true });
  }
}

/** The mirror's link to an assignment's grading page. */
export const gradingUrl = (cmid: number) => `${mirrorEnv().url}/mod/assign/view.php?action=grading&id=${cmid}`;

const psql = (sql: string) => execFileSync('docker', ['exec', '-i', MIRROR_DB, 'psql', '-U', 'moodle', '-d', 'moodle', '-At', '-c', sql], { encoding: 'utf8' }).trim();
const rowsOf = <T>(sql: string): T[] => JSON.parse(psql(`SELECT coalesce(json_agg(t), '[]') FROM (${sql}) t`)) as T[];
const count = (sql: string) => Number(psql(sql));

/** Grades waiting to be mailed (assign_user_flags.mailed = 0): in the assignments `cmids`, or anywhere. */
export const waiting = (cmids?: number[]) =>
  count(`SELECT count(*) FROM mdl_assign_user_flags WHERE mailed = 0${cmids ? ` AND assignment IN (SELECT instance FROM mdl_course_modules WHERE id IN (${cmids.join(',') || 'NULL'}))` : ''}`);
/** Notifications the assign module has sent. */
export const notifications = () => count("SELECT count(*) FROM mdl_notifications WHERE component = 'mod_assign'");
/** Mailpit's email count (curl: a fresh connection each time, where fetch would reuse one Mailpit has closed). */
export const mails = () => (JSON.parse(execFileSync('curl', ['-fsS', `${MAILPIT}/api/v1/messages?limit=1`], { encoding: 'utf8' })) as { total: number }).total;
/** Runs the assign cron, which mails grades waiting to be mailed. */
export const runAssignCron = () =>
  execFileSync('docker', ['exec', '-u', 'www-data', MIRROR_MOODLE, 'php', '/var/www/html/admin/cli/scheduled_task.php', '--execute=\\mod_assign\\task\\cron_task'], { encoding: 'utf8' });

export interface DbRow {
  cmid: number;
  userid: number;
  grade: number | null;
  timemodified: number;
  comments: string | null;
  files: string | null;
}

/** Every grade row of the assignments: the grade (null for none: Moodle stores -1), the comments, the feedback files. */
export const gradeRows = (cmids: number[]) =>
  rowsOf<DbRow>(`SELECT cm.id AS cmid, g.userid, CASE WHEN g.grade < 0 THEN NULL ELSE g.grade::float END AS grade, g.timemodified, c.commenttext AS comments,
      (SELECT string_agg(f.filename, '|' ORDER BY f.filename) FROM mdl_files f
        WHERE f.component = 'assignfeedback_file' AND f.filearea = 'feedback_files' AND f.itemid = g.id AND f.filename <> '.') AS files
    FROM mdl_course_modules cm
    JOIN mdl_modules md ON md.id = cm.module AND md.name = 'assign'
    JOIN mdl_assign a ON a.id = cm.instance
    JOIN mdl_assign_grades g ON g.assignment = a.id
    LEFT JOIN mdl_assignfeedback_comments c ON c.grade = g.id
    WHERE cm.id IN (${cmids.join(',')})`);
