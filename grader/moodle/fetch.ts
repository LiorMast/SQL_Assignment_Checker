import fs from 'node:fs';
import path from 'node:path';
import AdmZip from 'adm-zip';
import { sha256, writeFileAtomic } from '../files';
import { marksFile, moodleDir, submissionsDir } from '../paths';
import { MOODLE_FOLDER } from '../prepare/collect';
import { extractZip, listFiles } from '../prepare/unpack';
import type { MoodleClient } from './client';
import { parseWorksheet } from './worksheet';

/**
 * Fetches an exercise's submissions and grading worksheets from both courses. `download` puts everything in staging
 * folders and checks it, changing nothing local; `install` then replaces the local copies and says what changed.
 */

/** The courses every exercise is fetched from, and the department folder each one's submissions go to. */
export const COURSES = [
  { id: 2577, dept: 'מדעי המחשב' },
  { id: 2561, dept: 'הנדסת מחשבים' },
];

/** The course section that holds the exercises. */
const SECTION = 'תרגילי בית';
/** Staging folders sit next to the department folders; collect() skips dot folders. */
const STAGING = '.fetch-';

export interface Assignment {
  section: string;
  name: string;
  cmid: number;
  /** The list's submissions count, when it shows one. */
  submitted?: number;
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };

/** The text of an HTML fragment: tags dropped, entities decoded, white space collapsed. */
function text(html: string): string {
  return html
    .replace(/<[^>]*>/g, '')
    .replace(/&(#x[\da-f]+|#\d+|[a-z]+);/gi, (entity, name: string) =>
      name[0] !== '#' ? (ENTITIES[name.toLowerCase()] ?? entity) : String.fromCodePoint(name[1].toLowerCase() === 'x' ? parseInt(name.slice(2), 16) : Number(name.slice(1))),
    )
    .replace(/\s+/g, ' ')
    .trim();
}

/** The assignments on a course's /mod/assign/index.php. A section's name is only on its first row. */
export function parseAssignments(html: string): Assignment[] {
  const list: Assignment[] = [];
  let section = '';
  for (const [, row] of html.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/g)) {
    const cells = [...row.matchAll(/<td\b[^>]*>([\s\S]*?)<\/td>/g)].map((m) => m[1]);
    if (cells.length < 2) continue;
    section = text(cells[0]) || section;
    const link = /href="[^"]*\/mod\/assign\/view\.php\?id=(\d+)"[^>]*>([\s\S]*?)<\/a>/.exec(cells[1]);
    if (!link) continue;
    const count = text(cells[3] ?? '');
    list.push({ section, name: text(link[2]), cmid: Number(link[1]), ...(/^\d+$/.test(count) ? { submitted: Number(count) } : {}) });
  }
  return list;
}

/** Exercise n's assignment: "מטלת בית n" (2577) or "מטלה n" (2561) in the exercises section. Anything but one match throws. */
export function findAssignment(list: Assignment[], n: number): Assignment {
  const name = new RegExp(`^מטל(?:ה|ת בית)\\s*${n}(?!\\d)`);
  const found = list.filter((a) => a.section === SECTION && name.test(a.name));
  if (found.length === 1) return found[0];
  const listed = list.map((a) => `  ${a.section} / ${a.name} (id ${a.cmid})`).join('\n') || '  (no assignments)';
  throw new Error(`${found.length ? 'more than one' : 'no'} assignment "מטלת בית ${n}" or "מטלה ${n}" in section "${SECTION}". The course lists:\n${listed}`);
}

/** One course's download, checked and extracted into its staging folder. */
interface StagedCourse {
  dept: string;
  assignment: Assignment;
  dir: string;
  worksheet?: Buffer;
}

export interface Fetched {
  ex: string;
  courses: StagedCourse[];
  warnings: string[];
}

const stagingDir = (ex: string, dept: string) => path.join(submissionsDir(ex), `${STAGING}${dept}`);

function removeStaging(ex: string): void {
  const root = submissionsDir(ex);
  if (!fs.existsSync(root)) return;
  for (const name of fs.readdirSync(root)) if (name.startsWith(STAGING)) fs.rmSync(path.join(root, name), { recursive: true, force: true });
}

/** Extracts "download all" into `dir`, after checking that it is a zip of one folder per submission. */
function extractSubmissions(zip: Buffer, dir: string): void {
  if (zip.subarray(0, 2).toString('latin1') !== 'PK') throw new Error('"download all" answered a page, not a zip');
  const loose = new AdmZip(zip)
    .getEntries()
    .filter((e) => !e.isDirectory)
    .map((e) => e.entryName.replace(/\\/g, '/').split('/'))
    .find((parts) => parts.length < 2 || !MOODLE_FOLDER.test(parts[0]));
  if (loose) throw new Error(`the zip is not one folder per submission (${loose.join('/')}): turn on "Download submissions in folders" on the assignment's submissions page`);
  extractZip(zip, dir);
}

async function downloadCourse(ex: string, n: number, course: (typeof COURSES)[number], client: MoodleClient, warnings: string[], log: (line: string) => void): Promise<StagedCourse> {
  const index = await client.get(`/mod/assign/index.php?id=${course.id}`);
  const assignment = findAssignment(parseAssignments(index.body.toString('utf8')), n);
  const staged: StagedCourse = { dept: course.dept, assignment, dir: stagingDir(ex, course.dept) };
  fs.mkdirSync(staged.dir, { recursive: true });
  log(`${course.dept}: ${assignment.name} (id ${assignment.cmid}), ${assignment.submitted ?? '?'} submission(s)`);
  // With nothing submitted, Moodle answers "download all" with a page, so only the list's count can say "none".
  if (assignment.submitted !== 0) extractSubmissions((await client.get(`/mod/assign/view.php?id=${assignment.cmid}&action=downloadall`)).body, staged.dir);

  const noSheet = `${course.dept}: no grading worksheet (turn on the "offline grading worksheet" feedback type in the assignment's settings); the old one is kept`;
  try {
    const sheet = await client.get(`/mod/assign/view.php?id=${assignment.cmid}&plugin=offline&pluginsubtype=assignfeedback&action=viewpluginpage&pluginaction=downloadgrades`);
    if (/text\/csv/i.test(sheet.contentType) && parseWorksheet(sheet.body.toString('utf8'), course.dept).length) staged.worksheet = sheet.body;
    else warnings.push(noSheet);
  } catch (error) {
    warnings.push(`${noSheet}: ${(error as Error).message}`);
  }
  return staged;
}

/** Downloads every course into staging folders. Nothing local changes; on a failure the staging folders are removed. */
export async function download(ex: string, client: MoodleClient, log: (line: string) => void = () => {}): Promise<Fetched> {
  const n = Number(/^ex(\d+)$/.exec(ex)?.[1]);
  if (!n) throw new Error(`not an exercise key: ${ex}`);
  removeStaging(ex);
  const fetched: Fetched = { ex, courses: [], warnings: [] };
  try {
    for (const course of COURSES) {
      try {
        fetched.courses.push(await downloadCourse(ex, n, course, client, fetched.warnings, log));
      } catch (error) {
        throw new Error(`course ${course.id} (${course.dept}): ${(error as Error).message}`);
      }
    }
  } catch (error) {
    removeStaging(ex);
    throw error;
  }
  return fetched;
}

export interface Entry {
  id: string;
  name: string;
}

export interface CourseReport {
  dept: string;
  assignment: Assignment;
  submissions: number;
  added: Entry[];
  /** `annotated`: the grader has marks on it, which may no longer line up with its pages. */
  changed: (Entry & { annotated: boolean })[];
  removed: Entry[];
  worksheet: boolean;
}

/** The Moodle folders under `dir` by participant ID: the uploader's name and a fingerprint of the files. */
function snapshot(dir: string): Map<string, { name: string; files: string[] }> {
  const out = new Map<string, { name: string; files: string[] }>();
  if (!fs.existsSync(dir)) return out;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const m = e.isDirectory() ? MOODLE_FOLDER.exec(e.name) : null;
    if (!m) continue;
    const folder = path.join(dir, e.name);
    const files = listFiles(folder).map((f) => `${m[3]}/${f} ${sha256(fs.readFileSync(path.join(folder, f)))}`);
    out.set(m[2], { name: m[1], files: [...(out.get(m[2])?.files ?? []), ...files].sort() });
  }
  return out;
}

const byId = (a: Entry, b: Entry) => a.id.localeCompare(b.id, undefined, { numeric: true });

/** Replaces each department folder with its staged download and writes the worksheets; returns what changed. */
export function install(f: Fetched): CourseReport[] {
  const reports = f.courses.map((c): CourseReport => {
    const before = snapshot(path.join(submissionsDir(f.ex), c.dept));
    const after = snapshot(c.dir);
    const entry = ([id, s]: [string, { name: string }]): Entry => ({ id, name: s.name });
    return {
      dept: c.dept,
      assignment: c.assignment,
      submissions: after.size,
      added: [...after].filter(([id]) => !before.has(id)).map(entry).sort(byId),
      changed: [...after]
        .filter(([id, s]) => before.has(id) && before.get(id)!.files.join('\n') !== s.files.join('\n'))
        .map((e) => ({ ...entry(e), annotated: fs.existsSync(marksFile(f.ex, e[0])) }))
        .sort(byId),
      removed: [...before].filter(([id]) => !after.has(id)).map(entry).sort(byId),
      worksheet: !!c.worksheet,
    };
  });
  for (const c of f.courses) {
    const target = path.join(submissionsDir(f.ex), c.dept);
    fs.rmSync(target, { recursive: true, force: true });
    fs.renameSync(c.dir, target);
    if (c.worksheet) writeFileAtomic(path.join(moodleDir(f.ex), `${c.dept}.csv`), c.worksheet);
  }
  return reports;
}
