import { expect, test, type Page } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import type { DocInfo, MarksFile } from './shared/doc';
import { addSubmission, makeDataRoot, SUB_ID, textPdf, tinyPdf } from './test-fixtures';
import { startTestServer, type TestServer } from './test-server';

const OTHER = '234567';
const GROUP_B = 'B';
const sub = (url: string, id = SUB_ID) => `${url}/api/exercises/ex1/submissions/${id}`;
const putCopy = (url: string, body: Uint8Array | string, grader = true) =>
  fetch(`${sub(url)}/tablet/copy`, { method: 'PUT', headers: { 'Content-Type': 'application/pdf', ...(grader ? { 'X-Grader': '1' } : {}) }, body: body as BodyInit });

test.describe('Samsung Notes through the share sheet', () => {
  const servers: TestServer[] = [];
  test.afterEach(async () => {
    await Promise.all(servers.splice(0).map((s) => s.stop()));
  });
  const start = async (dir: string) => {
    const root = makeDataRoot(dir);
    addSubmission(root, OTHER, GROUP_B);
    const s = await startTestServer(root);
    servers.push(s);
    const copyFile = (id = SUB_ID) => path.join(root, 'manual-submissions/ex1/annotations', `${id}.tablet.pdf`);
    const marks = (id = SUB_ID) => {
      try {
        return JSON.parse(fs.readFileSync(path.join(root, 'manual-submissions/ex1/annotations', `${id}.json`), 'utf8')) as MarksFile;
      } catch {
        return undefined;
      }
    };
    return { s, root, copyFile, marks };
  };

  /** Shares `buffer` as `name` to the app, the way Android's share sheet does: a multipart POST to the share target, answered by the service worker. */
  async function shareToApp(page: Page, url: string, name: string, buffer: Buffer) {
    await page.goto(`${url}/?app=1#/`);
    // The app registers the worker and ignores a failure; registering here too makes one show (pwa.selftest checks the app's own).
    await page.evaluate(() => navigator.serviceWorker.register('/sw.js', { scope: '/' }).then(() => navigator.serviceWorker.ready).then(() => undefined));
    await page.waitForFunction(() => !!navigator.serviceWorker.controller);
    await page.evaluate(() => {
      const form = document.createElement('form');
      form.method = 'post';
      form.action = '/share-target';
      form.enctype = 'multipart/form-data';
      form.id = 'share-form';
      const input = document.createElement('input');
      input.type = 'file';
      input.name = 'pdf';
      form.append(input);
      document.body.append(form);
    });
    await page.locator('#share-form input').setInputFiles({ name, mimeType: 'application/pdf', buffer });
    await page.evaluate(() => (document.getElementById('share-form') as HTMLFormElement).submit());
    await expect(page).toHaveURL(/#\/share$/);
  }

  test('PUT tablet/copy stores a PDF as the tablet copy', async ({ page }, info) => {
    const { s, copyFile } = await start(info.outputPath('data'));
    const pdf = await textPdf(page, '<p>handwritten</p>');
    const res = await putCopy(s.url, pdf);
    expect(res.status).toBe(200);
    expect(((await res.json()) as { pulledAt: string }).pulledAt).toBeTruthy();
    expect(fs.readFileSync(copyFile()).equals(pdf)).toBe(true);
    const doc = (await (await fetch(`${sub(s.url)}/doc`)).json()) as DocInfo;
    expect(doc.tabletPages?.length).toBe(1);
  });

  test('PUT tablet/copy refuses a non-PDF and keeps the old copy', async ({}, info) => {
    const { s, copyFile } = await start(info.outputPath('data'));
    fs.mkdirSync(path.dirname(copyFile()), { recursive: true });
    const old = Buffer.from(tinyPdf());
    fs.writeFileSync(copyFile(), old);
    const res = await putCopy(s.url, 'not a pdf');
    expect(res.status).toBe(400);
    expect(fs.readFileSync(copyFile()).equals(old)).toBe(true);
    expect(fs.readdirSync(path.dirname(copyFile())).filter((f) => f.endsWith('.tmp'))).toEqual([]);
  });

  test('PUT tablet/copy needs X-Grader', async ({}, info) => {
    const { s, copyFile } = await start(info.outputPath('data'));
    expect((await putCopy(s.url, Buffer.from(tinyPdf()), false)).status).toBe(403);
    expect(fs.existsSync(copyFile())).toBe(false);
  });

  test('GET tablet/pdf serves the tablet copy when there is one, else main.pdf', async ({ page }, info) => {
    const { s, root, copyFile } = await start(info.outputPath('data'));
    const main = fs.readFileSync(path.join(root, '.work/ex1', SUB_ID, 'main.pdf'));
    let res = await fetch(`${sub(s.url)}/tablet/pdf`);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('application/pdf');
    expect(Buffer.from(await res.arrayBuffer()).equals(main)).toBe(true);
    const copy = await textPdf(page, '<p>copy</p>');
    fs.mkdirSync(path.dirname(copyFile()), { recursive: true });
    fs.writeFileSync(copyFile(), copy);
    res = await fetch(`${sub(s.url)}/tablet/pdf`);
    expect(Buffer.from(await res.arrayBuffer()).equals(copy)).toBe(true);
  });

  test('a share from Samsung Notes lands on the share page and is saved', async ({ page, browser }, info) => {
    const pdf = await (async () => {
      const p = await browser.newPage();
      try {
        return await textPdf(p, '<p>from notes</p>');
      } finally {
        await p.close();
      }
    })();
    const { s, copyFile, marks } = await start(info.outputPath('data'));
    await shareToApp(page, s.url, `ex1-${SUB_ID}_261208_222035.pdf`, pdf);
    await expect(page.locator('main')).toContainText(SUB_ID);
    await page.locator('[data-k="share-save"]').click();
    await expect(page).toHaveURL(new RegExp(`#/ex/ex1/grades/${SUB_ID}/doc$`));
    expect(fs.readFileSync(copyFile()).equals(pdf)).toBe(true);
    expect(marks()?.tablet?.pulledAt).toBeTruthy();
    await expect(page.locator('[data-k="layer-tablet"]')).toHaveAttribute('aria-pressed', 'true');
    expect(await page.evaluate(() => caches.has('share'))).toBe(false);
  });

  test('a shared file with an unknown name asks for the group', async ({ page }, info) => {
    const { s, copyFile } = await start(info.outputPath('data'));
    await fetch(`${s.url}/api/focus`, { method: 'PUT', headers: { 'Content-Type': 'application/json', 'X-Grader': '1' }, body: JSON.stringify({ exercise: 'ex1', group: GROUP_B }) });
    await shareToApp(page, s.url, 'note.pdf', Buffer.from(tinyPdf()));
    const select = page.locator('main select');
    await expect(select).toBeVisible();
    await expect(select).toHaveValue(OTHER);
    await page.locator('[data-k="share-save"]').click();
    await expect(page).toHaveURL(new RegExp(`#/ex/ex1/grades/${GROUP_B}/doc$`));
    expect(fs.existsSync(copyFile(OTHER))).toBe(true);
  });

  test('a focus from the PC leaves a shared file waiting on the share page', async ({ page }, info) => {
    const { s, copyFile } = await start(info.outputPath('data'));
    await shareToApp(page, s.url, 'note.pdf', Buffer.from(tinyPdf()));
    const select = page.locator('main select');
    await expect(select).toBeVisible();
    await select.selectOption(OTHER);
    await fetch(`${s.url}/api/focus`, { method: 'PUT', headers: { 'Content-Type': 'application/json', 'X-Grader': '1' }, body: JSON.stringify({ exercise: 'ex1', group: SUB_ID }) });
    await page.waitForTimeout(500);
    await expect(page).toHaveURL(/#\/share$/);
    await page.locator('[data-k="share-save"]').click();
    await expect(page).toHaveURL(new RegExp(`#/ex/ex1/grades/${GROUP_B}/doc$`));
    expect(fs.existsSync(copyFile(OTHER))).toBe(true);
  });

  test('the share page says so when nothing was shared', async ({ page }, info) => {
    const { s } = await start(info.outputPath('data'));
    await page.goto(`${s.url}/?app=1#/share`);
    await expect(page.locator('main')).toContainText('אין קובץ ששותף');
    await expect(page.locator('[data-k="share-save"]')).toHaveCount(0);
  });

  test('the share button hands the PDF to the share sheet', async ({ page }, info) => {
    await page.addInitScript(() => {
      const w = window as unknown as { __shared: { name: string; type: string; size: number }[][] };
      w.__shared = [];
      Object.defineProperty(navigator, 'canShare', { configurable: true, value: () => true });
      Object.defineProperty(navigator, 'share', {
        configurable: true,
        value: async (data: { files?: File[] }) => {
          w.__shared.push((data.files ?? []).map((f) => ({ name: f.name, type: f.type, size: f.size })));
        },
      });
    });
    const { s, marks } = await start(info.outputPath('data'));
    await page.goto(`${s.url}/?app=1#/ex/ex1/grades/${SUB_ID}/doc`);
    await expect(page.locator('.doc-view .doc-page')).toHaveCount(1);
    await page.locator('[data-k="tablet-share"]').click();
    await expect
      .poll(() => page.evaluate(() => (window as unknown as { __shared: { name: string; type: string; size: number }[][] }).__shared))
      .toEqual([[{ name: `ex1-${SUB_ID}.pdf`, type: 'application/pdf', size: expect.any(Number) }]]);
    const [[file]] = await page.evaluate(() => (window as unknown as { __shared: { size: number }[][] }).__shared);
    expect(file.size).toBeGreaterThan(0);
    await expect.poll(() => marks()?.tablet?.pushedAt).toBeTruthy();
  });

  test('without ?app=1 there is no share button', async ({ page }, info) => {
    const { s } = await start(info.outputPath('data'));
    await page.goto(`${s.url}/#/ex/ex1/grades/${SUB_ID}/doc`);
    await expect(page.locator('.doc-view .doc-page')).toHaveCount(1);
    await expect(page.locator('[data-k="tablet-share"]')).toHaveCount(0);
  });
});
