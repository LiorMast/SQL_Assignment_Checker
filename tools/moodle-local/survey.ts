import fs from 'node:fs';
import { envValue } from '../../grader/env';
import { writeFileAtomic } from '../../grader/files';
import { MoodleClient, type MoodleReader } from '../../grader/moodle/client';
import { COURSES, parseAssignments } from '../../grader/moodle/fetch';
import { readGradingTable } from '../../grader/moodle/grading-page';
import { attrs, decode, findForm, formFields, text } from '../../grader/moodle/html';
import { LIVE_FILE, MIRROR_DIR, type LiveCourse, type LiveSurvey } from './live';
import { pageShape } from './shape';

/**
 * Surveys the live Ruppin Moodle for the local mirror, read-only: one login, then GETs only. Edit forms are opened,
 * never submitted, and no URL carries a preference parameter. Writes .cache/moodle-local/live.json, which holds
 * student names: it stays in .cache (git-ignored).
 *
 *   npx tsx tools/moodle-local/survey.ts
 */

/** The exercises section, as fetch.ts finds assignments. */
const SECTION = 'תרגילי בית';

/** An edit form's fields, as a browser would submit them (the last of a repeated name wins, as in PHP). */
function editForm(html: string, action: RegExp): Record<string, string> {
  const form = findForm(html, (a) => action.test(a.action ?? ''));
  if (!form) throw new Error(`no form posting to ${action}`);
  return Object.fromEntries(formFields(form).filter(([name]) => name !== 'sesskey' && !name.startsWith('_qf__') && !name.startsWith('mform_')));
}

function parseSections(html: string): LiveCourse['sections'] {
  const starts = [...html.matchAll(/<li\b[^>]*\bdata-for="section"[^>]*>/g)];
  return starts.map((m, i) => {
    const body = html.slice(m.index + m[0].length, starts[i + 1]?.index ?? html.length);
    return { number: Number(attrs(m[0])['data-number']), name: text(/<h3\b[^>]*\bsectionname\b[^>]*>([\s\S]*?)<\/h3>/.exec(body)?.[1] ?? '') };
  });
}

/** Everything the mirror copies, read from a logged-in Moodle with GETs only (the live site, or the mirror to compare). */
export async function surveyMoodle(client: MoodleReader, log: (line: string) => void = console.log): Promise<LiveSurvey> {
  const html = async (target: string) => (await client.get(target)).body.toString('utf8');

  let release = '';
  for (const notes of ['/UPGRADING.md', '/mod/assign/UPGRADING.md']) {
    release = await html(notes).then((md) => /^## (\d+\.\d+\.\d+)\s*$/m.exec(md)?.[1] ?? '', () => '');
    if (release) break;
  }
  if (!release) log('The site serves no upgrade notes: the release is unknown (setup.sh then needs MOODLE_TAG)');
  const my = await html('/my/');
  const cfg = JSON.parse(/M\.cfg = (\{[\s\S]*?\});/.exec(my)?.[1] ?? '{}') as Record<string, unknown>;
  const root = attrs(/<html\b[^>]*>/.exec(my)?.[0] ?? '<html>');
  const survey: LiveSurvey = {
    surveyed: new Date().toISOString(),
    release,
    site: { theme: String(cfg.theme ?? ''), lang: root.lang ?? '', dir: root.dir ?? '', userTimezone: String(cfg.usertimezone ?? '') },
    courses: [],
  };

  for (const course of COURSES) {
    const view = await html(`/course/view.php?id=${course.id}`);
    let settings: Record<string, string> = {};
    try {
      settings = editForm(await html(`/course/edit.php?id=${course.id}`), /(^|\/)edit\.php$/);
    } catch (error) {
      log(`${course.dept}: no course settings (${(error as Error).message})`);
    }
    // A teacher's edit form shows the names as locked text: the full name is the course page's heading.
    settings.fullname ??= text(/<h1\b[^>]*>([\s\S]*?)<\/h1>/.exec(view)?.[1] ?? '');
    const live: LiveCourse = {
      id: course.id,
      dept: course.dept,
      settings,
      sections: parseSections(view),
      students: [],
      assignments: [],
    };
    const students = new Map<number, string>();
    for (const a of parseAssignments(await html(`/mod/assign/index.php?id=${course.id}`)).filter((a) => a.section === SECTION)) {
      const grading = `/mod/assign/view.php?action=grading&id=${a.cmid}`;
      const table = await readGradingTable(client, a.cmid);
      const page = await html(grading);
      // An activity page's title, which the keywords repeat, is "<course short name>: <activity> - …".
      const keywords = decode(/<meta name="keywords" content="moodle, ([^"]*)"/.exec(page)?.[1] ?? '');
      if (keywords.includes(`: ${a.name}`)) settings.shortname ??= keywords.slice(0, keywords.lastIndexOf(`: ${a.name}`));
      for (const r of table.rows) students.set(r.userid, r.name);
      live.assignments.push({
        cmid: a.cmid,
        name: a.name,
        section: a.section,
        settings: editForm(await html(`/course/modedit.php?update=${a.cmid}`), /(^|\/)modedit\.php$/),
        shape: pageShape(page),
        rows: table.rows,
        worksheet: await html(`/mod/assign/view.php?id=${a.cmid}&plugin=offline&pluginsubtype=assignfeedback&action=viewpluginpage&pluginaction=downloadgrades`),
      });
      log(`${course.dept}: ${a.name} (id ${a.cmid}), ${table.rows.length} students on the grading pages`);
    }
    live.students = [...students].map(([userid, name]) => ({ userid, name })).sort((a, b) => a.userid - b.userid);
    survey.courses.push(live);
  }
  return survey;
}

async function main(): Promise<void> {
  if (process.env.GRADER_MOODLE_URL) throw new Error('GRADER_MOODLE_URL is set: the survey reads the live Moodle only');
  const [username, password] = [envValue('MOODLE_USERNAME'), envValue('MOODLE_PASSWORD')];
  if (!username || !password) throw new Error('MOODLE_USERNAME and MOODLE_PASSWORD must be set in .env');
  const client = new MoodleClient();
  await client.login(username, password);
  const survey = await surveyMoodle(client);
  fs.mkdirSync(MIRROR_DIR, { recursive: true });
  writeFileAtomic(LIVE_FILE, JSON.stringify(survey, null, 2));
  console.log(`Moodle ${survey.release}, theme ${survey.site.theme}, ${survey.site.lang}/${survey.site.dir}; wrote ${LIVE_FILE}`);
}

if (require.main === module) {
  main().catch((error: Error) => {
    console.error(`Survey failed: ${error.message}`);
    process.exit(1);
  });
}
