import { execFile } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import AdmZip from 'adm-zip';
import { expect, test } from '@playwright/test';
import { listFiles } from '../prepare/unpack';
import { findAssignment, parseAssignments } from './fetch';

const CLI = path.join(__dirname, '..', 'fetch.ts');
const CS = 'מדעי המחשב';
const CE = 'הנדסת מחשבים';
const USER = 'tester';
const PASSWORD = '#secret';

interface Row {
  section: string;
  name: string;
  cmid: number;
  submitted: number;
}
interface Download {
  /** 'html': Moodle's page instead of a zip; 'away': a redirect to another site. */
  zip?: Buffer | 'html' | 'away';
  worksheet?: string;
}
interface Request {
  method: string;
  path: string;
  body: string;
}

const zip = (files: Record<string, string>): Buffer => {
  const z = new AdmZip();
  for (const [name, content] of Object.entries(files)) z.addFile(name, Buffer.from(content));
  return z.toBuffer();
};

const HEADER = 'מזהה,"שם מלא",מצב,ציונים,"ציון מירבי","הציון ניתן לשינוי","עדכון אחרון (הגשה)","עדכון אחרון (ציון)","הערות למשוב"';
const worksheet = (...students: [string, string][]) =>
  [HEADER, ...students.map(([id, name]) => `משתתף:${id},"${name}","הוגש למתן ציון",,100.00,כן,"יום שני, 14 דצמבר 2026, 2:10 PM",-,`)].join('\n') + '\n';

/** The row markup of the real /mod/assign/index.php (2026-12-15): the section only on a section's first row. */
const indexRow = (r: Row) => `<tr class="">
<td class="cell c0" style="text-align:right;">${r.section}</td>
<td class="cell c1" style="text-align:right;"><a href="/mod/assign/view.php?id=${r.cmid}">${r.name}</a></td>
<td class="cell c2" style="text-align:center;">יום רביעי, 16 דצמבר 2026, 11:59 PM</td>
<td class="cell c3" style="text-align:left;">${r.submitted}</td>
<td class="cell c4 lastcol" style="text-align:left;"><a href="/mod/assign/view.php?id=${r.cmid}&amp;action=grading">ממתין למתן ציון: ${r.submitted}</a></td>
</tr>`;
const indexPage = (rows: Row[]) =>
  `<table class="generaltable"><thead><tr><th>יחידת־הוראה</th><th>מטלות</th><th>עד לתאריך</th><th>הגשה</th><th>ציונים</th></tr></thead><tbody>${rows.map(indexRow).join('\n')}</tbody></table>`;

/** A Moodle with Ex2 in both courses, as on the real site: "מטלת בית N" in 2577, "מטלה N" in 2561. */
function defaults() {
  const courses: Record<number, Row[]> = {
    2577: [
      { section: 'תרגילי בית', name: 'מטלת בית 1', cmid: 101, submitted: 3 },
      { section: '', name: 'מטלת בית 2', cmid: 102, submitted: 2 },
      { section: '', name: 'מטלת בית 12', cmid: 112, submitted: 0 },
      { section: 'ארכיון', name: 'מטלת בית 2', cmid: 199, submitted: 1 },
    ],
    2561: [
      { section: 'תרגילי בית', name: 'מטלה 1', cmid: 201, submitted: 1 },
      { section: '', name: 'מטלה 2', cmid: 202, submitted: 1 },
    ],
  };
  const downloads: Record<number, Download> = {
    102: {
      zip: zip({
        'דנה כהן_500001_assignsubmission_file/ex2.pdf': 'A1',
        'יוסי לוי_500002_assignsubmission_file/answers.pdf': 'B1',
        'יוסי לוי_500002_assignsubmission_file/sql/q1.sql': 'select 1',
      }),
      worksheet: worksheet(['500001', 'דנה כהן'], ['500002', 'יוסי לוי']),
    },
    202: { zip: zip({ 'רון בר_600001_assignsubmission_file/מטלה 2.pdf': 'C1' }), worksheet: worksheet(['600001', 'רון בר']) },
  };
  return { courses, downloads };
}

/** A fake Moodle: the login form with its token, a new session on login, and every other page behind the login. */
async function fakeMoodle() {
  const state = { ...defaults(), requests: [] as Request[] };
  const sessions = new Map<string, { token: string; in: boolean }>();
  let next = 1;
  const server = http.createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const url = new URL(req.url!, 'http://moodle');
    state.requests.push({ method: req.method!, path: url.pathname + url.search, body: Buffer.concat(chunks).toString() });
    const redirect = (to: string) => res.writeHead(303, { location: to }).end();
    const send = (type: string, data: string | Buffer) => res.writeHead(200, { 'content-type': type }).end(data);
    const startSession = () => {
      const id = `s${next++}`;
      const s = { token: `t${next++}`, in: false };
      sessions.set(id, s);
      res.setHeader('set-cookie', [`MoodleSession=${id}; path=/; HttpOnly`, 'SEVERID=x; path=/']);
      return s;
    };
    let session = sessions.get(/MoodleSession=(\w+)/.exec(req.headers.cookie ?? '')?.[1] ?? '') ?? startSession();

    if (url.pathname === '/login/index.php') {
      if (req.method === 'POST') {
        const form = new URLSearchParams(Buffer.concat(chunks).toString());
        if (form.get('logintoken') !== session.token || form.get('username') !== USER || form.get('password') !== PASSWORD) return redirect('/login/index.php?loginredirect=1');
        session = startSession();
        session.in = true;
        return redirect('/login/index.php?testsession=7');
      }
      if (url.searchParams.has('testsession') && session.in) return redirect('/my/');
      return send('text/html; charset=utf-8', `<form id="login"><input type="hidden" name="logintoken" value="${session.token}"></form>`);
    }
    if (!session.in) return redirect('/login/index.php');
    if (url.pathname === '/my/') return send('text/html', '<h1>Dashboard</h1>');
    if (url.pathname === '/mod/assign/index.php') {
      const rows = state.courses[Number(url.searchParams.get('id'))];
      return rows ? send('text/html; charset=utf-8', indexPage(rows)) : res.writeHead(404).end();
    }
    const download = url.pathname === '/mod/assign/view.php' ? state.downloads[Number(url.searchParams.get('id'))] : undefined;
    if (download && url.searchParams.get('action') === 'downloadall') {
      if (download.zip === 'away') return redirect('http://127.0.0.2:9/elsewhere');
      if (download.zip === 'html' || !download.zip) return send('text/html', '<p>לא הוגש שום דבר עבור מטלה זו.</p>');
      return send('application/x-zip', download.zip);
    }
    if (download && url.searchParams.get('pluginaction') === 'downloadgrades') {
      return download.worksheet ? send('text/csv; charset=UTF-8', `﻿${download.worksheet}`) : send('text/html', '<p>שגיאה</p>');
    }
    res.writeHead(404).end();
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return { state, url, close: () => new Promise<void>((resolve) => server.close(() => resolve())) };
}

type Moodle = Awaited<ReturnType<typeof fakeMoodle>>;

/** Runs `npm run fetch -- ex2` against the fake, in a child process (DATA_ROOT is fixed at import time). */
async function fetchEx2(m: Moodle, tmp: string, password = PASSWORD) {
  m.state.requests.length = 0;
  const env = { ...process.env, GRADER_DATA_ROOT: tmp, GRADER_MOODLE_URL: m.url, MOODLE_USERNAME: USER, MOODLE_PASSWORD: password };
  try {
    const { stdout, stderr } = await promisify(execFile)(process.execPath, ['--import', 'tsx', CLI, 'ex2'], { env, encoding: 'utf8' });
    return { code: 0, stdout, stderr };
  } catch (error) {
    const e = error as { code: number; stdout: string; stderr: string };
    return { code: e.code, stdout: e.stdout, stderr: e.stderr };
  }
}

/** Every file under `dir` with its content. */
const tree = (dir: string): Record<string, string> => Object.fromEntries(listFiles(dir).map((f) => [f, fs.readFileSync(path.join(dir, f), 'utf8')]));

function expectOnlyTheLoginPost(m: Moodle) {
  const posts = m.state.requests.filter((r) => r.method !== 'GET');
  expect(posts.map((p) => p.path)).toEqual(['/login/index.php']);
  expect(new URLSearchParams(posts[0].body).get('logintoken')).toMatch(/^t\d+$/);
}

test.describe('Moodle fetch', () => {
  let m: Moodle;
  let tmp: string;
  const subs = (...p: string[]) => path.join(tmp, 'exercises', 'ex2', 'הגשות', ...p);
  const sheet = (dept: string) => path.join(tmp, 'exercises', 'ex2', 'moodle', `${dept}.csv`);
  const noStaging = () => expect(fs.readdirSync(subs()).filter((n) => n.startsWith('.'))).toEqual([]);

  test.beforeEach(async () => {
    m = await fakeMoodle();
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fetch-'));
  });
  test.afterEach(async () => {
    await m.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  test('a first fetch writes both courses and their worksheets; the login is the only POST', async () => {
    const r = await fetchEx2(m, tmp);
    expect(r.stderr).toBe('');
    expect(r.code).toBe(0);
    expect(tree(subs())).toEqual({
      [`${CS}/דנה כהן_500001_assignsubmission_file/ex2.pdf`]: 'A1',
      [`${CS}/יוסי לוי_500002_assignsubmission_file/answers.pdf`]: 'B1',
      [`${CS}/יוסי לוי_500002_assignsubmission_file/sql/q1.sql`]: 'select 1',
      [`${CE}/רון בר_600001_assignsubmission_file/מטלה 2.pdf`]: 'C1',
    });
    expect(fs.readFileSync(sheet(CS), 'utf8')).toBe(`﻿${worksheet(['500001', 'דנה כהן'], ['500002', 'יוסי לוי'])}`);
    expect(fs.readFileSync(sheet(CE), 'utf8')).toBe(`﻿${worksheet(['600001', 'רון בר'])}`);
    expect(r.stdout).toMatch(/new\s+500001\s+דנה כהן/);
    expect(r.stdout).toMatch(/new\s+600001\s+רון בר/);
    expect(r.stdout).toContain('npm run grade -- ex2');
    expectOnlyTheLoginPost(m);
    noStaging();
  });

  test('a re-fetch replaces the local copies and reports new, changed (annotated) and removed submissions', async () => {
    expect((await fetchEx2(m, tmp)).code).toBe(0);
    m.state.downloads[102].zip = zip({
      'דנה כהן_500001_assignsubmission_file/ex2.pdf': 'A2',
      'מיכל שר_500003_assignsubmission_file/מטלה.pdf': 'D1',
    });
    const annotations = path.join(tmp, 'manual-submissions', 'ex2', 'annotations');
    fs.mkdirSync(annotations, { recursive: true });
    fs.writeFileSync(path.join(annotations, '500001.json'), '{}');

    const r = await fetchEx2(m, tmp);
    expect(r.code).toBe(0);
    expect(tree(subs(CS))).toEqual({
      'דנה כהן_500001_assignsubmission_file/ex2.pdf': 'A2',
      'מיכל שר_500003_assignsubmission_file/מטלה.pdf': 'D1',
    });
    expect(r.stdout).toMatch(/changed\s+500001\s+דנה כהן.*annotations/);
    expect(r.stdout).toMatch(/new\s+500003\s+מיכל שר/);
    expect(r.stdout).toMatch(/removed\s+500002\s+יוסי לוי/);
    expect(r.stdout).toMatch(new RegExp(`${CE}.*no changes`));
    noStaging();
  });

  test('a second fetch with nothing new reports no changes', async () => {
    expect((await fetchEx2(m, tmp)).code).toBe(0);
    const r = await fetchEx2(m, tmp);
    expect(r.code).toBe(0);
    expect(r.stdout).not.toMatch(/\b(new|changed|removed)\s+\d/);
    expect(r.stdout).not.toContain('npm run grade');
  });

  test('a wrong password stops after one attempt and changes nothing', async () => {
    expect((await fetchEx2(m, tmp)).code).toBe(0);
    const before = tree(subs());
    const r = await fetchEx2(m, tmp, 'wrong');
    expect(r.code).toBe(1);
    expect(r.stderr).toContain('login failed');
    expect(r.stderr).toContain('nothing was changed');
    expectOnlyTheLoginPost(m);
    expect(tree(subs())).toEqual(before);
  });

  test('a missing or ambiguous assignment stops the fetch and lists what the course has', async () => {
    expect((await fetchEx2(m, tmp)).code).toBe(0);
    const before = tree(subs());

    m.state.courses[2561][1].name = 'מטלה 12';
    let r = await fetchEx2(m, tmp);
    expect(r.code).toBe(1);
    expect(r.stderr).toContain('no assignment');
    expect(r.stderr).toContain('תרגילי בית / מטלה 12 (id 202)');

    m.state.courses[2561] = defaults().courses[2561];
    // Right after "מטלת בית 2": a row inherits the section of the rows above it.
    m.state.courses[2577].splice(2, 0, { section: '', name: 'מטלת בית 2 – הגשה חוזרת', cmid: 103, submitted: 1 });
    r = await fetchEx2(m, tmp);
    expect(r.code).toBe(1);
    expect(r.stderr).toContain('more than one');
    expect(tree(subs())).toEqual(before);
    noStaging();
  });

  test('an HTML page instead of the zip changes nothing, in either course', async () => {
    expect((await fetchEx2(m, tmp)).code).toBe(0);
    const before = tree(subs());
    m.state.downloads[102].zip = zip({ 'דנה כהן_500001_assignsubmission_file/ex2.pdf': 'A2' });
    m.state.downloads[202].zip = 'html';
    const r = await fetchEx2(m, tmp);
    expect(r.code).toBe(1);
    expect(r.stderr).toContain('not a zip');
    expect(tree(subs())).toEqual(before);
    noStaging();
  });

  test('a redirect to another site is refused', async () => {
    m.state.downloads[102].zip = 'away';
    const r = await fetchEx2(m, tmp);
    expect(r.code).toBe(1);
    expect(r.stderr).toContain('another site');
  });

  test('a zip that is not one folder per submission stops the fetch', async () => {
    m.state.downloads[102].zip = zip({ 'דנה כהן_500001_assignsubmission_file_ex2.pdf': 'A1' });
    const r = await fetchEx2(m, tmp);
    expect(r.code).toBe(1);
    expect(r.stderr).toContain('Download submissions in folders');
    expect(fs.existsSync(subs(CS))).toBe(false);
  });

  test('an assignment with no submissions gives an empty folder, without asking for its zip', async () => {
    m.state.courses[2561][1].submitted = 0;
    m.state.downloads[202].zip = 'html';
    const r = await fetchEx2(m, tmp);
    expect(r.code).toBe(0);
    expect(fs.readdirSync(subs(CE))).toEqual([]);
    expect(m.state.requests.some((q) => q.path === '/mod/assign/view.php?id=202&action=downloadall')).toBe(false);
  });

  test('a worksheet that cannot be downloaded is a warning, and the old one stays', async () => {
    expect((await fetchEx2(m, tmp)).code).toBe(0);
    const old = fs.readFileSync(sheet(CE), 'utf8');
    m.state.downloads[202].worksheet = undefined;
    m.state.downloads[202].zip = zip({ 'רון בר_600001_assignsubmission_file/מטלה 2.pdf': 'C2' });
    const r = await fetchEx2(m, tmp);
    expect(r.code).toBe(0);
    expect(r.stderr).toContain('offline grading worksheet');
    expect(fs.readFileSync(sheet(CE), 'utf8')).toBe(old);
    expect(tree(subs(CE))).toEqual({ 'רון בר_600001_assignsubmission_file/מטלה 2.pdf': 'C2' });
  });
});

test.describe('Moodle assignment list', () => {
  const rows = defaults().courses;

  test('parseAssignments carries a section down to the rows below it and reads the count', () => {
    expect(parseAssignments(indexPage(rows[2577]))).toEqual([
      { section: 'תרגילי בית', name: 'מטלת בית 1', cmid: 101, submitted: 3 },
      { section: 'תרגילי בית', name: 'מטלת בית 2', cmid: 102, submitted: 2 },
      { section: 'תרגילי בית', name: 'מטלת בית 12', cmid: 112, submitted: 0 },
      { section: 'ארכיון', name: 'מטלת בית 2', cmid: 199, submitted: 1 },
    ]);
    expect(parseAssignments(indexPage([{ section: 'תרגילי בית', name: 'מטלה 1 &amp; 2', cmid: 5, submitted: 0 }]))[0].name).toBe('מטלה 1 & 2');
  });

  test('findAssignment takes either course naming, in the exercises section only', () => {
    expect(findAssignment(parseAssignments(indexPage(rows[2577])), 2).cmid).toBe(102);
    expect(findAssignment(parseAssignments(indexPage(rows[2577])), 12).cmid).toBe(112);
    expect(findAssignment(parseAssignments(indexPage(rows[2561])), 2).cmid).toBe(202);
    expect(() => findAssignment(parseAssignments(indexPage(rows[2561])), 3)).toThrow(/no assignment/);
  });
});
