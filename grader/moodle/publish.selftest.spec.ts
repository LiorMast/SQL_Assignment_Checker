import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { expect, test } from '@playwright/test';
import { flag, tinyPdf } from '../../gui/test-fixtures';
import type { StudentResult, Submission } from '../types';
import { FAKE_PASSWORD, FAKE_USER, RECORD_MODIFIED, startFakeMoodle, student, type FakeMoodle, type FakeStudent } from './fake-moodle';
import type { Plan } from './publish';
import { MEMBER_REVIEWS } from './result-members';

const CLI = path.join(__dirname, '..', 'publish.ts');
const CS = 'מדעי המחשב';
const CE = 'הנדסת מחשבים';

// Synthetic people: [participant ID, name, Moodle user id].
const P = {
  dana: ['1001', 'דנה לוי', 11],
  ron: ['1002', 'רון שמיר', 12],
  noa: ['1003', 'נועה בר', 13],
  uri: ['1004', 'אורי גל', 14],
  maya: ['1005', 'מאיה טל', 15],
  adi: ['1006', 'עדי רז', 16],
  other: ['1007', 'תלמיד אחר', 17],
  amir: ['2001', 'אמיר כץ', 21],
  yael: ['2002', 'יעל אור', 22],
} as const;
type Who = keyof typeof P;
const UNKNOWN = 'שותף לא מזוהה';
const PDF_CS = 'מטלת בית 1 - בדיקה.pdf';
const PDF_CE = 'מטלה 1 - בדיקה.pdf';

const member = (who: Who, dept: string) => ({ participantId: P[who][0], name: P[who][1], dept, matched: true });
const sheet = (...who: Who[]) => `Identifier,Full name,Status\n${who.map((w) => `${P[w][0]},${P[w][1]},Submitted`).join('\n')}\n`;

/**
 * ex1 in both courses:
 * - 111111: a pair where only Dana uploaded (Ron is named in the PDF)
 * - 222222: a pair across the two courses
 * - 333333: Uri with a partner the roster lacks, marked checked: held
 * - 444444: not checked yet: skipped
 * - 555555: Maya with Adi, who is missing from Moodle's grading table: held
 * - 666666: a PDF that names no one, marked checked: the partner is unknown, so held
 */
function makeRoot(): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'publish-'));
  const write = (rel: string, data: string | Uint8Array) => {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), data);
  };
  write(`exercises/ex1/moodle/${CS}.csv`, sheet('dana', 'ron', 'noa', 'uri', 'maya', 'adi', 'other'));
  write(`exercises/ex1/moodle/${CE}.csv`, sheet('amir', 'yael'));
  const unmatched = `${MEMBER_REVIEWS.UNMATCHED}${UNKNOWN}`;
  const subs: Submission[] = [
    { id: '111111', source: 's1', uploaders: ['1001'], members: [member('dana', CS), member('ron', CS)] },
    { id: '222222', source: 's2', uploaders: ['1003'], members: [member('noa', CS), member('amir', CE)] },
    { id: '333333', source: 's3', uploaders: ['1004'], members: [member('uri', CS), { name: UNKNOWN, matched: false }], reviews: [unmatched] },
    { id: '444444', source: 's4', uploaders: ['2002'], members: [member('yael', CE)] },
    { id: '555555', source: 's5', uploaders: ['1005'], members: [member('maya', CS), member('adi', CS)] },
    { id: '666666', source: 's6', uploaders: ['1007'], members: [member('other', CS)], reviews: [MEMBER_REVIEWS.NO_NAMES] },
  ];
  write('.work/ex1/manifest.json', JSON.stringify(subs));
  for (const s of subs) write(`.work/ex1/${s.id}/main.pdf`, tinyPdf());
  const results: StudentResult[] = [
    { id: '111111', graded: true, flags: [flag('DDL_ERRORS', 4, 'CREATE TABLE <Trip>')], review: [] },
    { id: '222222', graded: true, flags: [], review: [] },
    { id: '333333', graded: true, flags: [], review: [unmatched] },
    { id: '444444', graded: true, flags: [], review: ['נראה כמו פתרון של השנה שעברה'] },
    { id: '555555', graded: true, flags: [], review: [] },
    { id: '666666', graded: true, flags: [], review: [MEMBER_REVIEWS.NO_NAMES] },
  ];
  write('results/ex1/results.json', JSON.stringify(results));
  write('manual-submissions/ex1/grade-edits.json', JSON.stringify({ version: 1, groups: { '333333': { checked: true }, '666666': { checked: true } } }));
  return root;
}

const moodleStudent = (who: Who, over: Partial<FakeStudent> = {}) => student(P[who][2], P[who][1], over);
/** Ex1 in Moodle; Adi is not on 2577's grading table. Three rows a page: 2577's table has two pages, Noa on the second. */
const assignments = () => [
  { course: 2577, cmid: 101, section: 'תרגילי בית', name: 'מטלת בית 1', students: (['dana', 'ron', 'uri', 'maya', 'noa', 'other'] as Who[]).map((w) => moodleStudent(w)) },
  { course: 2577, cmid: 102, section: 'תרגילי בית', name: 'מטלת בית 2', students: [moodleStudent('dana')] },
  { course: 2561, cmid: 201, section: 'תרגילי בית', name: 'מטלה 1', students: (['amir', 'yael'] as Who[]).map((w) => moodleStudent(w)) },
];

test.describe('Moodle publish', () => {
  let m: FakeMoodle;
  let root: string;
  const inMoodle = (who: Who) => m.state.assignments.flatMap((a) => (a.cmid === 102 ? [] : a.students)).find((s) => s.userid === P[who][2])!;
  const plan = (): Plan => JSON.parse(fs.readFileSync(path.join(root, 'results/ex1/moodle-publish/plan.json'), 'utf8'));
  const group = (id: string) => plan().groups.find((g) => g.id === id)!;
  const posts = (action: string) => m.state.requests.filter((r) => r.method === 'POST' && r.fields.some(([k, v]) => k === 'action' && v === action));
  const posted = (action: string) => posts(action).flatMap((r) => r.fields.flatMap(([k]) => (/^grademodified_(\d+)$/.exec(k) ? [Number(k.slice(14))] : [])));

  async function cli(...args: string[]) {
    const env = { ...process.env, GRADER_DATA_ROOT: root, GRADER_MOODLE_URL: m.url, MOODLE_USERNAME: FAKE_USER, MOODLE_PASSWORD: FAKE_PASSWORD };
    try {
      const { stdout, stderr } = await promisify(execFile)(process.execPath, ['--import', 'tsx', CLI, 'ex1', ...args], { env, encoding: 'utf8' });
      return { code: 0, stdout, stderr };
    } catch (error) {
      const e = error as { code: number; stdout: string; stderr: string };
      return { code: e.code, stdout: e.stdout, stderr: e.stderr };
    }
  }
  /** Previews in `mode`, then publishes the plan (the ready groups, or `groups`). */
  async function publish(mode: string, ...groups: string[]) {
    const preview = await cli('--mode', mode);
    expect(preview.stderr).toBe('');
    expect(preview.code).toBe(0);
    m.state.requests.length = 0;
    return cli('--confirm', plan().id, ...(groups.length ? ['--groups', groups.join(',')] : []));
  }
  /** Every grading save carries exactly one sendstudentnotifications, 0, and Moodle recorded no notification. */
  function expectNoNotification() {
    for (const r of [...posts('quickgrade'), ...posts('submitgrade')]) expect(r.fields.filter(([k]) => k === 'sendstudentnotifications')).toEqual([['sendstudentnotifications', '0']]);
    expect(m.state.notifications).toEqual([]);
  }

  test.beforeEach(async () => {
    m = await startFakeMoodle(assignments());
    root = makeRoot();
  });
  test.afterEach(async () => {
    await m.close();
    fs.rmSync(root, { recursive: true, force: true });
  });

  test('the preview only reads, and lists every group with all its members', async () => {
    const r = await cli('--mode', 'comments');
    expect(r.stderr).toBe('');
    expect(r.code).toBe(0);
    expect(m.state.requests.filter((q) => q.method !== 'GET').map((q) => q.path)).toEqual(['/login/index.php']);
    const p = plan();
    expect(r.stdout).toContain(`--confirm ${p.id}`);
    expect(p.courses).toEqual([
      { dept: CS, course: 2577, cmid: 101, assignment: 'מטלת בית 1' },
      { dept: CE, course: 2561, cmid: 201, assignment: 'מטלה 1' },
    ]);
    const names = (id: string) => group(id).students.map((s) => [s.name, s.dept, s.userid]);
    expect(group('111111').status).toBe('ready');
    expect(names('111111')).toEqual([[P.dana[1], CS, 11], [P.ron[1], CS, 12]]);
    expect(group('222222').status).toBe('ready');
    expect(names('222222')).toEqual([[P.noa[1], CS, 13], [P.amir[1], CE, 21]]);
    expect(group('111111').comments).toBe(`• שגיאות בהרצת ה-DDL ב-SQL Server (CREATE TABLE &lt;Trip&gt;)<br>ציון: ${group('111111').grade}`);
    expect(group('333333')).toMatchObject({ status: 'held' });
    expect(group('333333').reasons.join('\n')).toContain(UNKNOWN);
    expect(group('555555')).toMatchObject({ status: 'held' });
    expect(group('555555').reasons.join('\n')).toContain(P.adi[1]);
    expect(group('666666')).toMatchObject({ status: 'held', reasons: [MEMBER_REVIEWS.NO_NAMES] });
    expect(group('444444')).toMatchObject({ status: 'skipped' });
  });

  test('every member of a group gets the grade and the comments, in their own course, and no one is notified', async () => {
    const r = await publish('comments');
    expect(r.stderr).toBe('');
    expect(r.code).toBe(0);
    // One save per course, of exactly the ready groups' members: Ron didn't upload; Noa and Amir are in two courses.
    expect(posts('quickgrade').map((q) => q.fields.find(([k]) => k === 'id')![1])).toEqual(['101', '201']);
    expect(posted('quickgrade')).toEqual([11, 12, 13, 21]);
    const { grade, comments } = group('111111');
    expect(grade).toBe(96);
    for (const w of ['dana', 'ron'] as Who[]) expect(inMoodle(w)).toMatchObject({ grade, comments });
    for (const w of ['noa', 'amir'] as Who[]) expect(inMoodle(w)).toMatchObject({ grade: 100, comments: 'ציון: 100' });
    // Held, skipped and uninvolved students are untouched.
    for (const w of ['uri', 'maya', 'yael', 'other'] as Who[]) expect(inMoodle(w)).toMatchObject({ grade: null, comments: '' });
    expectNoNotification();
    expect(r.stdout).toMatch(/111111.*דנה לוי.*רון שמיר/);
    const log = JSON.parse(fs.readFileSync(path.join(root, `results/ex1/moodle-publish/log-${plan().id}.json`), 'utf8'));
    expect(log.groups.map((g: { id: string; ok: boolean }) => [g.id, g.ok])).toEqual([['111111', true], ['222222', true]]);
  });

  test('grade mode sends no comments, and Moodle keeps the ones it has', async () => {
    inMoodle('dana').comments = 'נכתב ביד';
    const r = await publish('grade');
    expect(r.code).toBe(0);
    expect(posts('quickgrade').flatMap((q) => q.fields).filter(([k]) => k.startsWith('quickgrade_comments_'))).toEqual([]);
    expect(inMoodle('dana')).toMatchObject({ grade: 96, comments: 'נכתב ביד' });
    expect(inMoodle('ron')).toMatchObject({ grade: 96, comments: '' });
    expectNoNotification();
  });

  test('a row Moodle already has is not sent: as our HTML, or as the plain text typed by hand', async () => {
    const html = `• שגיאות בהרצת ה-DDL ב-SQL Server (CREATE TABLE &lt;Trip&gt;)<br>ציון: 96`;
    Object.assign(inMoodle('dana'), { grade: 96, comments: html, modified: 1_700_000_000 });
    Object.assign(inMoodle('noa'), { grade: 100, comments: 'ציון: 100', modified: 1_700_000_000 });
    Object.assign(inMoodle('amir'), { grade: 100, comments: 'ציון: 100\r\n', modified: 1_700_000_000 });
    const r = await publish('comments');
    expect(r.code).toBe(0);
    expect(group('222222').status).toBe('unchanged');
    expect(posted('quickgrade')).toEqual([12]);
    expect(inMoodle('ron')).toMatchObject({ grade: 96, comments: html });
  });

  test('a group with an unresolved partner is held whole, even when checked, and cannot be published', async () => {
    const r = await publish('comments', '333333');
    expect(r.code).toBe(1);
    expect(r.stderr).toContain('333333');
    expect(posts('quickgrade')).toEqual([]);
    expect(inMoodle('uri').grade).toBeNull();
  });

  test('a name the grading table shows twice holds its group', async () => {
    m.state.assignments[0].students.push(student(18, P.ron[1]));
    await cli('--mode', 'comments');
    expect(group('111111').status).toBe('held');
    expect(group('111111').reasons.join('\n')).toContain(P.ron[1]);
  });

  test('a grade changed in Moodle since the preview stops the publish before anything is sent', async () => {
    expect((await cli('--mode', 'comments')).code).toBe(0);
    Object.assign(inMoodle('ron'), { grade: 70, modified: 1_900_000_000 });
    m.state.requests.length = 0;
    const r = await cli('--confirm', plan().id);
    expect(r.code).toBe(1);
    expect(r.stderr).toContain('111111');
    expect(r.stderr).toMatch(/preview again/i);
    expect(posts('quickgrade')).toEqual([]);
  });

  test("Moodle's refusal of a save is reported, and its groups are left incomplete", async () => {
    m.state.beforeSave = () => {
      // Someone grades Ron between our read and our save: Moodle refuses 2577's save whole.
      if (inMoodle('ron').modified === '') inMoodle('ron').modified = 1_900_000_000;
    };
    const r = await publish('comments');
    expect(r.code).toBe(1);
    // Moodle's message, white space collapsed as the page shows it.
    expect(r.stdout + r.stderr).toContain(RECORD_MODIFIED.replace(/\s+/g, ' ').trim());
    expect(r.stdout + r.stderr).toMatch(/111111/);
    expect(inMoodle('dana').grade).toBeNull();
    // 2561's save went through: Amir has the grade, Noa (2577) doesn't, so 222222 is incomplete too.
    expect(inMoodle('amir').grade).toBe(100);
    const log = JSON.parse(fs.readFileSync(path.join(root, `results/ex1/moodle-publish/log-${plan().id}.json`), 'utf8'));
    expect(log.groups.map((g: { id: string; ok: boolean }) => [g.id, g.ok])).toEqual([['111111', false], ['222222', false]]);
  });

  test('the check after saving names a member whose grade did not arrive', async () => {
    m.state.ignore.add(P.ron[2]);
    const r = await publish('comments');
    expect(r.code).toBe(1);
    expect(r.stdout + r.stderr).toMatch(/111111.*רון שמיר|רון שמיר.*111111/);
  });

  test('--dry-run needs --confirm, and --rebuild needs --dry-run', async () => {
    for (const args of [
      ['--mode', 'grade', '--dry-run'],
      ['--confirm', '0123abcd', '--rebuild'],
    ]) {
      const r = await cli(...args);
      expect(r.code).toBe(1);
      expect(r.stderr).toContain('--dry-run');
    }
    expect(m.state.requests).toEqual([]);
  });

  test('only the latest preview can be published, and --groups limits it to the chosen groups', async () => {
    expect((await cli('--mode', 'comments')).code).toBe(0);
    const first = plan().id;
    expect((await cli('--mode', 'comments')).code).toBe(0);
    expect(plan().id).not.toBe(first);
    let r = await cli('--confirm', first);
    expect(r.code).toBe(1);
    expect(posts('quickgrade')).toEqual([]);

    r = await cli('--confirm', plan().id, '--groups', '222222');
    expect(r.code).toBe(0);
    expect(posted('quickgrade')).toEqual([13, 21]);
    expect(inMoodle('dana').grade).toBeNull();
  });

  test('the preview stops when quick grading is off, and says what to turn on', async () => {
    m.state.quickgrading = false;
    const r = await cli('--mode', 'grade');
    expect(r.code).toBe(1);
    expect(r.stderr).toContain('Quick grading');
  });

  test('pdf mode gives every member the checked PDF and the grade, keeps other files and comments, and notifies no one', async () => {
    inMoodle('dana').files.set('הערות.pdf', Buffer.from('%PDF-old'));
    inMoodle('dana').comments = 'נכתב ביד';
    const r = await publish('pdf');
    expect(r.stderr).toBe('');
    expect(r.code).toBe(0);
    expect(posts('quickgrade')).toEqual([]);
    const saved = posts('submitgrade').map((q) => Number(q.fields.find(([k]) => k === 'userid')![1]));
    expect(saved).toEqual([11, 12, 13, 21]);
    for (const q of posts('submitgrade')) expect(q.fields.filter(([k]) => k === 'addattempt')).toEqual([['addattempt', '0']]);
    for (const [w, file] of [['dana', PDF_CS], ['ron', PDF_CS], ['noa', PDF_CS], ['amir', PDF_CE]] as [Who, string][]) {
      expect(inMoodle(w).files.get(file)?.subarray(0, 5).toString()).toBe('%PDF-');
    }
    expect(inMoodle('dana')).toMatchObject({ grade: 96, comments: 'נכתב ביד' });
    expect([...inMoodle('dana').files.keys()].sort()).toEqual(['הערות.pdf', PDF_CS].sort());
    expect(inMoodle('amir').grade).toBe(100);
    expect(inMoodle('uri').files.size).toBe(0);
    expectNoNotification();

    // Moodle now has both: the next preview starts with the groups unselected.
    expect((await cli('--mode', 'pdf')).code).toBe(0);
    expect(group('111111').status).toBe('unchanged');
  });
});

test('the fake records a notification for a save without sendstudentnotifications=0 (the tests above would catch one)', async () => {
  const m = await startFakeMoodle(assignments());
  try {
    const save = async (notify: string[]) => {
      const { cookie, sesskey } = m.session();
      const other = m.state.assignments[0].students.find((s) => s.userid === 17)!;
      const grade = String((other.grade ?? 40) + 1);
      const body = new URLSearchParams([['id', '101'], ['action', 'quickgrade'], ['sesskey', sesskey], ['grademodified_17', String(other.modified)], ['gradeattempt_17', ''], ['quickgrade_17', grade], ...notify.map((v): [string, string] => ['sendstudentnotifications', v])]);
      await fetch(`${m.url}/mod/assign/view.php`, { method: 'POST', body, headers: { cookie } });
    };
    await save([]);
    await save(['0', 'on']);
    await save(['0']);
    expect(m.state.notifications).toEqual([
      { cmid: 101, userid: 17, via: 'quickgrade' },
      { cmid: 101, userid: 17, via: 'quickgrade' },
    ]);
  } finally {
    await m.close();
  }
});
