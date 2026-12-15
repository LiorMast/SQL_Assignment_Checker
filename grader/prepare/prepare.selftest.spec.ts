import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import type { Submission } from '../types';
import type { PageText } from './pdf';

const FIX = path.join(__dirname, '../../fixtures');
const fixture = (name: string) => path.join(FIX, 'submissions', name);

/** A temp data root; DATA_ROOT is fixed at import time, so the code under test runs in a child process. */
function dataRoot() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'prepare-'));
  const moodle = (dept: string, name: string, id: string, files: Record<string, string>) => {
    const dir = path.join(tmp, 'exercises', 'ex1', 'הגשות', dept, `${name}_${id}_assignsubmission_file`);
    fs.mkdirSync(dir, { recursive: true });
    for (const [to, from] of Object.entries(files)) fs.copyFileSync(fixture(from), path.join(dir, to));
  };
  const manual = (folder: string, files: Record<string, string>) => {
    const dir = path.join(tmp, 'manual-submissions', 'ex1', folder);
    fs.mkdirSync(dir, { recursive: true });
    for (const [to, from] of Object.entries(files)) fs.copyFileSync(fixture(from), path.join(dir, to));
  };
  const worksheet = (dept: string) => {
    const dir = path.join(tmp, 'exercises', 'ex1', 'moodle');
    fs.mkdirSync(dir, { recursive: true });
    fs.copyFileSync(path.join(FIX, 'worksheets', 'he.csv'), path.join(dir, `${dept}.csv`));
  };
  const node = (code: string) => {
    const out = execFileSync(process.execPath, ['--import', 'tsx', '-e', code], { env: { ...process.env, GRADER_DATA_ROOT: tmp }, encoding: 'utf8' });
    return JSON.parse(out.slice(out.lastIndexOf('@@') + 2));
  };
  const prepare = (): { submissions: Submission[]; warnings: string[] } =>
    node(`require(${JSON.stringify(path.join(__dirname, 'prepare.ts'))}).prepare('ex1').then(r=>console.log('@@'+JSON.stringify(r)))`);
  const collect = () => node(`console.log('@@'+JSON.stringify(require(${JSON.stringify(path.join(__dirname, 'collect.ts'))}).collect('ex1')))`);
  const work = (...p: string[]) => path.join(tmp, '.work', 'ex1', ...p);
  const cleanup = () => fs.rmSync(tmp, { recursive: true, force: true });
  return { tmp, moodle, manual, worksheet, prepare, collect, work, cleanup };
}

test('collects moodle folders with dept and participant id', () => {
  const d = dataRoot();
  try {
    d.moodle('מדעי המחשב', 'דנה לדוגמה', '900001', { 'a.pdf': 'ddl.pdf' });
    d.moodle('הנדסת מחשבים', 'Sam Example', '900002', { 'b.pdf': 'ddl.pdf' });
    const entries = d.collect();
    expect(entries.map((e: { id: string; dept: string; uploaderName: string; manual: boolean }) => [e.id, e.dept, e.uploaderName, e.manual])).toEqual([
      ['900001', 'מדעי המחשב', 'דנה לדוגמה', false],
      ['900002', 'הנדסת מחשבים', 'Sam Example', false],
    ]);
  } finally {
    d.cleanup();
  }
});

test('extensionless docx becomes main.pdf with NOT_PDF note', () => {
  const d = dataRoot();
  try {
    d.moodle('מדעי המחשב', 'דנה לדוגמה', '900001', { submission: 'docx-noext' });
    const { submissions } = d.prepare();
    const s = submissions[0];
    expect(s.mainPdf).toBe('main.pdf');
    expect(s.notes).toContain('NOT_PDF');
    expect(s.files).toContain('files/submission.docx');
    expect(s.error).toBeUndefined();
    const pages: PageText[] = JSON.parse(fs.readFileSync(d.work('900001', 'pages.json'), 'utf8'));
    expect(pages[0].text).toContain('CREATE TABLE Widget');
    expect(fs.existsSync(d.work('manifest.json'))).toBe(true);
  } finally {
    d.cleanup();
  }
});

test('zip is unpacked and .sql is classified', () => {
  const d = dataRoot();
  try {
    d.moodle('מדעי המחשב', 'דנה לדוגמה', '900001', { 'work.zip': 'with-sql.zip' });
    const { submissions } = d.prepare();
    const s = submissions[0];
    expect(s.files).toEqual(expect.arrayContaining(['files/work/report.pdf', 'files/work/schema.sql']));
    expect(s.files).not.toContain('work.zip');
    expect(s.mainPdf).toBe('main.pdf');
    expect(s.notes ?? []).not.toContain('NOT_PDF');
    // classify() is exercised directly on the unpacked folder
    const c = (require('./unpack') as typeof import('./unpack')).classify(s.files!, d.work('900001'));
    expect(c.main).toBe('files/work/report.pdf');
    expect(c.sql).toEqual(['files/work/schema.sql']);
  } finally {
    d.cleanup();
  }
});

test("image-only page is OCR'd", () => {
  const d = dataRoot();
  try {
    d.moodle('מדעי המחשב', 'דנה לדוגמה', '900001', { 'scan.pdf': 'image-ddl.pdf' });
    const { submissions } = d.prepare();
    const pages: PageText[] = JSON.parse(fs.readFileSync(d.work(submissions[0].id, 'pages.json'), 'utf8'));
    expect(pages[0].source).toBe('ocr');
    expect(pages[0].text).toContain('CREATE TABLE');
    expect(fs.existsSync(d.work('900001', 'images', 'p1-1.png'))).toBe(true);
  } finally {
    d.cleanup();
  }
});

test('identical PDFs from two depts merge into one submission with DUPLICATE_UPLOAD', () => {
  const d = dataRoot();
  try {
    d.moodle('מדעי המחשב', 'דנה לדוגמה', '900002', { 'x.pdf': 'ddl.pdf' });
    d.moodle('הנדסת מחשבים', 'Sam Example', '900001', { 'y.pdf': 'ddl.pdf' });
    const { submissions } = d.prepare();
    expect(submissions).toHaveLength(1);
    expect(submissions[0].id).toBe('900001');
    expect(submissions[0].uploaders).toEqual(['900001', '900002']);
    expect(submissions[0].uploaderNames).toEqual({ '900001': 'Sam Example', '900002': 'דנה לדוגמה' });
    expect(submissions[0].notes).toContain('DUPLICATE_UPLOAD');
    expect(fs.existsSync(d.work('900002'))).toBe(false);
  } finally {
    d.cleanup();
  }
});

test('folder without a document is not graded', () => {
  const d = dataRoot();
  try {
    d.moodle('מדעי המחשב', 'דנה לדוגמה', '900001', { 'erd.drawio': 'drawio-only.drawio' });
    const { submissions } = d.prepare();
    expect(submissions[0].error).toBe('לא נמצא מסמך הגשה (PDF/Word)');
    expect(submissions[0].notes).toContain('NOT_PDF');
    expect(submissions[0].mainPdf).toBeUndefined();
    expect(submissions[0].files).toEqual(['files/erd.drawio']);
  } finally {
    d.cleanup();
  }
});

test('manual folder replaces the moodle entry and adds MANUAL', () => {
  const d = dataRoot();
  try {
    d.moodle('מדעי המחשב', 'דנה לדוגמה', '900001', { 'old.pdf': 'image-ddl.pdf' });
    d.manual('900001', { 'new.pdf': 'ddl.pdf' });
    d.manual('000000018', { 'solo.zip': 'with-sql.zip' });
    const { submissions } = d.prepare();
    expect(submissions.map((s) => s.id)).toEqual(['900001', 'm000000018']);
    const [replaced, added] = submissions;
    expect(replaced.files).toEqual(expect.arrayContaining(['files/new.pdf']));
    expect(replaced.files).not.toContain('files/old.pdf');
    expect(replaced.dept).toBe('מדעי המחשב');
    expect(replaced.manual).toBe(true);
    expect(replaced.source).toBe('manual');
    expect(replaced.notes).toContain('MANUAL');
    expect(added.notes).toContain('MANUAL');
  } finally {
    d.cleanup();
  }
});

test("LATE note from the worksheet's late status", () => {
  const d = dataRoot();
  try {
    d.worksheet('דוגמה');
    d.moodle('דוגמה', 'דנה לדוגמה', '900001', { 'a.pdf': 'ddl.pdf' });
    d.moodle('דוגמה', 'Sam Example', '900002', { 'b.pdf': 'image-ddl.pdf' });
    d.moodle('דוגמה', 'Not In Sheet', '900099', { 'c.zip': 'with-sql.zip' });
    const { submissions } = d.prepare();
    const by = Object.fromEntries(submissions.map((s) => [s.id, s]));
    expect(by['900001'].notes ?? []).not.toContain('LATE');
    expect(by['900002'].notes).toContain('LATE');
    expect(by['900099'].error).toBeUndefined();
    expect(by['900099'].reviews?.length).toBeGreaterThan(0);
  } finally {
    d.cleanup();
  }
});

test('student files named like generated ones survive under files/', () => {
  const d = dataRoot();
  try {
    const dir = path.join(d.tmp, 'exercises', 'ex1', 'הגשות', 'דוגמה', 'דנה לדוגמה_900001_assignsubmission_file');
    fs.mkdirSync(path.join(dir, 'images'), { recursive: true });
    fs.copyFileSync(fixture('image-ddl.pdf'), path.join(dir, 'report.pdf'));
    fs.copyFileSync(fixture('ddl.pdf'), path.join(dir, 'main.pdf')); // smaller than report.pdf, so report.pdf is the main
    fs.writeFileSync(path.join(dir, 'pages.json'), 'student');
    fs.writeFileSync(path.join(dir, 'images', 'p1-1.png'), 'student');
    const { submissions } = d.prepare();
    const s = submissions[0];
    expect(s.mainPdf).toBe('main.pdf');
    expect(s.files).toEqual(expect.arrayContaining(['files/main.pdf', 'files/pages.json', 'files/images/p1-1.png']));
    expect(fs.readFileSync(d.work('900001', 'files', 'pages.json'), 'utf8')).toBe('student');
    expect(fs.readFileSync(d.work('900001', 'files', 'images', 'p1-1.png'), 'utf8')).toBe('student');
    // the generated main.pdf is the chosen document, not the student's other main.pdf
    const generated = fs.readFileSync(d.work('900001', 'main.pdf'));
    const chosen = fs.readFileSync(path.join(d.work('900001'), s.files!.find((f) => f.endsWith('report.pdf'))!));
    expect(generated.equals(chosen)).toBe(true);
    const pages: PageText[] = JSON.parse(fs.readFileSync(d.work('900001', 'pages.json'), 'utf8'));
    expect(pages[0].page).toBe(1);
  } finally {
    d.cleanup();
  }
});

test('a dangling symlink fails only its own submission', () => {
  const d = dataRoot();
  try {
    d.moodle('דוגמה', 'דנה לדוגמה', '900001', { 'a.pdf': 'ddl.pdf' });
    d.moodle('דוגמה', 'Sam Example', '900002', { 'b.pdf': 'image-ddl.pdf' });
    const bad = path.join(d.tmp, 'exercises', 'ex1', 'הגשות', 'דוגמה', 'דנה לדוגמה_900001_assignsubmission_file', 'gone.pdf');
    fs.symlinkSync('/nonexistent/target.pdf', bad);
    const { submissions } = d.prepare();
    const by = Object.fromEntries(submissions.map((s) => [s.id, s]));
    expect(by['900001'].error).toBeTruthy();
    expect(by['900001'].mainPdf).toBeUndefined();
    expect(by['900002'].error).toBeUndefined();
    expect(by['900002'].mainPdf).toBe('main.pdf');
  } finally {
    d.cleanup();
  }
});
