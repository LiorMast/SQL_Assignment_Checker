import fs from 'node:fs';
import { envValue } from './env';
import { busyMessage, tryLock } from './lock';
import { MoodleClient } from './moodle/client';
import { COURSES, download, install, type CourseReport, type Fetched } from './moodle/fetch';
import { materialDir } from './paths';

const USAGE = `Usage: npm run fetch -- <exercise>

  Downloads the exercise's submissions and grading worksheets from Moodle (courses ${COURSES.map((c) => c.id).join(' and ')})
  into exercises/<exercise>/הגשות/<dept>/ and exercises/<exercise>/moodle/<dept>.csv, replaces the local copies and
  lists what changed. It only reads from Moodle, so no student is notified.
  Needs MOODLE_USERNAME and MOODLE_PASSWORD in .env.`;

async function main(): Promise<number> {
  const [ex] = process.argv.slice(2);
  if (!ex || !/^ex\d+$/.test(ex) || !fs.existsSync(materialDir(ex))) {
    console.error(USAGE);
    return 1;
  }
  const username = envValue('MOODLE_USERNAME');
  const password = envValue('MOODLE_PASSWORD');
  if (!username || !password) {
    console.error('MOODLE_USERNAME and MOODLE_PASSWORD must be set in .env (see .env.example). A value that starts with # must be in quotes.');
    return 1;
  }
  const lock = tryLock(ex, 'fetch');
  if ('heldBy' in lock) {
    console.error(busyMessage(ex, lock.heldBy));
    return 1;
  }
  try {
    let fetched: Fetched;
    try {
      const client = new MoodleClient();
      await client.login(username, password);
      fetched = await download(ex, client, (line) => console.log(line));
    } catch (error) {
      console.error(`Fetch failed, nothing was changed: ${error instanceof Error ? error.message : error}`);
      return 1;
    }
    print(ex, install(fetched), fetched.warnings);
    return 0;
  } finally {
    lock.release();
  }
}

function print(ex: string, reports: CourseReport[], warnings: string[]): void {
  console.log('');
  for (const r of reports) {
    const changes = r.added.length + r.changed.length + r.removed.length;
    const summary = changes ? `${r.added.length} new, ${r.changed.length} changed, ${r.removed.length} removed` : 'no changes';
    console.log(`${r.dept} – ${r.assignment.name}: ${r.submissions} submission(s), ${summary}${r.worksheet ? ', worksheet updated' : ''}`);
    for (const e of r.added) console.log(`  new      ${e.id}  ${e.name}`);
    for (const e of r.changed) console.log(`  changed  ${e.id}  ${e.name}${e.annotated ? '  (has annotations: they may not line up with the new pages)' : ''}`);
    for (const e of r.removed) console.log(`  removed  ${e.id}  ${e.name}`);
  }
  for (const w of warnings) console.error(`Warning: ${w}`);
  if (reports.some((r) => r.added.length + r.changed.length + r.removed.length)) console.log(`Run "npm run grade -- ${ex}" to grade the changes.`);
}

main().then(
  (code) => process.exit(code),
  (error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  },
);
