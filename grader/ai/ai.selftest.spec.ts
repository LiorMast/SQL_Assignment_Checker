import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { expect, test } from '@playwright/test';
import { splitStatements } from '../sql/split';
import { israeliIdValid } from '../text';
import type { Submission } from '../types';
import type { FakeResponse } from './fake-claude';

const EXTRACT = path.join(__dirname, 'extract.ts');
const MEMBERS = path.join(__dirname, '../moodle/members.ts');
const MANIFEST = path.join(__dirname, '../manifest.ts');
const FAKE = path.join(__dirname, 'fake-claude.ts');

/** A synthetic valid ID number: the 8 given digits plus the computed check digit. */
const validId = (eight: string) => eight + [...'0123456789'].find((d) => israeliIdValid(eight + d));
const ID_A = validId('10000001');
const ID_B = validId('20000002');
const ID_C = validId('30000003');
/** Same digits as a valid ID with the check digit off by one. */
const BAD_ID = ID_C.slice(0, 8) + ((Number(ID_C[8]) + 1) % 10);

const DDL_TEXT = 'CREATE TABLE tblWidget (\n    widgetId INT PRIMARY KEY,\n    widgetName NVARCHAR(50) NOT NULL\n);\n\nCREATE TABLE tblPart (\n    partId INT PRIMARY KEY,\n    widgetId INT REFERENCES tblWidget(widgetId)\n);';
/** The same DDL as the AI copies it: only whitespace differs. */
const DDL_AI = 'CREATE TABLE tblWidget ( widgetId INT PRIMARY KEY, widgetName NVARCHAR(50) NOT NULL );\nCREATE TABLE tblPart ( partId INT PRIMARY KEY, widgetId INT REFERENCES tblWidget(widgetId) );';

interface Page {
  page: number;
  text: string;
  source: 'text' | 'ocr';
}
const pagesWith = (cover: string, ddl = DDL_TEXT, ddlSource: Page['source'] = 'text'): Page[] => [
  { page: 1, text: cover, source: 'text' },
  { page: 2, text: 'אילוצים\n1. אילוץ ראשון\n2. אילוץ שני', source: 'text' },
  { page: 3, text: ddl, source: ddlSource },
];

type Submitter = { name: string; id?: string };
/** What the AI returns for a submission. */
const answer = (submitters: Submitter[], o: { approval?: boolean; sql?: string } = {}) => ({
  output: {
    submitters,
    approval: o.approval ? { found: true, page: 1, quote: 'מאושר להגיש לבד' } : { found: false },
    sections: [
      { kind: 'other', pages: [1] },
      { kind: 'constraints', pages: [2] },
      { kind: 'ddl', pages: [3] },
    ],
    constraintsListed: 2,
    answers: [{ key: 'ddl', sql: o.sql ?? DDL_AI, page: 3 }],
  },
});

const DANA = 'דנה לדוגמה';
const YOAV = 'יואב בדיקה';
const NOA = 'נועה ניסיון';

/** A temp data root with a fake claude; DATA_ROOT is fixed at import time, so the code under test runs in a child process. */
function scenario() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-'));
  const bin = path.join(tmp, 'claude');
  fs.writeFileSync(bin, `#!/bin/sh\nexec "${process.execPath}" --import "${pathToFileURL(require.resolve('tsx')).href}" "${FAKE}" "$@"\n`, { mode: 0o755 });
  const log = path.join(tmp, 'calls.jsonl');
  const responses: Record<string, FakeResponse> = {};
  const subs: Submission[] = [];
  const work = (...p: string[]) => path.join(tmp, '.work', 'ex1', ...p);

  const submission = (id: string, o: { pages?: Page[]; uploaders?: string[]; uploaderNames?: Record<string, string>; files?: Record<string, string> } = {}) => {
    const dir = work(id);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'main.pdf'), `%PDF-1.4 synthetic ${id}`);
    fs.writeFileSync(path.join(dir, 'pages.json'), JSON.stringify(o.pages ?? pagesWith('עמוד שער')));
    for (const [f, content] of Object.entries(o.files ?? {})) {
      fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true });
      fs.writeFileSync(path.join(dir, f), content);
    }
    subs.push({ id, source: 'moodle', dept: 'מחלקה', rootDir: dir, mainPdf: 'main.pdf', files: Object.keys(o.files ?? {}), uploaders: o.uploaders ?? [id], ...(o.uploaderNames && { uploaderNames: o.uploaderNames }) });
  };
  const roster = (rows: [string, string][]) => {
    const dir = path.join(tmp, 'exercises', 'ex1', 'moodle');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'מחלקה.csv'), ['Identifier,Full name,Status', ...rows.map(([id, name]) => `Participant ${id},${name},Submitted for grading`)].join('\n') + '\n');
  };
  const pairs = (p: Record<string, string[]>) => {
    const dir = path.join(tmp, 'manual-submissions', 'ex1');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'pairs.json'), JSON.stringify(p));
  };
  const node = (code: string, env: Record<string, string>): Submission[] => {
    fs.writeFileSync(path.join(tmp, 'responses.json'), JSON.stringify(responses));
    const out = execFileSync(process.execPath, ['--import', 'tsx', '-e', code], {
      env: { ...process.env, GRADER_DATA_ROOT: tmp, GRADER_CLAUDE_BIN: bin, FAKE_CLAUDE_RESPONSES: path.join(tmp, 'responses.json'), FAKE_CLAUDE_LOG: log, ...env },
      encoding: 'utf8',
    });
    return JSON.parse(out.slice(out.lastIndexOf('@@') + 2));
  };
  const req = (f: string) => `require(${JSON.stringify(f)})`;
  /** Like the CLI: the manifest as prepare wrote it, then extractAll and resolveMembers. */
  const run = (opts: { refresh?: boolean; skipAi?: boolean } = {}, env: Record<string, string> = {}) => {
    fs.writeFileSync(work('manifest.json'), JSON.stringify(subs));
    return node(
      `const m=${req(MANIFEST)};(async()=>{await ${req(EXTRACT)}.extractAll('ex1',m.loadManifest('ex1'),${JSON.stringify(opts)});` +
        `console.log('@@'+JSON.stringify(${req(MEMBERS)}.resolveMembers('ex1',m.loadManifest('ex1'))))})().catch(e=>{console.error(e);process.exit(1)})`,
      env,
    );
  };
  /** Like the GUI after a members edit: resolveMembers again on the manifest it wrote. */
  const resolveAgain = () => node(`const m=${req(MANIFEST)};console.log('@@'+JSON.stringify(${req(MEMBERS)}.resolveMembers('ex1',m.loadManifest('ex1'))))`, {});
  const extract = (id: string) => JSON.parse(fs.readFileSync(work(id, 'extract.json'), 'utf8'));
  const calls = (): { event: string; sub: string; t: number; env: string[]; args: string[] }[] =>
    fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : [];
  const starts = () => calls().filter((c) => c.event === 'start');
  const cacheDir = (id: string) => path.join(tmp, '.cache', 'ai', 'ex1', id);
  const cleanup = () => fs.rmSync(tmp, { recursive: true, force: true });
  return { tmp, responses, submission, roster, pairs, run, resolveAgain, extract, calls, starts, work, cacheDir, cleanup };
}

const byId = (subs: Submission[], id: string) => subs.find((s) => s.id === id)!;

test('extract is cached: second run does not call the binary', () => {
  const s = scenario();
  try {
    s.roster([['900001', DANA]]);
    s.submission('900001');
    s.responses.extract = answer([{ name: DANA, id: ID_A }], { approval: true });
    s.run();
    expect(s.starts()).toHaveLength(1);
    const e = s.extract('900001');
    expect(e.answers).toEqual([{ key: 'ddl', sql: DDL_AI, page: 3 }]);
    expect(e.verified).toEqual({ ddl: true });
    expect(e.sqlSource).toEqual({ ddl: 'ai' });
    expect(e.constraintsListed).toBe(2);
    expect(fs.readdirSync(s.cacheDir('900001'))).toEqual([expect.stringMatching(/^extract-[0-9a-f]{64}\.json$/)]);
    s.run();
    expect(s.starts()).toHaveLength(1);
    expect(s.extract('900001').answers).toEqual(e.answers);
    s.run({ refresh: true });
    expect(s.starts()).toHaveLength(2);
  } finally {
    s.cleanup();
  }
});

test('invalid JSON retried once then ok:false → review reason "בדיקת AI לא זמינה"', () => {
  const s = scenario();
  try {
    s.roster([['900001', DANA], ['900002', YOAV]]);
    s.submission('900001');
    s.submission('900002');
    s.responses['extract:900001'] = { stdout: 'this is not JSON' };
    s.responses['extract:900002'] = { output: { submitters: 'not a list' } };
    const subs = s.run();
    expect(s.starts().filter((c) => c.sub === '900001')).toHaveLength(2);
    expect(s.starts().filter((c) => c.sub === '900002')).toHaveLength(2);
    for (const id of ['900001', '900002']) {
      const e = s.extract(id);
      expect(e.reviews.join('\n')).toContain('בדיקת AI לא זמינה');
      expect(e.ai).toBe(false);
      // The DDL still comes from the pages, so the SQL can run.
      expect(e.answers).toEqual([{ key: 'ddl', sql: DDL_TEXT, page: 3 }]);
      expect(e.sqlSource).toEqual({ ddl: 'pages' });
      expect(fs.existsSync(s.cacheDir(id))).toBe(false);
      // No AI → no group-size note; members are the uploader.
      expect(byId(subs, id).notes ?? []).toEqual([]);
      expect(byId(subs, id).members?.map((m) => m.participantId)).toEqual([id]);
    }
  } finally {
    s.cleanup();
  }
});

test('usage limit is not retried', () => {
  const s = scenario();
  try {
    s.submission('900001');
    s.responses.extract = { error: 'Claude AI usage limit reached|1765000000', exit: 1 };
    s.run();
    expect(s.starts()).toHaveLength(1);
    expect(s.extract('900001').reviews.join('\n')).toContain('בדיקת AI לא זמינה');
  } finally {
    s.cleanup();
  }
});

test('a statement not found verbatim still runs as the AI copied it: unverified + a review naming it; not when a file runs', () => {
  const s = scenario();
  try {
    s.roster([['900001', DANA], ['900002', YOAV]]);
    const broken = DDL_TEXT.replace('widgetId INT PRIMARY KEY,', 'widgetId INT PRIMARY KEY');
    s.submission('900001', { pages: pagesWith('עמוד שער', broken) });
    s.submission('900002', { pages: pagesWith('עמוד שער', broken), files: { 'files/script.sql': DDL_TEXT } });
    // The AI "fixed" the missing comma in the first statement.
    s.responses['extract:900001'] = answer([{ name: DANA }], { approval: true });
    s.responses['extract:900002'] = answer([{ name: YOAV }], { approval: true });
    s.run();
    const e = s.extract('900001');
    expect(e.answers).toEqual([{ key: 'ddl', sql: DDL_AI, page: 3 }]);
    expect(e.sqlSource).toEqual({ ddl: 'ai' });
    expect(e.verified).toEqual({ ddl: false });
    expect(e.unverified).toEqual({ ddl: [0] });
    expect(e.reviews).toEqual([expect.stringContaining('לא נמצאו מילה במילה')]);
    expect(e.reviews[0]).toContain('פקודה 1 (tblWidget)');
    expect(e.reviews[0]).not.toContain('tblPart');
    // The attached file runs instead of the AI's copy: nothing to mark.
    const file = s.extract('900002');
    expect(file.sqlSource).toEqual({ ddl: 'file' });
    expect(file.unverified).toBeUndefined();
    expect(file.reviews).toBeUndefined();
  } finally {
    s.cleanup();
  }
});

test('headings between the statements: the AI is told to copy SQL only, and a copy without them runs verified', () => {
  const s = scenario();
  try {
    s.roster([['900001', DANA], ['900002', YOAV]]);
    // A DDL page as pdftotext gives it: a numbered table heading (Hebrew reversed) above each statement.
    const [first, second] = DDL_TEXT.split('\n\n');
    const page = `תורדגה\n\nםיטנמלא תלבט .1\n${first}\n\nםיקלח תלבט .2\n${second}`;
    s.submission('900001', { pages: pagesWith('עמוד שער', page) });
    s.submission('900002', { pages: pagesWith('עמוד שער', page) });
    s.responses['extract:900001'] = answer([{ name: DANA }], { approval: true });
    // The AI kept a heading anyway: it becomes a statement of its own, which is not found verbatim (pdftotext reversed it).
    s.responses['extract:900002'] = answer([{ name: YOAV }], { approval: true, sql: DDL_AI.replace('\n', '\n2. טבלת חלקים\n') });
    s.run();

    // What the AI is asked: SQL only, the headings and other prose between statements left out.
    const prompts = s.starts().map((c) => fs.readFileSync(c.args[c.args.indexOf('--system-prompt-file') + 1], 'utf8'));
    expect(prompts).toHaveLength(2);
    for (const prompt of prompts) {
      expect(prompt).toContain('**SQL only**');
      expect(prompt).toMatch(/Leave out the document's own text between and around the statements\*\*: headings/);
    }

    const e = s.extract('900001');
    expect(e.verified).toEqual({ ddl: true });
    expect(e.sqlSource).toEqual({ ddl: 'ai' });
    expect(e.reviews).toBeUndefined();
    const { statements } = splitStatements(e.answers[0].sql);
    expect(statements).toHaveLength(2);
    for (const statement of statements) expect(statement).toMatch(/^CREATE TABLE [^א-ת]*$/);

    const kept = s.extract('900002');
    expect(splitStatements(kept.answers[0].sql).statements[1]).toBe('2. טבלת חלקים');
    expect(kept.verified).toEqual({ ddl: false });
    expect(kept.unverified).toEqual({ ddl: [1] });
    expect(kept.reviews).toEqual([expect.stringMatching(/: פקודה 2$/)]);
  } finally {
    s.cleanup();
  }
});

test('an AI copy that dropped a statement is not used → fallback to ddl pages + review', () => {
  const s = scenario();
  try {
    s.roster([['900001', DANA], ['900002', YOAV]]);
    s.submission('900001');
    s.submission('900002');
    // Verbatim, but the AI stopped after the first statement, or skipped it: a table would silently go missing.
    const [first, second] = DDL_AI.split('\n');
    s.responses['extract:900001'] = answer([{ name: DANA }], { approval: true, sql: first });
    s.responses['extract:900002'] = answer([{ name: YOAV }], { approval: true, sql: second });
    s.run();
    for (const id of ['900001', '900002']) {
      const e = s.extract(id);
      expect(e.verified).toEqual({ ddl: false });
      expect(e.answers).toEqual([{ key: 'ddl', sql: DDL_TEXT, page: 3 }]);
      expect(e.sqlSource).toEqual({ ddl: 'pages' });
      expect(e.unverified).toBeUndefined();
      expect(e.reviews).toHaveLength(1);
      expect(e.reviews[0]).toContain('1 מתוך 2');
    }
  } finally {
    s.cleanup();
  }
});

test('page numbers between and inside DDL pages do not break verification and stay out of the fallback', () => {
  const s = scenario();
  try {
    s.roster([['900001', DANA], ['900002', YOAV]]);
    // pdftotext puts each page's footer number between the statements, and sometimes inside the page's text.
    const [first, second] = DDL_TEXT.split('\n\n');
    const twoPages = (one: string, two: string): Page[] => [
      { page: 1, text: 'עמוד שער\n\n1', source: 'text' },
      { page: 2, text: `${one}\n\n                2\n`, source: 'text' },
      { page: 3, text: `- 3 -\n${two}\n\n                3`, source: 'text' },
    ];
    s.submission('900001', { pages: twoPages(first.replace('\n', '\nעמוד 2 מתוך 3\n'), second) });
    s.submission('900002', { pages: twoPages(first, second) });
    const sections = (o: { output: object }) => ({ output: { ...o.output, sections: [{ kind: 'ddl', pages: [2, 3] }] } });
    s.responses['extract:900001'] = sections(answer([{ name: DANA }], { approval: true }));
    // The AI stopped after the first statement: the fallback is the page text, without the page numbers.
    s.responses['extract:900002'] = sections(answer([{ name: YOAV }], { approval: true, sql: DDL_AI.split('\n')[0] }));
    s.run();
    const ok = s.extract('900001');
    expect(ok.verified).toEqual({ ddl: true });
    expect(ok.sqlSource).toEqual({ ddl: 'ai' });
    expect(ok.reviews).toBeUndefined();
    const cut = s.extract('900002');
    expect(cut.sqlSource).toEqual({ ddl: 'pages' });
    expect(cut.answers[0].sql).not.toMatch(/^\s*-?\s*\d+\s*-?\s*$/m);
    expect(cut.answers[0].sql).toContain('partId INT PRIMARY KEY,');
  } finally {
    s.cleanup();
  }
});

test('sql source: matching .sql file → file, OCR ddl page → ocr', () => {
  const s = scenario();
  try {
    s.roster([['900001', DANA], ['900002', YOAV]]);
    s.submission('900001', { files: { 'files/script.sql': `\uFEFFUSE fleet;\n${DDL_TEXT}\n` } });
    s.submission('900002', { pages: pagesWith('עמוד שער', 'CREATE TABLE tblWidget (\n widgetld INT PRIMARY KEY,', 'ocr') });
    s.responses['extract:900001'] = answer([{ name: DANA }], { approval: true });
    s.responses['extract:900002'] = answer([{ name: YOAV }], { approval: true });
    s.run();
    const file = s.extract('900001');
    expect(file.sqlSource).toEqual({ ddl: 'file' });
    expect(file.sqlFile).toBe('files/script.sql');
    expect(file.verified).toEqual({ ddl: true });
    const ocr = s.extract('900002');
    expect(ocr.sqlSource).toEqual({ ddl: 'ocr' });
    // The OCR misread a letter and lost the rest: the AI's copy runs, its statements marked as not found verbatim.
    expect(ocr.answers[0].sql).toBe(DDL_AI);
    expect(ocr.unverified).toEqual({ ddl: [0, 1] });
  } finally {
    s.cleanup();
  }
});

test('document without DDL: the attached .sql with the most CREATE TABLE is used, with a review naming it', () => {
  const s = scenario();
  try {
    s.roster([['900001', DANA]]);
    const files = { 'files/notes.sql': '-- nothing here\n', 'files/one.sql': DDL_TEXT.split('\n\n')[0], 'files/all.sql': DDL_TEXT };
    s.submission('900001', { pages: pagesWith('עמוד שער', 'נספח: הקוד מצורף בקובץ נפרד'), files });
    const reply = answer([{ name: DANA }], { approval: true });
    reply.output.answers = [];
    s.responses.extract = reply;
    s.run();
    const e = s.extract('900001');
    expect(e.answers).toEqual([]);
    expect(e.sqlSource).toEqual({ ddl: 'file' });
    expect(e.sqlFile).toBe('files/all.sql');
    expect(e.reviews.join('\n')).toContain('files/all.sql');
  } finally {
    s.cleanup();
  }
});

test('members use AI names even when page text is garbled', () => {
  const s = scenario();
  try {
    s.roster([['900001', DANA], ['900002', YOAV]]);
    // pdftotext output with the Hebrew reversed and split, as it often is.
    s.submission('900001', { pages: pagesWith(`המגוד ל הנד ${ID_A}\nהקידב באוי ${ID_B}`) });
    s.responses.extract = answer([{ name: DANA, id: ID_A }, { name: YOAV, id: ID_B }]);
    const sub = byId(s.run(), '900001');
    expect(sub.members).toEqual([
      { participantId: '900001', name: DANA, idNumber: ID_A, dept: 'מחלקה', matched: true },
      { participantId: '900002', name: YOAV, idNumber: ID_B, dept: 'מחלקה', matched: true },
    ]);
    expect(sub.notes ?? []).toEqual([]);
    expect(sub.reviews ?? []).toEqual([]);
  } finally {
    s.cleanup();
  }
});

test('unmatched partner is a review reason, not a deduction', () => {
  const s = scenario();
  try {
    s.roster([['900001', DANA], ['900002', YOAV]]);
    s.submission('900001');
    s.submission('900002');
    s.responses['extract:900001'] = answer([{ name: DANA, id: ID_A }, { name: NOA, id: ID_C }]);
    s.responses['extract:900002'] = answer([{ name: YOAV }, { name: NOA, id: BAD_ID }]);
    const subs = s.run();
    const a = byId(subs, '900001');
    expect(a.members?.[1]).toEqual({ name: NOA, idNumber: ID_C, matched: false });
    expect(a.reviews).toEqual([`שותף/ה לא זוהה/תה ברשימת המודל: ${NOA} ${ID_C}`]);
    expect(a.notes ?? []).toEqual([]);
    // An ID that fails the check digit is dropped.
    const b = byId(subs, '900002');
    expect(b.members?.[1]).toEqual({ name: NOA, matched: false });
    expect(b.reviews).toEqual([`שותף/ה לא זוהה/תה ברשימת המודל: ${NOA}`]);
    expect(b.notes ?? []).toEqual([]);
  } finally {
    s.cleanup();
  }
});

test('an uploader the worksheets lack is named by their folder, and their name in the PDF is the same member', () => {
  const s = scenario();
  try {
    // No worksheets yet: nobody is in the roster.
    s.submission('900001', { uploaderNames: { '900001': DANA } });
    s.submission('900002');
    s.responses['extract:900001'] = answer([{ name: DANA, id: ID_A }]);
    s.responses['extract:900002'] = answer([{ name: YOAV }]);
    const subs = s.run();
    expect(byId(subs, '900001').members).toEqual([{ participantId: '900001', name: DANA, idNumber: ID_A, matched: false }]);
    expect(byId(subs, '900001').notes).toEqual(['GROUP_SIZE']);
    // No folder name (an older manifest): the participant ID stands for the uploader, as before.
    expect(byId(subs, '900002').members?.map((m) => m.name)).toEqual(['900002', YOAV]);
  } finally {
    s.cleanup();
  }
});

test('fuzzy partner name: a single candidate is matched, with a review naming both spellings', () => {
  const s = scenario();
  try {
    s.roster([['900001', DANA], ['900002', YOAV]]);
    s.submission('900001');
    s.responses.extract = answer([{ name: DANA }, { name: 'יואב בדיקא' }]);
    const sub = byId(s.run(), '900001');
    expect(sub.members?.map((m) => [m.participantId, m.name, m.matched])).toEqual([
      ['900001', DANA, true],
      ['900002', YOAV, true],
    ]);
    expect(sub.reviews).toHaveLength(1);
    expect(sub.reviews![0]).toContain('יואב בדיקא');
    expect(sub.reviews![0]).toContain(YOAV);
  } finally {
    s.cleanup();
  }
});

test('fuzzy partner name: several candidates → unmatched + review', () => {
  const s = scenario();
  try {
    s.roster([['900001', DANA], ['900002', 'רון ניסוי'], ['900003', 'רוני ניסוא']]);
    s.submission('900001');
    s.responses.extract = answer([{ name: DANA }, { name: 'רוני ניסוי' }]);
    const sub = byId(s.run(), '900001');
    expect(sub.members?.[1]).toEqual({ name: 'רוני ניסוי', matched: false });
    expect(sub.reviews).toHaveLength(1);
    expect(sub.reviews![0]).toContain('רוני ניסוי');
    expect(sub.reviews![0]).toContain('900002');
    expect(sub.reviews![0]).toContain('900003');
  } finally {
    s.cleanup();
  }
});

test('solo without approval gets GROUP_SIZE; with approval none', () => {
  const s = scenario();
  try {
    s.roster([['900001', DANA], ['900002', YOAV]]);
    s.submission('900001');
    s.submission('900002');
    s.responses['extract:900001'] = answer([{ name: DANA }]);
    s.responses['extract:900002'] = answer([{ name: YOAV }], { approval: true });
    const subs = s.run();
    expect(byId(subs, '900001').notes).toEqual(['GROUP_SIZE']);
    expect(byId(subs, '900002').notes ?? []).toEqual([]);
  } finally {
    s.cleanup();
  }
});

test('student in two submissions is flagged on both', () => {
  const s = scenario();
  try {
    s.roster([['900001', DANA], ['900002', YOAV]]);
    s.submission('900001');
    s.submission('900002');
    // Dana names Yoav as her partner; Yoav also uploaded his own work.
    s.responses['extract:900001'] = answer([{ name: DANA }, { name: YOAV }]);
    s.responses['extract:900002'] = answer([{ name: YOAV }], { approval: true });
    const flag = `הסטודנט/ית מופיע/ה בשתי הגשות: ${YOAV}`;
    const subs = s.run();
    expect(subs.map((x) => x.id)).toEqual(['900001', '900002']);
    expect(byId(subs, '900001').reviews).toEqual([flag]);
    expect(byId(subs, '900002').reviews).toEqual([flag]);
    // Resolving again (a members edit in the GUI) does not repeat the reasons.
    const again = s.resolveAgain();
    expect(byId(again, '900001').reviews).toEqual([flag]);
    expect(byId(again, '900002').reviews).toEqual([flag]);
  } finally {
    s.cleanup();
  }
});

test('pairs.json overrides members, keeping the ID numbers the PDF gives', () => {
  const s = scenario();
  try {
    s.roster([['900001', DANA], ['900002', YOAV], ['900003', NOA]]);
    s.submission('900001');
    s.responses.extract = answer([{ name: DANA, id: ID_A }, { name: YOAV, id: ID_B }]);
    s.pairs({ '900001': ['900001', '900003'] });
    const sub = byId(s.run(), '900001');
    expect(sub.members).toEqual([
      { participantId: '900001', name: DANA, dept: 'מחלקה', matched: true, idNumber: ID_A },
      { participantId: '900003', name: NOA, dept: 'מחלקה', matched: true },
    ]);
    expect(sub.reviews ?? []).toEqual([]);
    expect(sub.notes ?? []).toEqual([]);
  } finally {
    s.cleanup();
  }
});

test('skipAi: no call, the DDL comes from the pages, no GROUP_SIZE', () => {
  const s = scenario();
  try {
    s.roster([['900001', DANA]]);
    s.submission('900001');
    const sub = byId(s.run({ skipAi: true }), '900001');
    expect(s.starts()).toHaveLength(0);
    const e = s.extract('900001');
    expect(e.ai).toBe(false);
    expect(e.answers).toEqual([{ key: 'ddl', sql: DDL_TEXT, page: 3 }]);
    expect(e.reviews.join('\n')).toContain('בדיקת AI לא זמינה');
    expect(sub.notes ?? []).toEqual([]);
    expect(sub.members).toEqual([{ participantId: '900001', name: DANA, dept: 'מחלקה', matched: true }]);
  } finally {
    s.cleanup();
  }
});

test('child env has no ANTHROPIC_API_KEY', () => {
  const s = scenario();
  try {
    s.submission('900001');
    s.responses.extract = answer([{ name: DANA }]);
    s.run({}, { ANTHROPIC_API_KEY: 'sk-test-not-real', ANTHROPIC_AUTH_TOKEN: 'token-test-not-real' });
    const [call] = s.starts();
    expect(call.env).not.toContain('ANTHROPIC_API_KEY');
    expect(call.env).not.toContain('ANTHROPIC_AUTH_TOKEN');
    // R14: isolated child, Read only, and the submission's work dir is the only extra dir.
    // --restricted confines Read to the cwd and the --add-dir folders (probed: a read outside is denied).
    expect(call.args).toEqual(expect.arrayContaining(['--safe-mode', '--restricted', '--strict-mcp-config', '--no-session-persistence', '--tools', 'Read']));
    expect(JSON.parse(call.args[call.args.indexOf('--json-schema') + 1]).$schema).toBe('http://json-schema.org/draft-07/schema#');
    const addDir = call.args.indexOf('--add-dir');
    expect(call.args[addDir + 1]).toBe(s.work('900001'));
    expect(call.args[addDir + 2]).toMatch(/^--/);
  } finally {
    s.cleanup();
  }
});

test('never more than 2 concurrent calls', () => {
  const s = scenario();
  try {
    for (const id of ['900001', '900002', '900003', '900004', '900005']) s.submission(id);
    s.responses.extract = { ...answer([{ name: DANA }]), delayMs: 1000 };
    s.run();
    let inFlight = 0;
    let max = 0;
    for (const c of s.calls()) {
      inFlight += c.event === 'start' ? 1 : -1;
      max = Math.max(max, inFlight);
    }
    expect(s.starts()).toHaveLength(5);
    expect(max).toBe(2);
  } finally {
    s.cleanup();
  }
});
