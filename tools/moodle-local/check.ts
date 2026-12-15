/**
 * The end-to-end proof of `npm run publish`, on the local mirror only (README.md). The exercise's real results are
 * copied into a data root under .cache/moodle-local/check/ and published in each mode: grade, then comments, then
 * pdf. After each, Moodle's own database must show:
 * - every member of every published group with the grade (and the comments, or the PDF);
 * - every other row as it was;
 * - no grade waiting to be mailed (assign_user_flags.mailed = 0).
 * A second preview must then find nothing left to publish. Then the assign cron runs, and no notification or email
 * may appear. Last, a control: a quick-grading save sent without sendstudentnotifications (Moodle reads that as
 * "notify") must produce both, which shows these checks would see one. First of all, the fetch from the mirror must
 * give the real submissions byte for byte.
 *
 * Usage: npx tsx tools/moodle-local/check.ts [ex2]      (after setup.sh; it writes to the mirror and nowhere else)
 */
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { parseEnv } from 'node:util';
import { parseGradingPage } from '../../grader/moodle/grading-page';
import { pdfName, type Mode, type Plan, type PublishLog } from '../../grader/moodle/publish';
import { ROOT } from '../../grader/paths';
import { listFiles } from '../../grader/prepare/unpack';
import { MIRROR_DIR, MIRROR_ENV } from './live';

const DB = 'grader-moodle-local-db-1';
const MOODLE = 'grader-moodle-local-moodle-1';
const MAILPIT = 'http://127.0.0.1:8025';

const ex = process.argv[2] ?? 'ex2';
if (!/^ex\d+$/.test(ex)) throw new Error('usage: npx tsx tools/moodle-local/check.ts [exN]');
const env = parseEnv(fs.readFileSync(MIRROR_ENV, 'utf8'));
if (new URL(env.GRADER_MOODLE_URL ?? '').hostname !== '127.0.0.1') throw new Error(`${MIRROR_ENV}: GRADER_MOODLE_URL is not the local mirror`);
const DATA = path.join(MIRROR_DIR, 'check');

let failures = 0;
function check(ok: boolean, what: string): void {
  console.log(`${ok ? 'ok  ' : 'FAIL'}  ${what}`);
  if (!ok) failures++;
}

/** Runs one of the project's CLIs on `root` against the mirror. */
function cli(root: string, script: string, ...args: string[]): { code: number | null; out: string } {
  const r = spawnSync(process.execPath, ['--import', 'tsx', path.join(ROOT, script), ex, ...args], {
    cwd: ROOT,
    encoding: 'utf8',
    env: { ...process.env, GRADER_DATA_ROOT: root, GRADER_MOODLE_URL: env.GRADER_MOODLE_URL, MOODLE_USERNAME: env.MOODLE_USERNAME, MOODLE_PASSWORD: env.MOODLE_PASSWORD },
  });
  return { code: r.status, out: `${r.stdout}${r.stderr}` };
}

const psql = (sql: string) => execFileSync('docker', ['exec', '-i', DB, 'psql', '-U', 'moodle', '-d', 'moodle', '-At', '-c', sql], { encoding: 'utf8' }).trim();
const rowsOf = <T>(sql: string): T[] => JSON.parse(psql(`SELECT coalesce(json_agg(t), '[]') FROM (${sql}) t`)) as T[];
const count = (sql: string) => Number(psql(sql));
const cron = () => execFileSync('docker', ['exec', '-u', 'www-data', MOODLE, 'php', '/var/www/html/admin/cli/scheduled_task.php', '--execute=\\mod_assign\\task\\cron_task'], { encoding: 'utf8' });
/** Mailpit's email count (curl: a fresh connection each time, where fetch would reuse one Mailpit has closed). */
const mails = () => (JSON.parse(execFileSync('curl', ['-fsS', `${MAILPIT}/api/v1/messages?limit=1`], { encoding: 'utf8' })) as { total: number }).total;
const waiting = () => count('SELECT count(*) FROM mdl_assign_user_flags WHERE mailed = 0');
const notifications = () => count("SELECT count(*) FROM mdl_notifications WHERE component = 'mod_assign'");

interface DbRow {
  cmid: number;
  userid: number;
  grade: number | null;
  timemodified: number;
  comments: string | null;
  files: string | null;
}
/** Every grade row of the assignments: the grade (null for none: Moodle stores -1), the comments, the feedback files. */
const gradeRows = (cmids: number[]) =>
  rowsOf<DbRow>(`SELECT cm.id AS cmid, g.userid, CASE WHEN g.grade < 0 THEN NULL ELSE g.grade::float END AS grade, g.timemodified, c.commenttext AS comments,
      (SELECT string_agg(f.filename, '|' ORDER BY f.filename) FROM mdl_files f
        WHERE f.component = 'assignfeedback_file' AND f.filearea = 'feedback_files' AND f.itemid = g.id AND f.filename <> '.') AS files
    FROM mdl_course_modules cm
    JOIN mdl_modules md ON md.id = cm.module AND md.name = 'assign'
    JOIN mdl_assign a ON a.id = cm.instance
    JOIN mdl_assign_grades g ON g.assignment = a.id
    LEFT JOIN mdl_assignfeedback_comments c ON c.grade = g.id
    WHERE cm.id IN (${cmids.join(',')})`);

const copy = (rel: string) => {
  const from = path.join(ROOT, rel);
  if (fs.existsSync(from)) fs.cpSync(from, path.join(DATA, rel), { recursive: true });
};

/** Every file under `dir` (relative path → bytes). */
const tree = (dir: string) => new Map(fs.existsSync(dir) ? listFiles(dir).map((f) => [f, fs.readFileSync(path.join(dir, f))]) : []);

function checkFetch(): void {
  const root = path.join(MIRROR_DIR, 'check-fetch');
  fs.rmSync(root, { recursive: true, force: true });
  const r = cli(root, 'grader/fetch.ts');
  check(r.code === 0, `the fetch from the mirror ran${r.code ? `:\n${r.out}` : ''}`);
  const real = path.join(ROOT, 'exercises', ex, 'הגשות');
  for (const dept of fs.existsSync(real) ? fs.readdirSync(real).filter((d) => !d.startsWith('.')) : []) {
    const [a, b] = [tree(path.join(real, dept)), tree(path.join(root, 'exercises', ex, 'הגשות', dept))];
    const same = a.size === b.size && [...a].every(([f, data]) => b.get(f)?.equals(data));
    check(same, `${dept}: the mirror's submissions are the real ones, byte for byte (${a.size} files)`);
  }
  fs.rmSync(root, { recursive: true, force: true });
}

async function publishMode(mode: Mode, cmids: Map<string, number>): Promise<Set<number>> {
  const all = [...cmids.values()];
  const before = gradeRows(all);
  const previewed = cli(DATA, 'grader/publish.ts', '--mode', mode);
  check(previewed.code === 0, `${mode}: preview${previewed.code ? `:\n${previewed.out}` : ''}`);
  const plan = JSON.parse(fs.readFileSync(path.join(DATA, 'results', ex, 'moodle-publish', 'plan.json'), 'utf8')) as Plan;
  const statuses = [...new Set(plan.groups.map((g) => g.status))];
  console.log(`      ${mode}: ${statuses.map((s) => `${plan.groups.filter((g) => g.status === s).length} ${s}`).join(', ')}`);
  const ready = plan.groups.filter((g) => g.status === 'ready');
  check(ready.length > 0, `${mode}: some groups are ready to publish (on a re-run, rebuild the mirror with setup.sh first)`);
  const published = cli(DATA, 'grader/publish.ts', '--confirm', plan.id);
  check(published.code === 0, `${mode}: publish and its own check${published.code ? `:\n${published.out}` : ''}`);
  const log = JSON.parse(fs.readFileSync(path.join(DATA, 'results', ex, 'moodle-publish', `log-${plan.id}.json`), 'utf8')) as PublishLog;
  check(log.groups.length === ready.length, `${mode}: the log lists the ${ready.length} ready group(s)`);

  const after = gradeRows(all);
  const key = (cmid: number, userid: number) => `${cmid}:${userid}`;
  const now = new Map(after.map((r) => [key(r.cmid, r.userid), r]));
  const touched = new Set<string>();
  const assignment = new Map(plan.courses.map((c) => [c.dept, c.assignment]));
  let members = 0;
  for (const g of ready) {
    for (const s of g.students) {
      const cmid = cmids.get(s.dept!)!;
      touched.add(key(cmid, s.userid!));
      const row = now.get(key(cmid, s.userid!));
      const problems = [
        ...(row && row.grade !== null && Math.abs(row.grade - g.grade!) < 0.005 ? [] : [`grade ${row?.grade ?? 'none'}, not ${g.grade}`]),
        ...(mode === 'comments' && row?.comments !== g.comments ? ['the comments'] : []),
        ...(mode === 'pdf' && !(row?.files ?? '').split('|').includes(pdfName(assignment.get(s.dept!)!)) ? ['the PDF'] : []),
      ];
      if (problems.length) check(false, `${mode}: ${g.id} ${s.name} (${s.dept}): ${problems.join(', ')}`);
      members++;
    }
  }
  check(true, `${mode}: checked ${members} member(s) of ${ready.length} group(s) in the database`);
  const changed = after.filter((r) => !touched.has(key(r.cmid, r.userid))).filter((r) => {
    const old = before.find((b) => b.cmid === r.cmid && b.userid === r.userid);
    return !old || JSON.stringify(old) !== JSON.stringify(r);
  });
  check(!changed.length, `${mode}: every other row is as it was${changed.length ? `: ${changed.map((r) => `${r.cmid}/${r.userid}`).join(', ')}` : ''}`);
  check(waiting() === 0, `${mode}: no grade waits to be mailed (assign_user_flags.mailed = 0)`);

  const again = cli(DATA, 'grader/publish.ts', '--mode', mode);
  const next = JSON.parse(fs.readFileSync(path.join(DATA, 'results', ex, 'moodle-publish', 'plan.json'), 'utf8')) as Plan;
  check(again.code === 0 && !next.groups.some((g) => g.status === 'ready'), `${mode}: a second preview finds nothing left to publish`);
  return new Set(ready.flatMap((g) => g.students.map((s) => s.userid!)));
}

/**
 * The control: a quick-grading save of one student outside the published groups, sent around the publisher's client
 * without sendstudentnotifications, as Moodle's own page would send it with "notify students" checked.
 */
async function controlSave(cmid: number, exclude: Set<number>): Promise<number> {
  const jar = new Map<string, string>();
  const go = async (target: string, body?: URLSearchParams): Promise<string> => {
    let url = new URL(target, env.GRADER_MOODLE_URL);
    for (let hop = 0; hop < 10; hop++) {
      const res = await fetch(url, { method: body ? 'POST' : 'GET', body, redirect: 'manual', headers: { cookie: [...jar].map(([k, v]) => `${k}=${v}`).join('; ') } });
      for (const c of res.headers.getSetCookie()) {
        const pair = c.split(';')[0];
        jar.set(pair.slice(0, pair.indexOf('=')).trim(), pair.slice(pair.indexOf('=') + 1).trim());
      }
      const location = res.headers.get('location');
      if (res.status < 300 || res.status >= 400 || !location) return res.text();
      await res.body?.cancel();
      url = new URL(location, url);
      body = undefined;
    }
    throw new Error('too many redirects');
  };
  const token = /name="logintoken" value="([^"]*)"/.exec(await go('/login/index.php'))?.[1] ?? '';
  await go('/login/index.php', new URLSearchParams({ logintoken: token, username: env.MOODLE_USERNAME ?? '', password: env.MOODLE_PASSWORD ?? '' }));
  const page = parseGradingPage(await go(`/mod/assign/view.php?action=grading&id=${cmid}`));
  const row = page.rows.find((r) => !exclude.has(r.userid));
  if (!page.form || !row) throw new Error('the control found no student to grade');
  const fields = new URLSearchParams([...Object.entries(page.form), [`grademodified_${row.userid}`, row.modified], [`gradeattempt_${row.userid}`, row.attempt], [`quickgrade_${row.userid}`, row.grade === '77.00' ? '78' : '77']]);
  await go('/mod/assign/view.php', fields);
  return row.userid;
}

async function main(): Promise<void> {
  checkFetch();

  fs.rmSync(DATA, { recursive: true, force: true });
  for (const rel of [`results/${ex}/results.json`, `.work/${ex}`, `manual-submissions/${ex}`, `exercises/${ex}/moodle`]) copy(rel);
  const baseline = { notifications: notifications(), mails: mails() };
  check(waiting() === 0, 'before: no grade waits to be mailed');

  const first = cli(DATA, 'grader/publish.ts', '--mode', 'grade');
  if (first.code) throw new Error(`the first preview failed:\n${first.out}`);
  const plan = JSON.parse(fs.readFileSync(path.join(DATA, 'results', ex, 'moodle-publish', 'plan.json'), 'utf8')) as Plan;
  const cmids = new Map(plan.courses.map((c) => [c.dept, c.cmid]));

  const published = new Set<number>();
  for (const mode of ['grade', 'comments', 'pdf'] as Mode[]) for (const id of await publishMode(mode, cmids)) published.add(id);

  cron();
  check(notifications() === baseline.notifications, `after the assign cron: no new mod_assign notification (${notifications()})`);
  check((mails()) === baseline.mails, `after the assign cron: no new email in Mailpit (${mails()})`);

  const userid = await controlSave([...cmids.values()][0], published);
  check(waiting() === 1, `control: the save without sendstudentnotifications queued one notification (user ${userid})`);
  cron();
  check(notifications() === baseline.notifications + 1, 'control: the assign cron sent it as a notification');
  check((mails()) === baseline.mails + 1, 'control: and as an email (Mailpit)');

  fs.rmSync(DATA, { recursive: true, force: true });
  console.log(failures ? `\n${failures} check(s) failed` : '\nAll checks passed.');
  process.exit(failures ? 1 : 0);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
