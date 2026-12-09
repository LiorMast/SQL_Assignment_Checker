import { expect, test, type Page } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import type { GradeEdits } from '../grader/apply-edits';
import type { Focus } from './shared/focus';
import { addSubmission, makeDataRoot, SUB_ID } from './test-fixtures';
import { startTestServer, type TestServer } from './test-server';

const GROUP_B = 'B';

/** Opens an event stream in the page; the messages collect in window.__events. */
const listen = (page: Page) =>
  page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        const w = window as unknown as { __events: unknown[] };
        w.__events = [];
        const es = new EventSource('/api/events');
        es.onmessage = (m) => w.__events.push(JSON.parse(m.data as string));
        es.onopen = () => resolve();
      }),
  );
const events = (page: Page) => page.evaluate(() => (window as unknown as { __events: { type: string }[] }).__events.filter((e) => e.type === 'focus'));

const putFocus = (url: string, body: unknown, grader = true) =>
  fetch(`${url}/api/focus`, { method: 'PUT', headers: { 'Content-Type': 'application/json', ...(grader ? { 'X-Grader': '1' } : {}) }, body: JSON.stringify(body) });
const getFocus = async (url: string) => ((await (await fetch(`${url}/api/focus`)).json()) as { focus: Focus | null }).focus;

/** Counts the page's PUT /api/focus requests. */
function countPuts(page: Page): () => number {
  let n = 0;
  page.on('request', (r) => {
    if (r.method() === 'PUT' && new URL(r.url()).pathname === '/api/focus') n++;
  });
  return () => n;
}

test.describe('focus: the group open on the PC', () => {
  const servers: TestServer[] = [];
  test.afterEach(async () => {
    await Promise.all(servers.splice(0).map((s) => s.stop()));
  });
  const start = async (dir: string) => {
    const root = makeDataRoot(dir);
    addSubmission(root, '234567', GROUP_B);
    const s = await startTestServer(root);
    servers.push(s);
    return s;
  };
  const item = (page: Page, name: string) => page.locator('.item').filter({ has: page.locator('.name', { hasText: name }) });

  test('PUT /api/focus sets the focus and broadcasts it', async ({ page }, info) => {
    const s = await start(info.outputPath('data'));
    await page.goto(`${s.url}/#/`);
    await listen(page);
    expect(await getFocus(s.url)).toBeNull();
    const res = await putFocus(s.url, { exercise: 'ex1', group: SUB_ID });
    expect(res.status).toBe(200);
    expect((await getFocus(s.url))?.group).toBe(SUB_ID);
    await expect.poll(() => events(page)).toEqual([{ type: 'focus', exercise: 'ex1', group: SUB_ID }]);
  });

  test('PUT /api/focus refuses an unknown group or exercise, and a request without X-Grader', async ({ page }, info) => {
    const s = await start(info.outputPath('data'));
    await page.goto(`${s.url}/#/`);
    await listen(page);
    expect((await putFocus(s.url, { exercise: 'ex1', group: 'nope' })).status).toBe(404);
    expect((await putFocus(s.url, { exercise: 'ex9', group: SUB_ID })).status).toBe(404);
    expect((await putFocus(s.url, { exercise: 'ex1', group: SUB_ID }, false)).status).toBe(403);
    expect(await getFocus(s.url)).toBeNull();
    await page.waitForTimeout(300);
    expect(await events(page)).toEqual([]);
  });

  test('opening a group on the PC announces it, once for quick steps', async ({ page }, info) => {
    const s = await start(info.outputPath('data'));
    const puts = countPuts(page);
    await page.goto(`${s.url}/#/ex/ex1/grades`);
    // The tab opens in the document view, which announces the group it shows.
    await expect(page.locator('.doc-view')).toBeVisible();
    await expect.poll(() => getFocus(s.url).then((f) => f?.group)).toBeTruthy();
    await page.locator('#view-toggle').click();
    await expect(item(page, GROUP_B)).toBeVisible();
    await page.waitForTimeout(600);
    const before = puts();
    // Both rows in one task, so they are quick steps however loaded the machine is.
    await page.evaluate((names) => {
      for (const name of names) {
        const row = [...document.querySelectorAll('.item')].find((i) => i.querySelector('.name')?.textContent?.includes(name));
        row?.querySelector<HTMLElement>('.head')?.click();
      }
    }, [SUB_ID, GROUP_B]);
    await page.waitForTimeout(600);
    expect(puts() - before).toBe(1);
    expect((await getFocus(s.url))?.group).toBe(GROUP_B);

    // The document view announces the group it shows, and the one next/prev moves to.
    await page.locator('#view-toggle').click();
    await expect(page.locator('.doc-view')).toBeVisible();
    await page.locator('[data-k="doc-next"]:enabled, [data-k="doc-prev"]:enabled').first().click();
    await expect.poll(() => getFocus(s.url).then((f) => f?.group)).toBe(SUB_ID);
  });

  test('the app does not announce', async ({ page }, info) => {
    const s = await start(info.outputPath('data'));
    const puts = countPuts(page);
    await page.goto(`${s.url}/?app=1#/ex/ex1/grades`);
    await expect(page.locator('.doc-view')).toBeVisible();
    await page.locator('#view-toggle').click();
    await item(page, SUB_ID).locator('.head').click();
    await page.waitForTimeout(600);
    expect(puts()).toBe(0);
    expect(await getFocus(s.url)).toBeNull();
  });
});

test.describe('the tablet app follows the PC', () => {
  const servers: TestServer[] = [];
  test.afterEach(async () => {
    await Promise.all(servers.splice(0).map((s) => s.stop()));
  });
  const start = async (dir: string, args: string[] = []) => {
    const root = makeDataRoot(dir);
    addSubmission(root, '234567', GROUP_B);
    const s = await startTestServer(root, {}, args);
    servers.push(s);
    return { s, root };
  };
  const item = (page: Page, name: string) => page.locator('.item').filter({ has: page.locator('.name', { hasText: name }) });
  const docOf = (name: string) => new RegExp(`#/ex/ex1/grades/${name}/doc$`);
  /** The app (?app=1) on SUB_ID's document view, its page loaded. */
  const openApp = async (page: Page, base: string) => {
    await page.goto(`${base}/?app=1#/ex/ex1/grades/${SUB_ID}/doc`);
    await expect(page.locator('.doc-view .doc-page')).toHaveCount(1);
  };
  /** Pointer events of `type` at fractions of page 1, on whatever is under each point. */
  const fire = (page: Page, type: string, pointerType: string, points: [number, number][]) =>
    page.evaluate(
      ({ type, pointerType, points }) => {
        const r = document.querySelector('.doc-view .doc-page[data-page="1"]')!.getBoundingClientRect();
        for (const [fx, fy] of points) {
          const x = r.left + r.width * fx;
          const y = r.top + r.height * fy;
          (document.elementFromPoint(x, y) ?? document.body).dispatchEvent(
            new PointerEvent(type, { bubbles: true, cancelable: true, pointerId: 7, pointerType, isPrimary: true, clientX: x, clientY: y, pressure: 0.6, buttons: type === 'pointerup' ? 0 : 1 }),
          );
        }
      },
      { type, pointerType, points },
    );
  const marksOf = (root: string, id: string): { kind: string }[] => {
    try {
      return (JSON.parse(fs.readFileSync(path.join(root, 'manual-submissions/ex1/annotations', `${id}.json`), 'utf8')) as { marks: { kind: string }[] }).marks;
    } catch {
      return [];
    }
  };

  test('the app follows the PC to another group', async ({ page, browser }, info) => {
    const { s } = await start(info.outputPath('data'), ['--https']);
    const appContext = await browser.newContext({ ignoreHTTPSErrors: true });
    try {
      const app = await appContext.newPage();
      await openApp(app, s.httpsUrl!);
      await page.goto(`${s.url}/#/ex/ex1/grades`);
      // From the PC's groups pane, without leaving the pages.
      await page.locator('[data-k="side-groups"]').click();
      await page.locator(`[data-k="groups-${GROUP_B}"] [data-k="groups-open"]`).click();
      await expect(app).toHaveURL(docOf(GROUP_B));
      await expect(app.locator('.doc-view .doc-title .name')).toHaveText(GROUP_B);
    } finally {
      await appContext.close();
    }
  });

  test('a focus during a pen stroke waits for the stroke to end', async ({ page }, info) => {
    const { s, root } = await start(info.outputPath('data'));
    await openApp(page, s.url);
    await page.locator('[data-k="tool-pen"]').click();
    await fire(page, 'pointerdown', 'pen', [[0.2, 0.2]]);
    await fire(page, 'pointermove', 'pen', [[0.3, 0.3], [0.4, 0.4], [0.5, 0.5]]);
    expect((await putFocus(s.url, { exercise: 'ex1', group: GROUP_B })).status).toBe(200);
    await page.waitForTimeout(500);
    await expect(page).toHaveURL(docOf(SUB_ID));
    await fire(page, 'pointerup', 'pen', [[0.5, 0.5]]);
    await expect(page).toHaveURL(docOf(GROUP_B));
    await expect.poll(() => marksOf(root, SUB_ID).filter((m) => m.kind === 'ink').length).toBe(1);
  });

  test('a focus while typing a note waits until the field is left, and the note is kept', async ({ page }, info) => {
    const { s, root } = await start(info.outputPath('data'));
    await openApp(page, s.url);
    const note = page.locator('.doc-side [data-k="note"]');
    await note.fill('הערה');
    await putFocus(s.url, { exercise: 'ex1', group: GROUP_B });
    await page.waitForTimeout(500);
    await expect(page).toHaveURL(docOf(SUB_ID));
    await note.press('Enter');
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await expect(page).toHaveURL(docOf(GROUP_B));
    await expect
      .poll(() => {
        try {
          return (JSON.parse(fs.readFileSync(path.join(root, 'manual-submissions/ex1/grade-edits.json'), 'utf8')) as GradeEdits).groups?.[SUB_ID]?.notes;
        } catch {
          return undefined;
        }
      })
      .toEqual(['הערה']);
  });

  test('in the list, a focus while typing a note waits until the field is left', async ({ page }, info) => {
    const { s, root } = await start(info.outputPath('data'));
    await page.goto(`${s.url}/?app=1#/ex/ex1/grades/${SUB_ID}`);
    const note = item(page, SUB_ID).locator('[data-k="note"]');
    await note.fill('הערה');
    await putFocus(s.url, { exercise: 'ex1', group: GROUP_B });
    await page.waitForTimeout(500);
    await expect(page).toHaveURL(new RegExp(`#/ex/ex1/grades/${SUB_ID}$`));
    await expect(note).toBeFocused();
    await note.press('Enter');
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await expect(page).toHaveURL(docOf(GROUP_B));
    await expect
      .poll(() => {
        try {
          return (JSON.parse(fs.readFileSync(path.join(root, 'manual-submissions/ex1/grade-edits.json'), 'utf8')) as GradeEdits).groups?.[SUB_ID]?.notes;
        } catch {
          return undefined;
        }
      })
      .toEqual(['הערה']);
  });

  test('a focus closes the comment picker', async ({ page }, info) => {
    const { s } = await start(info.outputPath('data'));
    await openApp(page, s.url);
    const box = (await page.locator('.doc-view .doc-page[data-page="1"]').boundingBox())!;
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
    await expect(page.locator('.picker')).toHaveCount(1);
    await putFocus(s.url, { exercise: 'ex1', group: GROUP_B });
    await expect(page).toHaveURL(docOf(GROUP_B));
    await expect(page.locator('.picker')).toHaveCount(0);
  });

  test('with following off nothing moves; turning it on catches up', async ({ page }, info) => {
    const { s } = await start(info.outputPath('data'));
    await openApp(page, s.url);
    const toggle = page.locator('[data-k="follow-pc"]');
    await expect(toggle).toHaveAttribute('aria-pressed', 'true');
    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-pressed', 'false');
    await putFocus(s.url, { exercise: 'ex1', group: GROUP_B });
    await page.waitForTimeout(500);
    await expect(page).toHaveURL(docOf(SUB_ID));
    await toggle.click();
    await expect(page).toHaveURL(docOf(GROUP_B));
  });

  test('coming back to the app catches up on a missed focus', async ({ page }, info) => {
    const { s } = await start(info.outputPath('data'));
    await page.route('**/api/events', (r) => r.abort());
    await openApp(page, s.url);
    await putFocus(s.url, { exercise: 'ex1', group: GROUP_B });
    await page.waitForTimeout(300);
    await expect(page).toHaveURL(docOf(SUB_ID));
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await expect(page).toHaveURL(docOf(GROUP_B));
  });

  test('the PC never follows', async ({ page }, info) => {
    const { s } = await start(info.outputPath('data'));
    await page.goto(`${s.url}/#/ex/ex1/grades/${SUB_ID}/doc`);
    await expect(page.locator('.doc-view .doc-page')).toHaveCount(1);
    await page.waitForTimeout(400); // the PC's own announcement of SUB_ID is sent
    await putFocus(s.url, { exercise: 'ex1', group: GROUP_B });
    await page.waitForTimeout(600);
    await expect(page).toHaveURL(docOf(SUB_ID));
    expect(await page.locator('[data-k="follow-pc"]').count()).toBe(0);
  });

  test("#/tablet opens the PC's group, or the first group's document view without one", async ({ page, context }, info) => {
    const { s } = await start(info.outputPath('data'));
    await page.goto(`${s.url}/?app=1#/tablet`);
    await expect(page).toHaveURL(/#\/ex\/ex1\/grades\/[^/]+\/doc$/);
    await putFocus(s.url, { exercise: 'ex1', group: GROUP_B });
    const second = await context.newPage();
    await second.goto(`${s.url}/?app=1#/tablet`);
    await expect(second).toHaveURL(docOf(GROUP_B));
  });
});
