import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { parseEnv } from 'node:util';
import { parseCsv, parseMoodleDate } from '../../grader/moodle/worksheet';
import { submissionsDir } from '../../grader/paths';
import { MOODLE_FOLDER } from '../../grader/prepare/collect';
import { listFiles } from '../../grader/prepare/unpack';
import { LIVE_FILE, MIRROR_DIR, MIRROR_ENV, type LiveSurvey } from './live';

/**
 * Turns the survey (live.json) and the local submissions (exercises/<ex>/הגשות/) into the mirror's seed: seed/seed.json
 * for seed.php and a copy of every submission's files. The mirror's passwords are made once, in .cache/moodle-local/env.
 *
 *   npx tsx tools/moodle-local/seed-data.ts      (setup.sh runs it)
 */

const SEED_DIR = path.join(MIRROR_DIR, 'seed');
/** Where seed.php sees SEED_DIR, inside the container. */
const SEED_MOUNT = '/seed';

/** The worksheet's columns, as Moodle names them in Hebrew or English. */
const COLUMNS = {
  id: ['מזהה', 'Identifier'],
  name: ['שם מלא', 'Full name'],
  status: ['מצב', 'Status'],
  grade: ['ציונים', 'Grade'],
  submitted: ['עדכון אחרון (הגשה)', 'Last modified (submission)'],
  feedback: ['הערות למשוב', 'Feedback comments'],
};
const SUBMITTED = /^(הוגש למתן ציון|Submitted for grading)/;

interface SeedFile {
  path: string;
  filepath: string;
  filename: string;
}

/** The mirror's logins: kept across rebuilds, so a browser's saved password keeps working. */
function credentials(): Record<string, string> {
  const old = fs.existsSync(MIRROR_ENV) ? parseEnv(fs.readFileSync(MIRROR_ENV, 'utf8')) : {};
  const password = () => `Aa1-${crypto.randomBytes(15).toString('base64url')}`;
  const env = {
    GRADER_MOODLE_URL: 'http://127.0.0.1:8085',
    MOODLE_USERNAME: 'teacher',
    MOODLE_PASSWORD: old.MOODLE_PASSWORD || password(),
    MIRROR_ADMIN_PASSWORD: old.MIRROR_ADMIN_PASSWORD || password(),
  };
  fs.writeFileSync(MIRROR_ENV, Object.entries(env).map(([k, v]) => `${k}=${v}\n`).join(''), { mode: 0o600 });
  return env;
}

/** Exercise n's folder name from its assignment's name ("מטלת בית 2", "מטלה 2"). */
const exerciseOf = (name: string) => `ex${/^מטל(?:ה|ת בית)\s*(\d+)/.exec(name)?.[1] ?? '?'}`;

function main(): void {
  const live = JSON.parse(fs.readFileSync(LIVE_FILE, 'utf8')) as LiveSurvey;
  const env = credentials();
  fs.rmSync(SEED_DIR, { recursive: true, force: true });
  fs.mkdirSync(SEED_DIR, { recursive: true });
  const warnings: string[] = [];

  const courses = live.courses.map((course) => {
    const userid = new Map(course.students.map((s) => [s.name, s.userid]));
    const assignments = course.assignments.map((a) => {
      const [header, ...rows] = parseCsv(a.worksheet);
      const col = (names: string[]) => header.findIndex((h) => names.includes(h.trim()));
      const at = Object.fromEntries(Object.entries(COLUMNS).map(([k, names]) => [k, col(names)])) as Record<keyof typeof COLUMNS, number>;
      const folders = new Map<string, string>();
      const dir = path.join(submissionsDir(exerciseOf(a.name)), course.dept);
      if (fs.existsSync(dir)) for (const name of fs.readdirSync(dir)) {
        const m = MOODLE_FOLDER.exec(name);
        if (m) folders.set(m[2], path.join(dir, name));
      }
      const participants = [];
      const submissions = [];
      const grades = [];
      for (const r of rows) {
        const participantId = Number(r[at.id].replace(/\D/g, ''));
        const uid = userid.get(r[at.name].trim());
        if (!uid) throw new Error(`${a.name} (${course.dept}): "${r[at.name]}" is on the worksheet but not on the grading pages`);
        participants.push({ userid: uid, participantId });
        if (SUBMITTED.test(r[at.status])) {
          const folder = folders.get(String(participantId));
          const when = parseMoodleDate(r[at.submitted]);
          if (!folder) warnings.push(`${a.name} (${course.dept}): participant ${participantId}'s submission is not downloaded (npm run fetch), so it is left out`);
          else if (!when) warnings.push(`${a.name} (${course.dept}): participant ${participantId} has no submission time, so the submission is left out`);
          else {
            const files: SeedFile[] = listFiles(folder).map((rel) => {
              const target = path.join(SEED_DIR, 'files', String(a.cmid), String(participantId), rel);
              fs.mkdirSync(path.dirname(target), { recursive: true });
              fs.copyFileSync(path.join(folder, rel), target);
              const parts = rel.split(path.sep);
              const filename = parts.pop()!;
              return { path: `${SEED_MOUNT}/files/${a.cmid}/${participantId}/${rel.split(path.sep).join('/')}`, filepath: `/${parts.map((p) => `${p}/`).join('')}`, filename };
            });
            submissions.push({ userid: uid, time: Math.floor(Date.parse(when) / 1000), files });
          }
        }
        const grade = (r[at.grade] ?? '').trim();
        if (/^\d+(\.\d+)?$/.test(grade)) grades.push({ userid: uid, grade: Number(grade), feedback: at.feedback >= 0 ? (r[at.feedback] ?? '') : '' });
      }
      const records = (a.rows ?? []).map((r) => ({ userid: r.userid, attempt: r.attempt, modified: r.modified }));
      return { cmid: a.cmid, settings: a.settings, participants, submissions, grades, records };
    });
    const students = course.students.map((s) => {
      const words = s.name.split(' ');
      return { userid: s.userid, firstname: words.slice(0, -1).join(' ') || s.name, lastname: words.length > 1 ? words[words.length - 1] : '' };
    });
    return { id: course.id, settings: course.settings, sections: course.sections, students, assignments };
  });

  const seed = { theme: live.site.theme, teacher: { username: env.MOODLE_USERNAME, password: env.MOODLE_PASSWORD }, courses };
  fs.writeFileSync(path.join(SEED_DIR, 'seed.json'), JSON.stringify(seed, null, 1));
  for (const w of warnings) console.warn(w);
  const count = (f: (a: (typeof courses)[number]['assignments'][number]) => number) => courses.flatMap((c) => c.assignments).reduce((n, a) => n + f(a), 0);
  console.log(`Seed: ${courses.length} courses, ${courses.reduce((n, c) => n + c.students.length, 0)} students, ${count(() => 1)} assignments, ${count((a) => a.submissions.length)} submissions, ${count((a) => a.grades.length)} grades`);
}

main();
