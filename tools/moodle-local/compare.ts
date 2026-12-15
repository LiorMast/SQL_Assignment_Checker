import fs from 'node:fs';
import { parseEnv } from 'node:util';
import { MoodleClient } from '../../grader/moodle/client';
import { parseCsv } from '../../grader/moodle/worksheet';
import { LIVE_FILE, MIRROR_ENV, type LiveSurvey } from './live';
import { surveyMoodle } from './survey';

/**
 * Compares the mirror with the live site: surveys the mirror as survey.ts surveyed the live Moodle and prints every
 * difference. Exits 1 when there is one.
 *
 *   npx tsx tools/moodle-local/compare.ts
 */

/** Edit-form fields that cannot match: the live site's other ids, draft areas, and what the mirror leaves out. */
const UNCOMPARABLE = [
  /^instance$/, // the assign table's own id
  /^gradecat$/, // the course's grade category id
  /^category$/, // the live course category
  /\[itemid\]$/, /^introattachments$/, /_upload$/, /_filemanager$/, // draft areas, new on every page load
  /^tomagrade_/, // TomaGrade is not in the mirror (README.md)
  /^customfield_/, // Ruppin's own course fields
  /^returnurl$/, // the site's address
  /^legacyfiles$/, // shown only on a site that still keeps legacy course files
  /^idnumber$/, // the course id number: locked for teachers on the live site
];

/**
 * Whether a field can be compared: not one of the above, not a part of a date picker that is off (it shows the time
 * the page was loaded), not the scale of a grade given in points.
 */
function comparable(key: string, live: Record<string, string>, mirror: Record<string, string>): boolean {
  if (UNCOMPARABLE.some((re) => re.test(key))) return false;
  const date = /^(\w+)\[(day|month|year|hour|minute)\]$/.exec(key);
  if (date && !live[`${date[1]}[enabled]`] && !mirror[`${date[1]}[enabled]`]) return false;
  return !(key === 'grade[modgrade_scale]' && live['grade[modgrade_type]'] === 'point' && mirror['grade[modgrade_type]'] === 'point');
}

/** A worksheet's rows by participant id, without what changes with the clock (how long overdue a missing submission is). */
function worksheetRows(csv: string): Map<string, string> {
  const [header, ...rows] = parseCsv(csv);
  return new Map(rows.map((r) => [r[0], header.map((h, i) => `${h}=${r[i] ?? ''}`).join(' | ').replace(/(המטלה באיחור של|Assignment is overdue by):[^-|]*/g, '$1: …')]));
}

function diffRecords(where: string, live: Record<string, string>, mirror: Record<string, string>, out: string[]): void {
  for (const key of new Set([...Object.keys(live), ...Object.keys(mirror)])) {
    if (comparable(key, live, mirror) && live[key] !== mirror[key]) out.push(`${where} ${key}: live ${JSON.stringify(live[key])}, mirror ${JSON.stringify(mirror[key])}`);
  }
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

export function compareSurveys(live: LiveSurvey, mirror: LiveSurvey): string[] {
  const out: string[] = [];
  if (live.release && live.release !== mirror.release) out.push(`release: live ${live.release}, mirror ${mirror.release}`);
  diffRecords('site', live.site, mirror.site, out);
  for (const lc of live.courses) {
    const mc = mirror.courses.find((c) => c.id === lc.id);
    if (!mc) {
      out.push(`course ${lc.id}: not in the mirror`);
      continue;
    }
    diffRecords(`course ${lc.id}`, lc.settings, mc.settings, out);
    if (!same(lc.sections, mc.sections)) out.push(`course ${lc.id}: the sections differ`);
    const students = (c: typeof lc) => new Set(c.students.map((s) => `${s.userid} ${s.name}`));
    const [ls, ms] = [students(lc), students(mc)];
    for (const s of ls) if (!ms.has(s)) out.push(`course ${lc.id}: student ${s.split(' ')[0]} is not in the mirror as on live`);
    for (const s of ms) if (!ls.has(s)) out.push(`course ${lc.id}: student ${s.split(' ')[0]} is only in the mirror`);
    for (const la of lc.assignments) {
      const ma = mc.assignments.find((a) => a.cmid === la.cmid);
      const where = `assignment ${la.cmid}`;
      if (!ma) {
        out.push(`${where}: not in the mirror`);
        continue;
      }
      if (la.name !== ma.name || la.section !== ma.section) out.push(`${where}: named "${ma.name}" in "${ma.section}", live "${la.name}" in "${la.section}"`);
      diffRecords(where, la.settings, ma.settings, out);
      for (const key of Object.keys(la.shape) as (keyof typeof la.shape)[]) {
        if (!same(la.shape[key], ma.shape[key])) out.push(`${where} grading page ${key}: live ${JSON.stringify(la.shape[key])}, mirror ${JSON.stringify(ma.shape[key])}`);
      }
      const [lw, mw] = [worksheetRows(la.worksheet), worksheetRows(ma.worksheet)];
      for (const [id, row] of lw) if (mw.get(id) !== row) out.push(`${where} worksheet ${id}:\n    live   ${row}\n    mirror ${mw.get(id) ?? '(none)'}`);
      for (const id of mw.keys()) if (!lw.has(id)) out.push(`${where} worksheet ${id}: only in the mirror`);
    }
  }
  return out;
}

async function main(): Promise<void> {
  const env = parseEnv(fs.readFileSync(MIRROR_ENV, 'utf8'));
  const client = new MoodleClient(env.GRADER_MOODLE_URL);
  await client.login(env.MOODLE_USERNAME ?? '', env.MOODLE_PASSWORD ?? '');
  const live = JSON.parse(fs.readFileSync(LIVE_FILE, 'utf8')) as LiveSurvey;
  const differences = compareSurveys(live, await surveyMoodle(client, () => {}));
  for (const d of differences) console.log(d);
  console.log(differences.length ? `${differences.length} difference(s) from the live site (surveyed ${live.surveyed})` : `The mirror matches the live site (surveyed ${live.surveyed})`);
  process.exitCode = differences.length ? 1 : 0;
}

if (require.main === module) {
  main().catch((error: Error) => {
    console.error(`Compare failed: ${error.message}`);
    process.exit(1);
  });
}
