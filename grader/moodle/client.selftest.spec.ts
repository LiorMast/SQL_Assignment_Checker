import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { expect, test } from '@playwright/test';
import { checkWrite, MoodleClient } from './client';

type Fields = [string, string][];

/** The quick-grading form as the live grading page has it (2026-12-15), for one student. */
const QUICK: Fields = [
  ['id', '192124'],
  ['action', 'quickgrade'],
  ['lastpage', ''],
  ['sesskey', 'abc123'],
  ['_qf__mod_assign_quick_grading_form', '1'],
  ['grademodified_214', '1797349387'],
  ['gradeattempt_214', '0'],
  ['quickgrade_214', '85'],
  ['quickgrade_comments_214', 'חסר מפתח ראשי<br>ציון: 85'],
  ['sendstudentnotifications', '0'],
];

/** The single-student grade form as Moodle 4.5.16 renders it (the mirror), saved with "save changes". */
const GRADE: Fields = [
  ['editpdf_source_userid', '214'],
  ['id', '192124'],
  ['rownum', '0'],
  ['useridlistid', ''],
  ['attemptnumber', '-1'],
  ['ajax', '0'],
  ['userid', '214'],
  ['action', 'submitgrade'],
  ['sesskey', 'abc123'],
  ['_qf__mod_assign_grade_form_214', '1'],
  ['grade', '85'],
  ['assignfeedbackcomments_editor[text]', ''],
  ['assignfeedbackcomments_editor[format]', '1'],
  ['assignfeedbackcomments_editor[itemid]', '890373153'],
  ['assignfeedback_editpdf_haschanges', 'false'],
  ['files_214_filemanager', '812308521'],
  ['addattempt', '0'],
  ['sendstudentnotifications', '0'],
  ['savegrade', 'שמירת שינויים'],
];

/** The file picker's upload into a draft area. */
const UPLOAD: Fields = [
  ['sesskey', 'abc123'],
  ['repo_id', '5'],
  ['itemid', '812308521'],
  ['author', 'מורה'],
  ['savepath', '/'],
  ['title', 'מטלת בית 2 - בדיקה.pdf'],
  ['overwrite', '1'],
  ['ctx_id', '74'],
  ['client_id', '6b218d173ec01'],
  ['env', 'filemanager'],
];
const PDF = { name: 'מטלת בית 2 - בדיקה.pdf', data: Buffer.from('%PDF-1.4 test') };

const set = (fields: Fields, name: string, value: string): Fields => fields.map(([n, v]) => [n, n === name ? value : v]);
const drop = (fields: Fields, name: string): Fields => fields.filter(([n]) => n !== name);

test('a quick-grading save, the grade form and a draft upload are allowed as the pages send them', () => {
  expect(() => checkWrite('/mod/assign/view.php', QUICK)).not.toThrow();
  expect(() => checkWrite('/mod/assign/view.php', GRADE)).not.toThrow();
  expect(() => checkWrite('/repository/repository_ajax.php?action=upload', UPLOAD, PDF)).not.toThrow();
});

test('a grading save without sendstudentnotifications is refused: Moodle reads a missing field as "notify"', () => {
  expect(() => checkWrite('/mod/assign/view.php', drop(QUICK, 'sendstudentnotifications'))).toThrow(/sendstudentnotifications/);
  expect(() => checkWrite('/mod/assign/view.php', drop(GRADE, 'sendstudentnotifications'))).toThrow(/sendstudentnotifications/);
});

test('a second sendstudentnotifications is refused, even a 0: PHP keeps the last one', () => {
  expect(() => checkWrite('/mod/assign/view.php', [...QUICK, ['sendstudentnotifications', '1']])).toThrow(/sendstudentnotifications/);
  expect(() => checkWrite('/mod/assign/view.php', [...QUICK, ['sendstudentnotifications', '0']])).toThrow(/sendstudentnotifications/);
});

test('sendstudentnotifications other than 0 is refused', () => {
  for (const value of ['1', 'on', '', 'false', ' 0']) {
    expect(() => checkWrite('/mod/assign/view.php', set(QUICK, 'sendstudentnotifications', value))).toThrow(/sendstudentnotifications/);
    expect(() => checkWrite('/mod/assign/view.php', set(GRADE, 'sendstudentnotifications', value))).toThrow(/sendstudentnotifications/);
  }
});

test('a field the form does not have is refused: no preference or batch operation rides along', () => {
  for (const extra of [['perpage', '100'], ['quickgrading', '0'], ['filter', ''], ['selectedusers', '214'], ['operation', 'lock'], ['downloadasfolders', '0']] as [string, string][]) {
    expect(() => checkWrite('/mod/assign/view.php', [...QUICK, extra])).toThrow(new RegExp(extra[0]));
    expect(() => checkWrite('/mod/assign/view.php', [...GRADE, extra])).toThrow(new RegExp(extra[0]));
  }
  expect(() => checkWrite('/repository/repository_ajax.php?action=upload', [...UPLOAD, ['sendstudentnotifications', '1']], PDF)).toThrow(/sendstudentnotifications/);
});

test('a repeated field is refused: Moodle would read only one of them', () => {
  expect(() => checkWrite('/mod/assign/view.php', [...QUICK, ['grademodified_214', '1797349387']])).toThrow(/grademodified_214/);
  expect(() => checkWrite('/mod/assign/view.php', [...GRADE, ['grade', '90']])).toThrow(/grade/);
});

test('any other page, action or query is refused', () => {
  for (const action of ['gradingbatchoperation', 'viewpluginpage', 'savesubmission', 'saveoptions', 'grading', '']) {
    expect(() => checkWrite('/mod/assign/view.php', set(QUICK, 'action', action))).toThrow(/action/);
  }
  expect(() => checkWrite('/mod/assign/view.php', drop(QUICK, 'action'))).toThrow(/action/);
  expect(() => checkWrite('/mod/assign/view.php?action=quickgrade', QUICK)).toThrow();
  for (const page of ['/mod/assign/index.php', '/user/preferences.php', '/course/modedit.php', '/grade/report/grader/index.php']) {
    expect(() => checkWrite(page, QUICK)).toThrow();
  }
  for (const query of ['action=delete', 'action=overwrite', 'action=upload&action=delete', '']) {
    expect(() => checkWrite(`/repository/repository_ajax.php?${query}`, UPLOAD, PDF)).toThrow();
  }
});

test('the grade form is refused when it would reopen the attempt or move to another student', () => {
  expect(() => checkWrite('/mod/assign/view.php', set(GRADE, 'addattempt', '1'))).toThrow(/addattempt/);
  expect(() => checkWrite('/mod/assign/view.php', drop(GRADE, 'addattempt'))).toThrow(/addattempt/);
  expect(() => checkWrite('/mod/assign/view.php', drop(GRADE, 'savegrade'))).toThrow(/savegrade/);
  expect(() => checkWrite('/mod/assign/view.php', [...drop(GRADE, 'savegrade'), ['saveandshownext', 'x']])).toThrow(/saveandshownext/);
});

test('a file goes only with the draft upload, and the upload needs one', () => {
  expect(() => checkWrite('/mod/assign/view.php', QUICK, PDF)).toThrow(/file/);
  expect(() => checkWrite('/repository/repository_ajax.php?action=upload', UPLOAD)).toThrow(/file/);
});

test('under GRADER_DATA_ROOT (a test or a check) the client refuses the live Moodle', () => {
  const before = process.env.GRADER_DATA_ROOT;
  process.env.GRADER_DATA_ROOT = '/tmp/some-test-root';
  try {
    expect(() => new MoodleClient('https://moodle.ruppin.ac.il')).toThrow(/live Moodle/);
    expect(() => new MoodleClient('http://127.0.0.1:8085')).not.toThrow();
  } finally {
    if (before === undefined) delete process.env.GRADER_DATA_ROOT;
    else process.env.GRADER_DATA_ROOT = before;
  }
});

test('write() sends nothing checkWrite refuses, and posts exactly what it allows', async () => {
  const received: { method: string; url: string; type: string; body: Buffer }[] = [];
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      received.push({ method: req.method ?? '', url: req.url ?? '', type: req.headers['content-type'] ?? '', body: Buffer.concat(chunks) });
      res.end('ok');
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const client = new MoodleClient(`http://127.0.0.1:${(server.address() as AddressInfo).port}`);
    await expect(client.write('/mod/assign/view.php', drop(QUICK, 'sendstudentnotifications'))).rejects.toThrow(/sendstudentnotifications/);
    await expect(client.write('/mod/assign/view.php', [...QUICK, ['perpage', '100']])).rejects.toThrow(/perpage/);
    expect(received).toHaveLength(0);

    await client.write('/mod/assign/view.php', QUICK);
    expect(received).toHaveLength(1);
    expect(received[0].method).toBe('POST');
    expect(received[0].url).toBe('/mod/assign/view.php');
    expect([...new URLSearchParams(received[0].body.toString('utf8'))]).toEqual(QUICK);

    await client.write('/repository/repository_ajax.php?action=upload', UPLOAD, PDF);
    const upload = received[1];
    expect(upload.url).toBe('/repository/repository_ajax.php?action=upload');
    expect(upload.type).toMatch(/^multipart\/form-data; boundary=/);
    const body = upload.body.toString('utf8');
    for (const [name, value] of UPLOAD) expect(body).toContain(`name="${name}"\r\n\r\n${value}\r\n`);
    expect(body).toContain('name="repo_upload_file"; filename=');
    expect(body).toContain('%PDF-1.4 test');
  } finally {
    server.close();
  }
});
