import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { exportAnnotated } from '../../gui/doc/export';
import { writeFileAtomic } from '../files';
import { loadManifest } from '../manifest';
import { resultsDir } from '../paths';
import type { MoodleClient, MoodleReader } from './client';
import { moodleEntries } from './entries';
import { COURSES, findAssignment, parseAssignments } from './fetch';
import { readGradingTable, type GradingRow, type GradingTable } from './grading-page';
import { decode, findForm, formFields, tags, text } from './html';
import { MEMBER_REVIEWS } from './result-members';

/**
 * Publishes an exercise's grades to Moodle, in both courses, without notifying anyone
 * (docs/superpowers/specs/2026-12-15-moodle-publish-design.md). `preview` only reads: it writes a plan of what each
 * student's row holds now and what it would get. `publish` takes that plan's id, reads Moodle again and stops if a
 * chosen group changed since, saves, then reads the rows back to check them. The unit is the group: every member
 * named on the submission gets its grade, and a group with a partner who can't be placed is held whole.
 */

export type Mode = 'grade' | 'comments' | 'pdf';
export const MODES: readonly Mode[] = ['grade', 'comments', 'pdf'];
/** A plan's id: 8 hex digits. */
export const PLAN_ID = /^[0-9a-f]{8}$/;

export interface PlanCourse {
  dept: string;
  course: number;
  cmid: number;
  assignment: string;
}

export interface PlanStudent {
  name: string;
  participantId?: string;
  dept?: string;
  /** The student's Moodle user, from the grading table. */
  userid?: number;
  /** The row as Moodle has it now. */
  moodle?: Pick<GradingRow, 'grade' | 'comments' | 'feedbackFiles' | 'modified' | 'attempt'>;
  /** Whether publishing changes the row. */
  change: boolean;
}

export interface PlanGroup {
  /** The submission. */
  id: string;
  /** ready: a row changes; unchanged: Moodle has it all; held: a partner can't be placed; skipped: not checked yet. */
  status: 'ready' | 'unchanged' | 'held' | 'skipped';
  /** Why it is held or skipped (Hebrew). */
  reasons: string[];
  grade?: number;
  /** The feedback as Moodle stores it, in comments mode: HTML, one comment per line. */
  comments?: string;
  students: PlanStudent[];
}

export interface Plan {
  id: string;
  ex: string;
  mode: Mode;
  created: string;
  courses: PlanCourse[];
  groups: PlanGroup[];
}

/** An assignment's grading page in Moodle, for a link. */
export interface GradingPage {
  dept: string;
  url: string;
}

/** The path of an assignment's grading page (its course module), on any Moodle site. */
export const gradingPath = (cmid: number) => `/mod/assign/view.php?action=grading&id=${cmid}`;

export interface PublishLog {
  planId: string;
  mode: Mode;
  at: string;
  /** The grading page of the assignment in each course published to (absent in logs from before it was recorded). */
  pages?: GradingPage[];
  /** What Moodle answered to each save. */
  messages: string[];
  groups: { id: string; ok: boolean; students: { name: string; dept: string; ok: boolean; problem?: string }[] }[];
}

const NOT_ON_PAGE = 'לא נמצא/ה בטבלת הציונים של המטלה במודל (ייתכן שמסנן בטבלה מסתיר אותו/ה)';
const TWICE_ON_PAGE = 'מופיע/ה יותר מפעם אחת בטבלת הציונים במודל';
const NO_COURSE = 'הקורס אינו אחד מקורסי המודל';
const NO_MEMBERS = 'לא ידועים חברי הקבוצה';
const UNGRADED = 'טרם נבדקה';
const IN_REVIEW = 'ממתינה לבדיקה';
/** Member review reasons that leave a partner unplaced; FUZZY names a match that was made. */
const UNRESOLVED = Object.entries(MEMBER_REVIEWS).flatMap(([key, prefix]) => (key === 'FUZZY' ? [] : [prefix]));

const publishDir = (ex: string) => path.join(resultsDir(ex), 'moodle-publish');
const planFile = (ex: string) => path.join(publishDir(ex), 'plan.json');
export const logFile = (ex: string, planId: string) => path.join(publishDir(ex), `log-${planId}.json`);

/** The checked PDF's name in Moodle: a second publish replaces it, and the row's other feedback files stay. */
export const pdfName = (assignment: string) => `${assignment} - בדיקה.pdf`;

const normal = (s: string) => s.replace(/\s+/g, ' ').trim();
const escapeHtml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
/** The feedback as Moodle should store it: each line escaped, the lines joined with <br>. */
const toHtml = (feedback: string) => feedback.split('\n').map(escapeHtml).join('<br>');
const sameGrade = (moodle: string, grade: number) => moodle.trim() !== '' && Math.abs(Number(moodle.replace(',', '.')) - grade) < 0.005;
/** Moodle has our comments: as our HTML, or as the plain text typed by hand from the GUI's list. */
const sameComments = (moodle: string, html: string) => {
  const lines = (s: string) => s.replace(/\r\n?/g, '\n').trim();
  return moodle === html || lines(moodle) === lines(decode(html.split('<br>').join('\n')));
};
const formatGrade = (grade: number) => String(Math.round(grade * 100) / 100);

/** The exercise's assignment in one course, with its grading table as read. */
export interface MoodleCourse {
  plan: PlanCourse;
  table: GradingTable;
}

/** The exercise's assignment and grading table in each course the roster has students in. */
async function readMoodle(ex: string, depts: Set<string>, client: MoodleReader, log: (line: string) => void): Promise<Map<string, MoodleCourse>> {
  const n = Number(/^ex(\d+)$/.exec(ex)?.[1]);
  if (!n) throw new Error(`not an exercise key: ${ex}`);
  const courses = new Map<string, MoodleCourse>();
  for (const c of COURSES.filter((x) => depts.has(x.dept))) {
    const assignment = findAssignment(parseAssignments((await client.get(`/mod/assign/index.php?id=${c.id}`)).body.toString('utf8')), n);
    const table = await readGradingTable(client, assignment.cmid);
    log(`${c.dept}: ${assignment.name} (id ${assignment.cmid}), ${table.rows.length} student(s) in Moodle`);
    courses.set(c.dept, { plan: { dept: c.dept, course: c.id, cmid: assignment.cmid, assignment: assignment.name }, table });
  }
  return courses;
}

/** Each submission as a group: its members placed on the grading tables, and what publishing would change. */
function planGroups(ex: string, mode: Mode, courses: Map<string, MoodleCourse>): PlanGroup[] {
  const entries = moodleEntries(ex);
  const rows = entries.courses.flatMap((c) => c.rows.map((r) => ({ ...r, dept: c.dept })));
  return loadManifest(ex).map((sub): PlanGroup => {
    const mine = rows.filter((r) => r.submissionId === sub.id);
    const reasons = [
      ...entries.unmatched.filter((u) => u.submissionId === sub.id).map((u) => `${u.name}: ${u.reason}`),
      ...(sub.reviews ?? []).filter((r) => UNRESOLVED.some((p) => r.startsWith(p))),
      ...(sub.members?.length ? [] : [NO_MEMBERS]),
    ];
    const grade = mine[0]?.grade;
    const comments = mine[0] && mode === 'comments' ? toHtml(mine[0].feedback) : undefined;
    const students = (sub.members ?? []).map((m): PlanStudent => {
      const row = mine.find((r) => r.participantId === m.participantId);
      if (!row) return { name: m.name, ...(m.participantId ? { participantId: m.participantId } : {}), change: false };
      const student: PlanStudent = { name: row.name, participantId: row.participantId, dept: row.dept, change: false };
      const course = courses.get(row.dept);
      const hits = course ? course.table.rows.filter((r) => normal(r.name) === normal(row.name)) : [];
      if (!course) reasons.push(`${row.name}: ${NO_COURSE} (${row.dept})`);
      else if (hits.length !== 1) reasons.push(`${row.name}: ${hits.length ? TWICE_ON_PAGE : NOT_ON_PAGE}`);
      else {
        const { userid, grade: g, comments: c, feedbackFiles, modified, attempt } = hits[0];
        Object.assign(student, { userid, moodle: { grade: g, comments: c, feedbackFiles, modified, attempt } });
        student.change =
          grade !== undefined &&
          (!sameGrade(g, grade) || (comments !== undefined && !sameComments(c, comments)) || (mode === 'pdf' && !feedbackFiles.includes(pdfName(course.plan.assignment))));
      }
      return student;
    });
    let status: PlanGroup['status'] = 'held';
    if (!reasons.length) {
      const waiting = mine.filter((r) => r.status !== 'graded');
      reasons.push(...new Set(waiting.map((r) => (r.status === 'ungraded' ? UNGRADED : r.reason ? `${IN_REVIEW}: ${r.reason}` : IN_REVIEW))));
      status = reasons.length ? 'skipped' : students.some((s) => s.change) ? 'ready' : 'unchanged';
    }
    return { id: sub.id, status, reasons: [...new Set(reasons)], ...(grade !== undefined ? { grade } : {}), ...(comments !== undefined ? { comments } : {}), students };
  });
}

async function buildPlan(ex: string, mode: Mode, client: MoodleReader, log: (line: string) => void): Promise<{ plan: Plan; courses: Map<string, MoodleCourse> }> {
  const depts = new Set(moodleEntries(ex).courses.map((c) => c.dept));
  const courses = await readMoodle(ex, depts, client, log);
  const plan: Plan = {
    id: randomBytes(4).toString('hex'),
    ex,
    mode,
    created: new Date().toISOString(),
    courses: [...courses.values()].map((c) => c.plan),
    groups: planGroups(ex, mode, courses),
  };
  return { plan, courses };
}

/** Reads Moodle and writes the plan (results/<ex>/moodle-publish/plan.json). Sends nothing but GETs. */
export async function preview(ex: string, mode: Mode, client: MoodleReader, log: (line: string) => void = () => {}): Promise<Plan> {
  const { plan } = await buildPlan(ex, mode, client, log);
  fs.mkdirSync(publishDir(ex), { recursive: true });
  writeFileAtomic(planFile(ex), JSON.stringify(plan, null, 2));
  return plan;
}

export function loadPlan(ex: string): Plan | undefined {
  return fs.existsSync(planFile(ex)) ? (JSON.parse(fs.readFileSync(planFile(ex), 'utf8')) as Plan) : undefined;
}

/** The log of the plan's publish; undefined while it hasn't been published. */
export function loadLog(ex: string, planId: string): PublishLog | undefined {
  const file = logFile(ex, planId);
  return PLAN_ID.test(planId) && fs.existsSync(file) ? (JSON.parse(fs.readFileSync(file, 'utf8')) as PublishLog) : undefined;
}

/** The message Moodle shows after a save (its notification box), '' when there is none. */
function moodleMessage(html: string): string {
  const box = /<div\b[^>]*\bclass="alert alert-\w+[^"]*"[^>]*>([\s\S]*?)(?:<button\b|<\/div>)/.exec(html);
  return box ? text(box[1]) : '';
}

/** grade and comments modes: one quick-grading save per course, of the chosen groups' rows that change. */
async function saveQuick(mode: Mode, groups: PlanGroup[], courses: Map<string, MoodleCourse>, client: MoodleClient, messages: string[], log: (line: string) => void): Promise<void> {
  for (const { plan: course, table } of courses.values()) {
    const fields: [string, string][] = Object.entries(table.form).filter(([name]) => name !== 'sendstudentnotifications');
    let count = 0;
    for (const g of groups) {
      for (const s of g.students.filter((x) => x.dept === course.dept && x.change)) {
        fields.push([`grademodified_${s.userid}`, s.moodle!.modified], [`gradeattempt_${s.userid}`, s.moodle!.attempt], [`quickgrade_${s.userid}`, formatGrade(g.grade!)]);
        if (mode === 'comments') fields.push([`quickgrade_comments_${s.userid}`, g.comments!]);
        count++;
      }
    }
    if (!count) continue;
    fields.push(['sendstudentnotifications', '0']);
    // A failed save is reported and the other course still gets its save; the check afterwards says what arrived.
    let message: string;
    try {
      message = moodleMessage((await client.write('/mod/assign/view.php', fields)).body.toString('utf8')) || '(no message)';
    } catch (error) {
      message = `the save failed: ${(error as Error).message}`;
    }
    messages.push(`${course.dept}: ${message}`);
    log(`${course.dept}: sent ${count} student(s): ${message}`);
  }
}

/** The JSON object literal that starts at `start` (a script's options), or undefined. */
function jsonAt(s: string, start: number): unknown {
  let depth = 0;
  let quoted = false;
  for (let i = start; i < s.length; i++) {
    const ch = s[i];
    if (quoted) {
      if (ch === '\\') i++;
      else if (ch === '"') quoted = false;
    } else if (ch === '"') quoted = true;
    else if (ch === '{') depth++;
    else if (ch === '}' && --depth === 0) return JSON.parse(s.slice(start, i + 1));
  }
  return undefined;
}

interface FileManager {
  itemid: number;
  client_id: string;
  maxbytes: string | number;
  areamaxbytes: string | number;
  author: string;
  target?: string;
  context: { id: number };
  filepicker: { repositories: Record<string, { id: string; type: string }> };
}

/** The grade form's feedback-files manager: its options as the page's script passes them to the file picker. */
function fileManager(html: string, userid: number): FileManager {
  const call = 'M.form_filemanager.init(Y, ';
  const all: FileManager[] = [];
  for (let at = html.indexOf(call); at >= 0; at = html.indexOf(call, at + 1)) {
    const options = jsonAt(html, at + call.length) as FileManager | undefined;
    if (options) all.push(options);
  }
  const found = all.find((o) => o.target === `id_files_${userid}_filemanager`) ?? all[0];
  if (!found) throw new Error('the grade form has no feedback-files manager (is "Feedback files" on in the assignment?)');
  return found;
}

const setField = (fields: [string, string][], name: string, value: string): [string, string][] =>
  fields.some(([n]) => n === name) ? fields.map(([n, v]): [string, string] => [n, n === name ? value : v]) : [...fields, [name, value]];

/** pdf mode, one student: the grade form, the PDF into its draft area, the form saved with the grade. */
async function savePdf(course: PlanCourse, userid: number, grade: number, pdf: Buffer, client: MoodleClient): Promise<void> {
  const html = (await client.get(`/mod/assign/view.php?id=${course.cmid}&action=grade&userid=${userid}&rownum=0`)).body.toString('utf8');
  const form = findForm(html, (a) => /\bgradeform\b/.test(a.class ?? ''));
  if (!form) throw new Error('Moodle showed no grade form');
  let fields = formFields(form);
  const value = (name: string) => fields.find(([n]) => n === name)?.[1];
  if (value('action') !== 'submitgrade' || value('userid') !== String(userid)) throw new Error('the grade form is for someone else');
  const draft = value(`files_${userid}_filemanager`);
  if (!draft) throw new Error('the grade form has no feedback files (is "Feedback files" on in the assignment?)');
  const fm = fileManager(html, userid);
  const repo = Object.values(fm.filepicker.repositories).find((r) => r.type === 'upload');
  if (!repo) throw new Error('the file picker has no "upload a file" repository');
  const name = pdfName(course.assignment);
  const upload = await client.write(
    '/repository/repository_ajax.php?action=upload',
    [
      ['sesskey', value('sesskey') ?? ''],
      ['repo_id', repo.id],
      ['itemid', draft],
      ['author', fm.author],
      ['savepath', '/'],
      ['title', name],
      ['overwrite', '1'],
      ['ctx_id', String(fm.context.id)],
      ['client_id', fm.client_id],
      ['env', 'filemanager'],
      ['maxbytes', String(fm.maxbytes)],
      ['areamaxbytes', String(fm.areamaxbytes)],
    ],
    { name, data: pdf },
  );
  let answer: { error?: string; file?: string };
  try {
    answer = JSON.parse(upload.body.toString('utf8'));
  } catch {
    throw new Error('the upload answered a page, not JSON');
  }
  if (answer.error || answer.file !== name) throw new Error(`the upload failed: ${answer.error ?? `saved as ${answer.file}`}`);
  const button = tags(form, 'input').find((i) => i.name === 'savegrade');
  if (!button) throw new Error('the grade form has no "save changes" button');
  fields = setField(setField(setField(fields, 'grade', formatGrade(grade)), 'sendstudentnotifications', '0'), 'addattempt', '0');
  const saved = await client.write('/mod/assign/view.php', [...fields, ['savegrade', button.value ?? '']]);
  if (saved.url.searchParams.get('action') !== 'savegradingresult') throw new Error(`Moodle did not save the grade form${moodleMessage(saved.body.toString('utf8')) ? `: ${moodleMessage(saved.body.toString('utf8'))}` : ''}`);
}

/** pdf mode: each chosen group's checked PDF (the document view's export) to every member. */
async function savePdfs(ex: string, groups: PlanGroup[], courses: Map<string, MoodleCourse>, client: MoodleClient, problems: Map<number, string>, log: (line: string) => void): Promise<void> {
  for (const g of groups) {
    let pdf: Buffer;
    try {
      pdf = fs.readFileSync(await exportAnnotated(ex, g.id));
    } catch (error) {
      for (const s of g.students) problems.set(s.userid!, `the PDF could not be made: ${(error as Error).message}`);
      continue;
    }
    for (const s of g.students) {
      try {
        await savePdf(courses.get(s.dept!)!.plan, s.userid!, g.grade!, pdf, client);
        log(`${g.id}: ${s.name} saved`);
      } catch (error) {
        problems.set(s.userid!, (error as Error).message);
      }
    }
  }
}

/** Reads every published row back: the grade, and the comments or the PDF. */
function verify(mode: Mode, groups: PlanGroup[], courses: Map<string, MoodleCourse>, problems: Map<number, string>): PublishLog['groups'] {
  return groups.map((g) => {
    const students = g.students.map((s) => {
      const course = courses.get(s.dept!)!;
      const row = course.table.rows.find((r) => r.userid === s.userid);
      let problem = problems.get(s.userid!);
      if (!row) problem ??= 'not on the grading table any more';
      else if (!sameGrade(row.grade, g.grade!)) problem ??= `Moodle has the grade ${row.grade || '-'}, not ${formatGrade(g.grade!)}`;
      else if (mode === 'comments' && !sameComments(row.comments, g.comments!)) problem ??= 'Moodle does not have the comments';
      else if (mode === 'pdf' && !row.feedbackFiles.includes(pdfName(course.plan.assignment))) problem ??= 'Moodle does not have the PDF';
      return { name: s.name, dept: s.dept!, ok: !problem, ...(problem ? { problem } : {}) };
    });
    return { id: g.id, ok: students.every((s) => s.ok), students };
  });
}

/**
 * The start of a publish, and of its dry run: the plan `planId` must be the latest preview, and the chosen groups (or
 * every ready one) ready or unchanged. Reads Moodle again, only reading, and stops if a chosen group changed since the
 * preview, in Moodle or in the grades.
 */
export async function prepare(
  ex: string,
  planId: string,
  groupIds: string[] | undefined,
  client: MoodleReader,
  log: (line: string) => void,
): Promise<{ saved: Plan; ids: string[]; groups: PlanGroup[]; courses: Map<string, MoodleCourse> }> {
  const saved = loadPlan(ex);
  if (!saved || saved.id !== planId) throw new Error(`plan ${planId} is not the latest preview${saved ? ` (${saved.id})` : ''}: preview again`);
  const ids = groupIds ?? saved.groups.filter((g) => g.status === 'ready').map((g) => g.id);
  if (!ids.length) throw new Error('no group is ready to publish');
  for (const id of ids) {
    const g = saved.groups.find((x) => x.id === id);
    if (!g) throw new Error(`group ${id} is not in the plan`);
    if (g.status === 'held' || g.status === 'skipped') throw new Error(`group ${id} is ${g.status}: ${g.reasons.join('; ')}`);
  }
  const { plan: fresh, courses } = await buildPlan(ex, saved.mode, client, log);
  const same = (id: string) => JSON.stringify(fresh.groups.find((g) => g.id === id)) === JSON.stringify(saved.groups.find((g) => g.id === id));
  const changed = ids.filter((id) => !same(id));
  if (changed.length) throw new Error(`changed since the preview, in Moodle or in the grades: ${changed.join(', ')}. Nothing was sent: preview again`);
  return { saved, ids, groups: fresh.groups.filter((g) => ids.includes(g.id)), courses };
}

/**
 * Publishes the plan `planId` (the latest preview): the chosen groups, or every ready one. Stops before sending
 * anything if a chosen group changed since the preview (`prepare`). Writes the log next to the plan.
 */
export async function publish(ex: string, planId: string, groupIds: string[] | undefined, client: MoodleClient, log: (line: string) => void = () => {}): Promise<PublishLog> {
  const { saved, groups, courses } = await prepare(ex, planId, groupIds, client, log);
  const messages: string[] = [];
  const problems = new Map<number, string>();
  if (saved.mode === 'pdf') await savePdfs(ex, groups, courses, client, problems, log);
  else await saveQuick(saved.mode, groups, courses, client, messages, log);

  const after = await readMoodle(ex, new Set(courses.keys()), client, () => {});
  const pages = [...courses.values()].map((c) => ({ dept: c.plan.dept, url: new URL(gradingPath(c.plan.cmid), client.base).href }));
  const result: PublishLog = { planId, mode: saved.mode, at: new Date().toISOString(), pages, messages, groups: verify(saved.mode, groups, after, problems) };
  writeFileAtomic(logFile(ex, planId), JSON.stringify(result, null, 2));
  return result;
}
