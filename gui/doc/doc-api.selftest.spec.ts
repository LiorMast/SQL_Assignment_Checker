import { expect, test } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { C } from '../../exercises/ex1/comments';
import type { DocInfo, Mark, PinMark } from '../shared/doc';
import { ex1Results, makeDataRoot, SUB_ID, textPdf } from '../test-fixtures';
import { startTestServer, type TestServer } from '../test-server';

const PAGES = '<p>CREATE TABLE Driver (id int)</p><p>CREATE TABLE Trip (tripID int)</p><div style="break-after: page"></div><p>page two</p>';
const pin = (id: string): PinMark => ({ id, kind: 'pin', page: 1, x: 0.4, y: 0.5, no: C.MISSING_FK.no });
const JSON_HEADERS = { 'Content-Type': 'application/json', 'X-Grader': '1' };

/** Reads the event stream until `until` matches its text (or 5 s pass) while `act` runs; the stream's text. */
async function eventsWhile(url: string, until: RegExp, act: () => Promise<void>): Promise<string> {
  const controller = new AbortController();
  const res = await fetch(`${url}/api/events`, { signal: controller.signal });
  const reader = res.body!.getReader();
  const decoder = new TextDecoder();
  let text = '';
  try {
    await act();
    const deadline = Date.now() + 5000;
    let pending: ReturnType<typeof reader.read> | undefined;
    while (!until.test(text) && Date.now() < deadline) {
      pending ??= reader.read();
      const next = await Promise.race([pending, new Promise<undefined>((r) => setTimeout(r, 500))]);
      if (!next) continue;
      pending = undefined;
      if (next.done) break;
      text += decoder.decode(next.value);
    }
  } finally {
    controller.abort();
  }
  return text;
}

test.describe('document API', () => {
  test.describe.configure({ mode: 'default' });
  let server: TestServer;
  let root: string;
  const api = (rel: string) => `${server.url}/api/exercises/ex1/submissions/${rel}`;
  const marksOnDisk = () => JSON.parse(fs.readFileSync(path.join(root, 'manual-submissions/ex1/annotations', `${SUB_ID}.json`), 'utf8')) as { marks: Mark[] };

  test.beforeAll(async ({ browser }) => {
    root = makeDataRoot(test.info().outputPath('data'));
    const page = await browser.newPage();
    fs.writeFileSync(path.join(root, '.work/ex1', SUB_ID, 'main.pdf'), await textPdf(page, PAGES));
    await page.close();
    const results = ex1Results();
    results[0].suggestions![0].evidence = `עמ' 1: "CREATE TABLE Trip (tripID int)"`;
    fs.writeFileSync(path.join(root, 'results/ex1/results.json'), JSON.stringify(results, null, 2));
    server = await startTestServer(root);
  });
  test.afterAll(async () => {
    await server?.stop();
  });

  test('doc info: pages, layer, anchors', async () => {
    const res = await fetch(api(`${SUB_ID}/doc`));
    expect(res.status).toBe(200);
    const info = (await res.json()) as DocInfo;
    expect(info.pdf).toBe(true);
    expect(info.layer).toBe('main');
    expect(info.pages.map((p) => p.page)).toEqual([1, 2]);
    expect(info.tabletPages).toBeUndefined();
    expect(info.anchors[C.ERD_MISSING_ENTITY.no]).toEqual([expect.objectContaining({ ...{ page: 1, found: true }, item: 0 })]);
    // The other suggestion's evidence is not on the page: the margin.
    expect(info.anchors[C.ERD_ISA.no]).toEqual([expect.objectContaining({ ...{ page: 1, x: 0.97, found: false }, item: 0 })]);
    // The automatic flag (DDL_ERRORS, "CREATE TABLE Trip") on the DDL's pages (no extract: page 1).
    expect(info.anchors[C.DDL_ERRORS.no]).toEqual([expect.objectContaining({ ...{ page: 1, found: true }, item: 0 })]);
    expect(info.marks).toEqual([]);
  });

  test('a page image is a PNG; page 3 and "x.png" are 404', async () => {
    const ok = await fetch(api(`${SUB_ID}/pages/main/1.png`));
    expect(ok.status).toBe(200);
    expect(ok.headers.get('content-type')).toBe('image/png');
    expect(Buffer.from(await ok.arrayBuffer()).subarray(1, 4).toString()).toBe('PNG');
    expect((await fetch(api(`${SUB_ID}/pages/main/3.png`))).status).toBe(404);
    expect((await fetch(api(`${SUB_ID}/pages/main/x.png`))).status).toBe(404);
    const sharp = await fetch(api(`${SUB_ID}/pages/main/1@2x.png`));
    expect(sharp.status).toBe(200);
    expect(sharp.headers.get('content-type')).toBe('image/png');
    expect((await fetch(api(`${SUB_ID}/pages/main/1@3x.png`))).status).toBe(404);
    expect((await fetch(api(`${SUB_ID}/pages/other/1.png`))).status).toBe(404);
    expect((await fetch(api(`${SUB_ID}/pages/tablet/1.png`))).status).toBe(404);
    expect((await fetch(api('999999/pages/main/1.png'))).status).toBe(404);
  });

  test('PUT then GET returns the mark; DELETE removes it', async () => {
    const put = await fetch(api(`${SUB_ID}/marks/aaaaaaaa`), { method: 'PUT', headers: JSON_HEADERS, body: JSON.stringify(pin('aaaaaaaa')) });
    expect(put.status).toBe(200);
    expect(((await put.json()) as { marks: Mark[] }).marks).toEqual([pin('aaaaaaaa')]);
    const info = (await (await fetch(api(`${SUB_ID}/doc`))).json()) as DocInfo;
    expect(info.marks).toEqual([pin('aaaaaaaa')]);
    const del = await fetch(api(`${SUB_ID}/marks/aaaaaaaa`), { method: 'DELETE', headers: { 'X-Grader': '1' } });
    expect(del.status).toBe(200);
    expect(marksOnDisk().marks).toEqual([]);
  });

  test('a bad mark is 400 and nothing is written', async () => {
    const before = marksOnDisk();
    const bad = await fetch(api(`${SUB_ID}/marks/bbbbbbbb`), { method: 'PUT', headers: JSON_HEADERS, body: JSON.stringify({ ...pin('bbbbbbbb'), x: 3 }) });
    expect(bad.status).toBe(400);
    const otherId = await fetch(api(`${SUB_ID}/marks/bbbbbbbb`), { method: 'PUT', headers: JSON_HEADERS, body: JSON.stringify(pin('cccccccc')) });
    expect(otherId.status).toBe(400);
    expect(marksOnDisk()).toEqual(before);
  });

  test('PUT without X-Grader is refused', async () => {
    const res = await fetch(api(`${SUB_ID}/marks/dddddddd`), { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(pin('dddddddd')) });
    expect(res.status).toBe(403);
  });

  test('an unknown submission is 404', async () => {
    expect((await fetch(api('999999/doc'))).status).toBe(404);
    const put = await fetch(api('999999/marks/aaaaaaaa'), { method: 'PUT', headers: JSON_HEADERS, body: JSON.stringify(pin('aaaaaaaa')) });
    expect(put.status).toBe(404);
  });

  test('a mark save broadcasts a marks event', async () => {
    const text = await eventsWhile(server.url, /"what":"marks"/, async () => {
      const res = await fetch(api(`${SUB_ID}/marks/eeeeeeee`), { method: 'PUT', headers: JSON_HEADERS, body: JSON.stringify(pin('eeeeeeee')) });
      expect(res.status).toBe(200);
    });
    const event = text.split('\n').filter((l) => l.startsWith('data: ')).map((l) => JSON.parse(l.slice(6))).find((e) => e.what === 'marks');
    expect(event).toEqual({ type: 'changed', what: 'marks', exercise: 'ex1', id: SUB_ID });
  });

  test('marks survive a wiped render cache', async () => {
    await fetch(api(`${SUB_ID}/pages/main/1.png`));
    fs.rmSync(path.join(root, '.work/ex1', SUB_ID, 'render'), { recursive: true, force: true });
    const info = (await (await fetch(api(`${SUB_ID}/doc`))).json()) as DocInfo;
    expect(info.marks.map((m) => m.id)).toContain('eeeeeeee');
    expect((await fetch(api(`${SUB_ID}/pages/main/1.png`))).status).toBe(200);
  });

  test('a tablet copy is the first layer', async ({ browser }) => {
    const page = await browser.newPage();
    const file = path.join(root, 'manual-submissions/ex1/annotations', `${SUB_ID}.tablet.pdf`);
    fs.writeFileSync(file, await textPdf(page, '<p>handwritten</p>'));
    await page.close();
    try {
      const info = (await (await fetch(api(`${SUB_ID}/doc`))).json()) as DocInfo;
      expect(info.layer).toBe('tablet');
      expect(info.tabletPages?.length).toBe(1);
      expect(info.pages.length).toBe(2);
      expect((await fetch(api(`${SUB_ID}/pages/tablet/1.png`))).status).toBe(200);
      expect((await fetch(api(`${SUB_ID}/pages/tablet/2.png`))).status).toBe(404);
    } finally {
      fs.rmSync(file);
    }
  });

  test('no main.pdf → pdf:false, pages []', async () => {
    const main = path.join(root, '.work/ex1', SUB_ID, 'main.pdf');
    const saved = fs.readFileSync(main);
    fs.rmSync(main);
    try {
      const info = (await (await fetch(api(`${SUB_ID}/doc`))).json()) as DocInfo;
      expect(info).toMatchObject({ pdf: false, pages: [], anchors: {} });
      expect((await fetch(api(`${SUB_ID}/pages/main/1.png`))).status).toBe(404);
    } finally {
      fs.writeFileSync(main, saved);
    }
  });
  test('a broken main.pdf counts as none: doc, page and export say so', async () => {
    const main = path.join(root, '.work/ex1', SUB_ID, 'main.pdf');
    const saved = fs.readFileSync(main);
    // prepare leaves the copied file in place when its text could not be extracted.
    fs.writeFileSync(main, 'not a pdf');
    try {
      const res = await fetch(api(`${SUB_ID}/doc`));
      expect(res.status).toBe(200);
      expect(await res.json()).toMatchObject({ pdf: false, pages: [], anchors: {} });
      expect((await fetch(api(`${SUB_ID}/pages/main/1.png`))).status).toBe(404);
      const exported = await fetch(api(`${SUB_ID}/annotated`), { method: 'POST', headers: { 'X-Grader': '1' } });
      expect(exported.status).toBe(404);
      expect(((await exported.json()) as { error: string }).error).toBe('אין קובץ PDF להגשה זו');
    } finally {
      fs.writeFileSync(main, saved);
    }
  });
});
