import { expect, test, type Page, type TestInfo } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import type { DocInfo, MarksFile } from './shared/doc';
import { NOTES_PACKAGE, remoteName } from './tablet';
import { makeDataRoot, SUB_ID, textPdf } from './test-fixtures';
import { startTestServer, type TestServer } from './test-server';

const FAKE_ADB = path.join(__dirname, 'fake-adb.ts');
const PAGES = '<p>CREATE TABLE Driver (id int)</p><div style="break-after: page"></div><p>page two</p>';
const POST = { method: 'POST', headers: { 'X-Grader': '1' } };

test.describe('tablet round trip', () => {
  const servers: TestServer[] = [];
  test.afterEach(async () => {
    await Promise.all(servers.splice(0).map((s) => s.stop()));
  });

  /** A data root with a 2-page main.pdf, a fake tablet folder and a server whose adb is the fake (or `bin`). */
  async function setup(page: Page, info: TestInfo, state = 'one', bin?: string, args: string[] = []) {
    const root = makeDataRoot(info.outputPath('data'));
    const main = path.join(root, '.work/ex1', SUB_ID, 'main.pdf');
    fs.writeFileSync(main, await textPdf(page, PAGES));
    const sdcard = info.outputPath('sdcard');
    fs.mkdirSync(path.join(sdcard, 'Documents'), { recursive: true });
    fs.mkdirSync(path.join(sdcard, 'Download'), { recursive: true });
    const adb = path.join(root, 'adb');
    fs.writeFileSync(adb, `#!/bin/sh\nexec "${process.execPath}" --import "${pathToFileURL(require.resolve('tsx')).href}" "${FAKE_ADB}" "$@"\n`, { mode: 0o755 });
    const server = await startTestServer(root, { GRADER_ADB_BIN: bin ?? adb, FAKE_ADB_DIR: sdcard, FAKE_ADB_STATE: state }, args);
    servers.push(server);
    const sub = `${server.url}/api/exercises/ex1/submissions/${SUB_ID}`;
    const tabletCopy = path.join(root, 'manual-submissions/ex1/annotations', `${SUB_ID}.tablet.pdf`);
    const marks = () => JSON.parse(fs.readFileSync(path.join(root, 'manual-submissions/ex1/annotations', `${SUB_ID}.json`), 'utf8')) as MarksFile;
    const doc = async () => (await (await fetch(`${sub}/doc`)).json()) as DocInfo;
    /** A file the tablet "saved", `age` seconds from now (negative = in the past). */
    const saved = (rel: string, data: Uint8Array | string, age: number) => {
      const file = path.join(sdcard, rel);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, data);
      const t = new Date(Date.now() + age * 1000);
      fs.utimesSync(file, t, t);
    };
    return { root, main, sdcard, server, sub, tabletCopy, marks, doc, saved };
  }
  const errorOf = async (res: Response) => ((await res.json()) as { error: string }).error;

  test('device states map to messages', async ({ page }, info) => {
    const cases: [string, string | undefined][] = [
      ['none', 'לא מחובר טאבלט (adb devices ריק)'],
      ['unauthorized', 'יש לאשר את החיבור בטאבלט'],
      ['several', 'מחוברים כמה מכשירים – נתקו את המיותרים'],
      ['one', undefined],
    ];
    for (const [state, message] of cases) {
      const { server, sub } = await setup(page, info, state);
      const status = await (await fetch(`${server.url}/api/tablet`)).json();
      expect(status).toMatchObject({ adb: true, state });
      if (state === 'one') expect(status.model).toBe('SM P613');
      const res = await fetch(`${sub}/tablet/push`, POST);
      if (message) {
        expect(res.status).toBe(409);
        expect(await errorOf(res)).toBe(message);
      } else {
        expect(res.status).toBe(200);
      }
      await Promise.all(servers.splice(0).map((s) => s.stop()));
    }
  });

  test('adb missing → 503', async ({ page }, info) => {
    const { server, sub } = await setup(page, info, 'one', '/nonexistent/adb');
    expect(await (await fetch(`${server.url}/api/tablet`)).json()).toMatchObject({ adb: false });
    const res = await fetch(`${sub}/tablet/push`, POST);
    expect(res.status).toBe(503);
    expect(await errorOf(res)).toBe('adb אינו מותקן');
  });

  test('push copies the clean PDF and opens Notes', async ({ page }, info) => {
    const { main, sdcard, sub, marks } = await setup(page, info);
    const res = await fetch(`${sub}/tablet/push`, POST);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ opened: true, path: `/sdcard/Documents/Grading/ex1-${SUB_ID}.pdf` });
    expect(fs.readFileSync(path.join(sdcard, 'Documents/Grading', `ex1-${SUB_ID}.pdf`)).equals(fs.readFileSync(main))).toBe(true);
    const am = fs.readFileSync(path.join(sdcard, 'am.log'), 'utf8');
    expect(am).toContain(`"-p","${NOTES_PACKAGE}"`);
    expect(am).toContain(`"-d","file:///sdcard/Documents/Grading/ex1-${SUB_ID}.pdf"`);
    expect(Date.parse(marks().tablet!.pushedAt)).toBeGreaterThan(Date.now() - 60_000);
  });

  test('a second push is refused while the tablet holds handwriting not pulled yet', async ({ page }, info) => {
    const { sdcard, sub, saved } = await setup(page, info);
    expect((await fetch(`${sub}/tablet/push`, POST)).status).toBe(200);
    const handwritten = await textPdf(page, '<p>handwritten</p>');
    // Samsung Notes saves over the pushed file.
    saved(`Documents/Grading/ex1-${SUB_ID}.pdf`, handwritten, 60);
    const res = await fetch(`${sub}/tablet/push`, POST);
    expect(res.status).toBe(409);
    expect(await errorOf(res)).toBe('בטאבלט יש עותק עם כתב יד שעוד לא נמשך – יש למשוך אותו קודם');
    expect(fs.readFileSync(path.join(sdcard, 'Documents/Grading', `ex1-${SUB_ID}.pdf`)).equals(handwritten)).toBe(true);
  });

  test('after a pull, a push sends the handwritten copy, so the next round keeps it', async ({ page }, info) => {
    const { sdcard, sub, saved, tabletCopy } = await setup(page, info);
    expect((await fetch(`${sub}/tablet/push`, POST)).status).toBe(200);
    const handwritten = await textPdf(page, '<p>handwritten</p>');
    saved(`Documents/Grading/ex1-${SUB_ID}.pdf`, handwritten, 60);
    expect((await fetch(`${sub}/tablet/pull`, POST)).status).toBe(200);
    expect((await fetch(`${sub}/tablet/push`, POST)).status).toBe(200);
    expect(fs.readFileSync(path.join(sdcard, 'Documents/Grading', `ex1-${SUB_ID}.pdf`)).equals(fs.readFileSync(tabletCopy))).toBe(true);
    expect(fs.readFileSync(tabletCopy).equals(handwritten)).toBe(true);
  });

  test('pull takes the newest saved copy after the push', async ({ page }, info) => {
    const { sub, tabletCopy, marks, doc, saved } = await setup(page, info);
    expect((await fetch(`${sub}/tablet/pull`, POST)).status).toBe(409); // never pushed
    expect((await fetch(`${sub}/tablet/push`, POST)).status).toBe(200);
    const none = await fetch(`${sub}/tablet/pull`, POST);
    expect(none.status).toBe(404);
    expect(await errorOf(none)).toBe('לא נמצא בטאבלט קובץ שנשמר אחרי השליחה');

    const newer = await textPdf(page, '<p>handwritten</p>');
    saved(`Documents/ex1-${SUB_ID}_old.pdf`, await textPdf(page, '<p>before the push</p>'), -3600);
    saved(`Documents/Grading/ex1-${SUB_ID} (1).pdf`, newer, 60);
    saved(`Download/ex1-${SUB_ID}.pdf`, await textPdf(page, '<p>older save</p>'), 30);
    saved('Download/ex1-999999.pdf', await textPdf(page, '<p>another student</p>'), 120);
    const res = await fetch(`${sub}/tablet/pull`, POST);
    expect(res.status).toBe(200);
    expect(fs.readFileSync(tabletCopy).equals(newer)).toBe(true);
    expect(marks().tablet).toMatchObject({ pulledAt: expect.any(String), sha256: expect.stringMatching(/^[0-9a-f]{64}$/) });
    const info2 = await doc();
    expect(info2.layer).toBe('tablet');
    expect(info2.tabletPages).toHaveLength(1);
  });

  test("pull never takes another submission's file whose id starts the same", async ({ page }, info) => {
    const { sub, tabletCopy, saved } = await setup(page, info);
    expect((await fetch(`${sub}/tablet/push`, POST)).status).toBe(200);
    const mine = await textPdf(page, '<p>mine</p>');
    saved(`Documents/Grading/ex1-${SUB_ID}.pdf`, mine, 30);
    saved(`Documents/Grading/ex1-${SUB_ID}7.pdf`, await textPdf(page, '<p>another student</p>'), 90);
    saved(`Download/xex1-${SUB_ID}.pdf`, await textPdf(page, '<p>not ours either</p>'), 90);
    expect((await fetch(`${sub}/tablet/pull`, POST)).status).toBe(200);
    expect(fs.readFileSync(tabletCopy).equals(mine)).toBe(true);
  });

  test('pull refuses a non-PDF', async ({ page }, info) => {
    const { sub, tabletCopy, saved, marks } = await setup(page, info);
    expect((await fetch(`${sub}/tablet/push`, POST)).status).toBe(200);
    saved(`Download/ex1-${SUB_ID}.pdf`, 'not a pdf', 60);
    const res = await fetch(`${sub}/tablet/pull`, POST);
    expect(res.status).toBe(400);
    expect(await errorOf(res)).toBe('הקובץ מהטאבלט אינו PDF תקין');
    expect(fs.existsSync(tabletCopy)).toBe(false);
    expect(fs.readdirSync(path.dirname(tabletCopy)).filter((f) => f.endsWith('.tmp'))).toEqual([]);
    expect(marks().tablet?.pulledAt).toBeUndefined();
  });

  test('delete tablet copy → layer main', async ({ page }, info) => {
    const { sub, tabletCopy, saved, marks, doc } = await setup(page, info);
    expect((await fetch(`${sub}/tablet/push`, POST)).status).toBe(200);
    saved(`Documents/Grading/ex1-${SUB_ID} (1).pdf`, await textPdf(page, '<p>handwritten</p>'), 60);
    expect((await fetch(`${sub}/tablet/pull`, POST)).status).toBe(200);
    expect((await doc()).layer).toBe('tablet');
    const res = await fetch(`${sub}/tablet`, { method: 'DELETE', headers: { 'X-Grader': '1' } });
    expect(res.status).toBe(200);
    expect(fs.existsSync(tabletCopy)).toBe(false);
    expect((await doc()).layer).toBe('main');
    expect(marks().tablet).toEqual({ pushedAt: expect.any(String) });
  });

  test('a broken main.pdf is not sent', async ({ page }, info) => {
    const { main, sdcard, sub } = await setup(page, info);
    fs.writeFileSync(main, 'not a pdf');
    const res = await fetch(`${sub}/tablet/push`, POST);
    expect(res.status).toBe(404);
    expect(await errorOf(res)).toBe('אין קובץ PDF להגשה זו');
    expect(fs.existsSync(path.join(sdcard, 'Documents/Grading', `ex1-${SUB_ID}.pdf`))).toBe(false);
  });

  test('remoteName refuses unsafe ids', () => {
    expect(remoteName('ex1', SUB_ID)).toBe(`ex1-${SUB_ID}`);
    expect(remoteName('ex1', 'm1234')).toBe('ex1-m1234');
    expect(() => remoteName('ex1', '1; rm')).toThrow();
    expect(() => remoteName('ex1', '123456 *')).toThrow();
    expect(() => remoteName('ex1;x', SUB_ID)).toThrow();
  });

  test('the document view sends, pulls and switches layers', async ({ page }, info) => {
    const { server, saved } = await setup(page, info);
    // textPdf uses the page: made before the app is opened in it.
    const handwritten = await textPdf(page, '<p>handwritten</p>');
    await page.goto(`${server.url}/#/ex/ex1/grades/${SUB_ID}/doc`);
    const view = page.locator('.doc-view');
    await expect(view.locator('.doc-page')).toHaveCount(2);
    await expect(view.locator('[data-k="tablet-push"]')).toHaveAttribute('title', /SM P613/, { timeout: 30_000 });
    await expect(view.locator('[data-k="layer-tablet"]')).toBeHidden();
    await view.locator('[data-k="tablet-push"]').click();
    // Each fake adb call is a new Node process: slow under a full test run.
    const slow = { timeout: 30_000 };
    await expect(page.locator('#toast')).toContainText('Samsung Notes', slow);
    saved(`Documents/Grading/ex1-${SUB_ID} (1).pdf`, handwritten, 60);
    await view.locator('[data-k="tablet-pull"]').click();
    await expect(view.locator('[data-k="layer-tablet"]')).toHaveAttribute('aria-pressed', 'true', slow);
    await expect(view.locator('.doc-page')).toHaveCount(1);
    await expect.poll(() => view.locator('.doc-page img').first().evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(0);
    await view.locator('[data-k="layer-main"]').click();
    await expect(view.locator('.doc-page')).toHaveCount(2);
    page.once('dialog', (d) => void d.accept());
    await view.locator('[data-k="tablet-drop"]').click();
    await expect(view.locator('[data-k="layer-tablet"]')).toBeHidden(slow);
  });
  test("the CA is pushed to the tablet's Download folder", async ({ page }, info) => {
    const { root, sdcard, server } = await setup(page, info, 'one', undefined, ['--https']);
    const res = await fetch(`${server.url}/api/tablet/ca`, POST);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ path: '/sdcard/Download/sql-checker-ca.crt' });
    expect(fs.readFileSync(path.join(sdcard, 'Download/sql-checker-ca.crt')).equals(fs.readFileSync(path.join(root, '.cache/tls/ca.crt')))).toBe(true);
  });

  test('pushing the CA without a tablet is refused', async ({ page }, info) => {
    const { server } = await setup(page, info, 'none', undefined, ['--https']);
    expect((await fetch(`${server.url}/api/tablet/ca`, POST)).status).toBe(409);
  });
});
