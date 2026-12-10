import { expect, test } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { C } from '../../exercises/ex1/comments';
import type { StudentResult } from '../../grader/types';
import type { DocInfo, Mark } from '../shared/doc';
import { flag, makeDataRoot, runInDataRoot, SUB_ID, textPdf } from '../test-fixtures';
import { startTestServer } from '../test-server';
import { exportHtml } from './export';

const PAGE = { page: 1, width: 595, height: 842 };
const PAGES = '<p>CREATE TABLE Driver (id int)</p><div style="break-after: page"></div><p>page two</p>';
const anchor = { page: 1, x: 0.5, y: 0.5, found: true };
const docOf = (over: Partial<DocInfo> = {}): DocInfo => ({ pdf: true, layer: 'main', pages: [PAGE], marks: [], anchors: {}, ...over });
const pinsIn = (html: string) => html.match(/class="pin"/g)?.length ?? 0;
const pagesOf = (file: string) => Number(/Pages:\s+(\d+)/.exec(execFileSync('pdfinfo', [file], { encoding: 'utf8' }))![1]);
const suggestion = (key: keyof typeof C, status: 'pending' | 'accepted' | 'rejected') => ({ ...flag(key), evidence: 'e', reason: 'r', page: 1, status });

test.describe('annotated export', () => {
  test('exportHtml: accepted and automatic comments, not pending or rejected', () => {
    const result: StudentResult = {
      id: SUB_ID,
      graded: true,
      flags: [flag('DDL_ERRORS'), flag('ERD_ISA')],
      review: ['סיבה לבדיקה ידנית'],
      suggestions: [suggestion('ERD_ISA', 'accepted'), suggestion('ERD_MISSING_ENTITY', 'pending'), suggestion('ERD_WEAK_ENTITY', 'rejected')],
    };
    const anchors = Object.fromEntries([C.DDL_ERRORS, C.ERD_ISA, C.ERD_MISSING_ENTITY, C.ERD_WEAK_ENTITY].map((c) => [c.no, anchor]));
    const html = exportHtml({ title: 'מטלה 1', result, info: docOf({ anchors }), images: ['/r/main-0000-p1.png'] });
    expect(pinsIn(html)).toBe(2);
    expect(html).toContain(C.DDL_ERRORS.text);
    expect(html).toContain(C.ERD_ISA.text);
    expect(html).not.toContain(C.ERD_MISSING_ENTITY.text);
    expect(html).not.toContain(C.ERD_WEAK_ENTITY.text);
    expect(html).not.toContain('סיבה לבדיקה ידנית');
  });

  test('exportHtml: a stored pin of a removed comment is left out', () => {
    const result: StudentResult = { id: SUB_ID, graded: true, flags: [flag('DDL_ERRORS')], review: [] };
    const marks: Mark[] = [
      { id: 'pinkept01', kind: 'pin', page: 1, x: 0.2, y: 0.2, no: C.DDL_ERRORS.no },
      { id: 'pingone01', kind: 'pin', page: 1, x: 0.3, y: 0.3, no: C.MISSING_FK.no },
      { id: 'boxgone01', kind: 'box', page: 1, x: 0.1, y: 0.1, w: 0.2, h: 0.1, no: C.MISSING_FK.no },
      { id: 'boxkept01', kind: 'box', page: 1, x: 0.1, y: 0.5, w: 0.2, h: 0.1 },
      { id: 'inkkept01', kind: 'ink', page: 1, color: '#1c7ed6', width: 0.003, points: [0.1, 0.1, 0.5, 0.2, 0.2, 0.5] },
    ];
    // The stored pin wins over the computed place.
    const html = exportHtml({ title: 't', result, info: docOf({ marks, anchors: { [C.DDL_ERRORS.no]: anchor } }), images: ['/r/main-0000-p1.png'] });
    expect(pinsIn(html)).toBe(1);
    expect(html).toContain('left: 20%');
    expect(html).not.toContain(C.MISSING_FK.text);
    expect(html).not.toContain('boxgone01');
    expect(html).toContain('boxkept01');
    expect(html).toContain('inkkept01');
  });

  test('exportHtml: a comment dropped from the bank is written in red where it was dropped, without a pin', () => {
    const result: StudentResult = { id: SUB_ID, graded: true, flags: [flag('DDL_ERRORS'), flag('MISSING_FK')], review: [] };
    const marks: Mark[] = [
      { id: 'written01', kind: 'pin', page: 1, x: 0.25, y: 0.4, no: C.MISSING_FK.no, written: true },
      { id: 'writgone1', kind: 'pin', page: 1, x: 0.6, y: 0.6, no: C.ERD_ISA.no, written: true },
    ];
    const html = exportHtml({ title: 't', result, info: docOf({ marks, anchors: { [C.DDL_ERRORS.no]: anchor } }), images: ['/r/main-0000-p1.png'] });
    expect(pinsIn(html)).toBe(1);
    expect(html.match(/class="written"/g)?.length).toBe(1);
    expect(html).toMatch(new RegExp(`class="written"[^>]*left: 25%; top: 40%[^>]*>${C.MISSING_FK.text}<`));
    expect(html).toContain('#e03131');
    expect(html).not.toContain(C.ERD_ISA.text);
  });

  test('exportHtml escapes text', () => {
    const result: StudentResult = { id: SUB_ID, graded: true, flags: [flag('DDL_ERRORS', undefined, '<b>x</b>')], review: [] };
    const html = exportHtml({ title: '<i>t</i>', result, info: docOf({ anchors: { [C.DDL_ERRORS.no]: anchor } }), images: ['/r/main-0000-p1.png'] });
    expect(html).toContain('&lt;b&gt;x');
    expect(html).not.toContain('<b>x');
    expect(html).not.toContain('<i>t');
  });

  test('exportAnnotated: pages + 1', async ({ page }, info) => {
    const root = makeDataRoot(info.outputPath('data'));
    fs.writeFileSync(path.join(root, '.work/ex1', SUB_ID, 'main.pdf'), await textPdf(page, PAGES));
    const file = runInDataRoot<string>(root, { exp: 'gui/doc/export.ts' }, `return exp.exportAnnotated('ex1', '${SUB_ID}');`);
    expect(file).toBe(path.join(root, 'results/ex1/annotated', `${SUB_ID}.pdf`));
    expect(pagesOf(file)).toBe(3);
  });

  test('export uses the tablet copy when there is one', async ({ page }, info) => {
    const root = makeDataRoot(info.outputPath('data'));
    fs.writeFileSync(path.join(root, '.work/ex1', SUB_ID, 'main.pdf'), await textPdf(page, PAGES));
    fs.mkdirSync(path.join(root, 'manual-submissions/ex1/annotations'), { recursive: true });
    fs.writeFileSync(path.join(root, 'manual-submissions/ex1/annotations', `${SUB_ID}.tablet.pdf`), await textPdf(page, '<p>handwritten</p>'));
    const file = runInDataRoot<string>(root, { exp: 'gui/doc/export.ts' }, `return exp.exportAnnotated('ex1', '${SUB_ID}');`);
    expect(pagesOf(file)).toBe(2);
  });
  test('the export route writes the file and is refused while the exercise is busy', async ({ page }, info) => {
    const root = makeDataRoot(info.outputPath('data'));
    fs.writeFileSync(path.join(root, '.work/ex1', SUB_ID, 'main.pdf'), await textPdf(page, PAGES));
    const server = await startTestServer(root);
    try {
      const url = `${server.url}/api/exercises/ex1/submissions/${SUB_ID}/annotated`;
      const res = await fetch(url, { method: 'POST', headers: { 'X-Grader': '1' } });
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ file: `annotated/${SUB_ID}.pdf` });
      const pdf = await fetch(`${server.url}/files/results/ex1/annotated/${SUB_ID}.pdf`);
      expect(pdf.status).toBe(200);
      expect(Buffer.from(await pdf.arrayBuffer()).subarray(0, 5).toString()).toBe('%PDF-');
      fs.writeFileSync(path.join(root, 'results/ex1/.lock'), JSON.stringify({ pid: process.pid, kind: 'grade', at: new Date().toISOString() }));
      expect((await fetch(url, { method: 'POST', headers: { 'X-Grader': '1' } })).status).toBe(409);
      expect((await fetch(`${server.url}/api/exercises/ex1/submissions/999999/annotated`, { method: 'POST', headers: { 'X-Grader': '1' } })).status).toBe(404);
    } finally {
      await server.stop();
    }
  });
});
