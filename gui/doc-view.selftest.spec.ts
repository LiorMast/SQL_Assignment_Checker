import { expect, test, type Page, type TestInfo } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { C } from '../exercises/ex1/comments';
import type { GradeEdits } from '../grader/apply-edits';
import type { StudentResult, Submission } from '../grader/types';
import type { MarksFile } from './shared/doc';
import { ex1Results, makeDataRoot, SUB_ID, textPdf } from './test-fixtures';
import { startTestServer, type TestServer } from './test-server';

const OTHER = '234561';
const no = (key: keyof typeof C) => C[key].no;
const PAGES = '<p>CREATE TABLE Driver (id int)</p><p>CREATE TABLE Trip (tripID int)</p><div style="break-after: page"></div><p>page two</p>';

const readJson = <T>(file: string): T | undefined => {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8')) as T;
  } catch {
    return undefined;
  }
};

test.describe('document view', () => {
  const servers: TestServer[] = [];
  test.afterEach(async () => {
    await Promise.all(servers.splice(0).map((s) => s.stop()));
  });

  /** A data root with the fixture's group (2-page PDF, two pending suggestions, one automatic flag) and a plain second group. */
  async function setup(page: Page, info: TestInfo, mine: StudentResult[] = ex1Results()) {
    const root = makeDataRoot(info.outputPath('data'));
    fs.writeFileSync(path.join(root, '.work/ex1', SUB_ID, 'main.pdf'), await textPdf(page, PAGES));
    const results: StudentResult[] = [...mine, { id: OTHER, graded: true, flags: [], review: [] }];
    fs.writeFileSync(path.join(root, 'results/ex1/results.json'), JSON.stringify(results, null, 2));
    const server = await startTestServer(root);
    servers.push(server);
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(String(e)));
    const edits = () => readJson<GradeEdits>(path.join(root, 'manual-submissions/ex1/grade-edits.json'));
    const marks = () => readJson<MarksFile>(path.join(root, 'manual-submissions/ex1/annotations', `${SUB_ID}.json`));
    return { root, server, errors, edits, marks };
  }
  const item = (page: Page, name: string) => page.locator('.item').filter({ has: page.locator('.name', { hasText: name }) });
  const docView = (page: Page) => page.locator('.doc-view');

  /** Opens the document view of SUB_ID with its pages loaded. */
  async function openDoc(page: Page, server: TestServer): Promise<void> {
    await page.goto(`${server.url}/#/ex/ex1/grades/${SUB_ID}/doc`);
    await expect(docView(page).locator('.doc-page')).toHaveCount(2);
  }
  /** Points on a page (fractions of it) in the window's coordinates, after scrolling the pages so that they show. */
  async function onPage(page: Page, n: number, points: [number, number][]): Promise<{ x: number; y: number }[]> {
    return page.evaluate(
      ({ n, points }) => {
        const pages = document.querySelector('.doc-view .doc-pages')!;
        const node = document.querySelector(`.doc-view .doc-page[data-page="${n}"]`)!;
        const r = node.getBoundingClientRect();
        const c = pages.getBoundingClientRect();
        const mid = r.top + (r.height * points.reduce((sum, p) => sum + p[1], 0)) / points.length;
        pages.scrollTop += mid - (c.top + c.height / 2);
        const s = node.getBoundingClientRect();
        return points.map(([x, y]) => ({ x: s.left + s.width * x, y: s.top + s.height * y }));
      },
      { n, points },
    );
  }
  const at = async (page: Page, n: number, x: number, y: number) => (await onPage(page, n, [[x, y]]))[0];
  /** Dispatches pointer events (pen, touch or mouse) along `points`, on whatever is under each point. */
  async function stroke(page: Page, pointerType: 'pen' | 'touch' | 'mouse', points: { x: number; y: number }[], opts: { buttons?: number; up?: boolean } = {}) {
    await page.evaluate(
      ({ pointerType, points, buttons, up }) => {
        const fire = (type: string, p: { x: number; y: number }) => {
          const target = document.elementFromPoint(p.x, p.y) ?? document.body;
          target.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, composed: true, pointerId: 7, pointerType, isPrimary: true, clientX: p.x, clientY: p.y, pressure: type === 'pointerup' ? 0 : 0.6, buttons: type === 'pointerup' ? 0 : buttons }));
        };
        fire('pointerdown', points[0]);
        for (const p of points.slice(1)) fire('pointermove', p);
        if (up) fire('pointerup', points[points.length - 1]);
      },
      { pointerType, points, buttons: opts.buttons ?? 1, up: opts.up ?? true },
    );
  }
  const tool = (page: Page, name: 'pin' | 'box' | 'pen' | 'eraser') => page.locator(`[data-k="tool-${name}"]`).click();
  const line = async (page: Page, n: number, from: [number, number], to: [number, number], steps = 8) => {
    const [a, b] = await onPage(page, n, [from, to]);
    return Array.from({ length: steps + 1 }, (_, i) => ({ x: a.x + ((b.x - a.x) * i) / steps, y: a.y + ((b.y - a.y) * i) / steps }));
  };

  test('open from the group, pages and pins show', async ({ page }, info) => {
    const { server, errors } = await setup(page, info);
    await page.goto(`${server.url}/#/ex/ex1/grades/${SUB_ID}`);
    await item(page, SUB_ID).locator('[data-k="open-doc"]').click();
    await expect(page).toHaveURL(new RegExp(`#/ex/ex1/grades/${SUB_ID}/doc$`));
    await expect(page.locator('#list')).toBeHidden();
    await expect(docView(page).locator('.doc-page')).toHaveCount(2);
    await expect.poll(() => docView(page).locator('.doc-page img').first().evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(0);
    await expect(docView(page).locator('.pin.pending')).toHaveCount(2);
    await expect(docView(page).locator(`.pin[data-no="${no('DDL_ERRORS')}"]:not(.pending)`)).toHaveCount(1);
    // The group's panel sits beside the pages.
    await expect(docView(page).locator('.doc-side [data-k="grade"]')).toBeVisible();
    await expect(docView(page).locator('.doc-side [data-k="open-doc"]')).toHaveCount(0);
    expect(errors).toEqual([]);
  });

  test('accept a pending AI pin from its card', async ({ page }, info) => {
    const { server, edits } = await setup(page, info);
    await page.goto(`${server.url}/#/ex/ex1/grades/${SUB_ID}/doc`);
    const pin = docView(page).locator(`.pin[data-no="${no('ERD_ISA')}"]`);
    await expect(pin).toHaveClass(/pending/);
    await pin.click();
    const card = page.locator('.pin-card');
    await expect(card).toContainText(C.ERD_ISA.text);
    await expect(card).toContainText('ISA arrow missing');
    await card.locator('[data-k="pin-accept"]').click();
    await expect.poll(() => edits()?.groups?.[SUB_ID]?.suggestions?.[no('ERD_ISA')]).toBe('accepted');
    await expect(pin).not.toHaveClass(/pending/);
    // An approved AI pin is written in red, as a comment from the bank is.
    await expect(pin).toHaveClass(/written/);
    await expect(pin).toHaveText(C.ERD_ISA.text);
    // The panel shows it as a comment now.
    await expect(docView(page).locator(`.doc-side [data-k="pts-${no('ERD_ISA')}"]`)).toBeVisible();
  });

  test('each item of a suggestion with several is approved or rejected from its pin', async ({ page }, info) => {
    const entity = no('ERD_MISSING_ENTITY');
    const results = ex1Results();
    const place = (x: number, y: number, detail: string) => ({ page: 1, x, y, detail });
    Object.assign(results[0].suggestions![0], { points: 8, places: [place(0.3, 0.3, 'חסרה הישות א'), place(0.7, 0.7, 'חסרה הישות ב')] });
    const { server, edits, errors } = await setup(page, info, results);
    await openDoc(page, server);
    const pins = docView(page).locator(`.pin[data-no="${entity}"]`);
    await expect(pins).toHaveCount(2);
    const card = page.locator('.pin-card');

    await pins.first().click();
    await expect(card.locator('[data-k="pin-accept"]')).toHaveText('אישור הכל');
    await card.locator(`[data-k^="item-accept-${entity}-"]`).click();
    await expect(card).toHaveCount(0);
    // Still pending as a whole: one pin is approved (written in red), the other waits.
    await expect(docView(page).locator(`.pin.pending[data-no="${entity}"]`)).toHaveCount(1);
    await expect(docView(page).locator(`.pin.written[data-no="${entity}"]`)).toHaveText(C.ERD_MISSING_ENTITY.text);
    await expect(pins).toHaveCount(2);

    await docView(page).locator(`.pin.pending[data-no="${entity}"]`).click();
    await card.locator(`[data-k^="item-reject-${entity}-"]`).click();
    await expect.poll(() => edits()?.groups?.[SUB_ID]?.suggestions?.[entity]).toBe('accepted');
    expect(Object.values(edits()!.groups![SUB_ID].suggestionItems![entity]).sort()).toEqual(['accepted', 'rejected']);
    // The rejected item's pin is gone; the comment counts the one item kept, and names it.
    await expect(pins).toHaveCount(1);
    await expect(pins).not.toHaveClass(/pending/);
    await expect(docView(page).locator(`.doc-side [data-k="pts-${entity}"]`)).toHaveValue('4');
    // The kept pin's card can undo its item: the suggestion is pending again.
    await pins.click();
    await card.locator(`[data-k^="item-undo-${entity}-"]`).click();
    await expect.poll(() => edits()?.groups?.[SUB_ID]?.suggestions?.[entity]).toBeUndefined();
    await expect(docView(page).locator(`.doc-side [data-k="pts-${entity}"]`)).toHaveCount(0);
    expect(errors).toEqual([]);
  });

  test("the suggestions list decides a suggestion's items one by one", async ({ page }, info) => {
    const entity = no('ERD_MISSING_ENTITY');
    const results = ex1Results();
    const place = (x: number, y: number, detail: string) => ({ page: 1, x, y, detail });
    Object.assign(results[0].suggestions![0], { points: 8, places: [place(0.3, 0.3, 'חסרה הישות א'), place(0.7, 0.7, 'חסרה הישות ב')] });
    const { server, edits } = await setup(page, info, results);
    await openDoc(page, server);
    const side = docView(page).locator('.doc-side');
    await expect(side.locator(`[data-k="sug-item-${entity}-0"]`)).toContainText('חסרה הישות א');
    await side.locator(`[data-k="item-reject-${entity}-0"]`).click();
    await expect(side.locator(`[data-k="sug-item-${entity}-0"]`)).toHaveClass(/rejected/);
    await side.locator(`[data-k="item-accept-${entity}-1"]`).click();
    await expect.poll(() => edits()?.groups?.[SUB_ID]?.suggestionItems?.[entity]).toEqual({ 0: 'rejected', 1: 'accepted' });
    await expect(side.locator(`[data-k="pts-${entity}"]`)).toHaveValue('4');
  });

  test('reject hides the pin', async ({ page }, info) => {
    const { server, edits } = await setup(page, info);
    await page.goto(`${server.url}/#/ex/ex1/grades/${SUB_ID}/doc`);
    await docView(page).locator(`.pin[data-no="${no('ERD_MISSING_ENTITY')}"]`).click();
    await page.locator('.pin-card [data-k="pin-reject"]').click();
    await expect.poll(() => edits()?.groups?.[SUB_ID]?.suggestions?.[no('ERD_MISSING_ENTITY')]).toBe('rejected');
    await expect(docView(page).locator(`.pin[data-no="${no('ERD_MISSING_ENTITY')}"]`)).toHaveCount(0);
  });

  test('the grades tab opens in the document view, on the first group; the list is one click away', async ({ page }, info) => {
    const { server, errors } = await setup(page, info);
    await page.goto(`${server.url}/#/ex/ex1/grades`);
    await expect(page).toHaveURL(new RegExp(`#/ex/ex1/grades/${SUB_ID}/doc$`));
    await expect(docView(page).locator('.doc-page')).toHaveCount(2);
    await page.locator('#view-toggle').click();
    await expect(page.locator('#list')).toBeVisible();
    await expect(docView(page)).toBeHidden();
    // A link to a group's row still opens the list.
    await page.goto(`${server.url}/#/ex/ex1/grades/${OTHER}`);
    await page.reload();
    await expect(item(page, OTHER)).toHaveClass(/open/);
    expect(errors).toEqual([]);
  });

  test("the exercise's tabs stay on the PC in the document view; the tablet app hides them", async ({ page }, info) => {
    const { server } = await setup(page, info);
    await openDoc(page, server);
    await expect(page.locator('main > .tabs')).toBeVisible();
    await expect(page.locator('.topbar')).toBeHidden();
    await page.locator('main > .tabs .tab', { hasText: 'דוחות' }).click();
    await expect(page).toHaveURL(/#\/ex\/ex1\/reports$/);
    await page.goto(`${server.url}/?app=1#/ex/ex1/grades/${SUB_ID}/doc`);
    await expect(docView(page).locator('.doc-page')).toHaveCount(2);
    await expect(page.locator('main > .tabs')).toBeHidden();
  });

  test('prev/next follow the list filter; the filter survives', async ({ page }, info) => {
    const { server } = await setup(page, info);
    await page.goto(`${server.url}/#/ex/ex1/grades/${OTHER}`);
    await page.locator('#filters [data-filter="ai"]').click();
    await expect(page.locator('.item')).toHaveCount(1);
    await page.locator('#view-toggle').click();
    await expect(page).toHaveURL(new RegExp(`#/ex/ex1/grades/${SUB_ID}/doc$`));
    await expect(page.locator('[data-k="doc-next"]')).toBeDisabled();
    await page.locator('[data-k="doc-back"]').click();
    await expect(page.locator('#filters [data-filter="ai"]')).toHaveAttribute('aria-pressed', 'true');
    await expect(page.locator('.item')).toHaveCount(1);

    await page.locator('#filters [data-filter="all"]').click();
    await page.locator('#view-toggle').click();
    await page.locator('[data-k="doc-next"]').click();
    await expect(page).toHaveURL(new RegExp(`#/ex/ex1/grades/${OTHER}/doc$`));
    await page.locator('[data-k="doc-prev"]').click();
    await expect(page).toHaveURL(new RegExp(`#/ex/ex1/grades/${SUB_ID}/doc$`));
  });

  test('deep link opens the document view', async ({ page }, info) => {
    const { server } = await setup(page, info);
    await page.goto(`${server.url}/#/ex/ex1/grades/${SUB_ID}/doc`);
    await expect(docView(page)).toBeVisible();
    await expect(docView(page).locator('.doc-page')).toHaveCount(2);
    await expect(docView(page).locator('.doc-title')).toContainText(SUB_ID);
  });

  test('a group without main.pdf', async ({ page }, info) => {
    const { root, server } = await setup(page, info);
    fs.rmSync(path.join(root, '.work/ex1', SUB_ID, 'main.pdf'));
    await page.goto(`${server.url}/#/ex/ex1/grades/${SUB_ID}/doc`);
    await expect(docView(page).getByText('אין קובץ PDF להגשה זו')).toBeVisible();
    await expect(docView(page).locator('.doc-side [data-k="grade"]')).toBeVisible();
    await expect(page.locator('[data-k="doc-next"]')).toBeEnabled();
  });

  test('check & next moves to the next group in the document view', async ({ page }, info) => {
    const { server, edits } = await setup(page, info);
    await page.goto(`${server.url}/#/ex/ex1/grades/${SUB_ID}/doc`);
    await docView(page).locator('.doc-side [data-k="check-next"]').click();
    await expect(page).toHaveURL(new RegExp(`#/ex/ex1/grades/${OTHER}/doc$`));
    await expect.poll(() => edits()?.groups?.[SUB_ID]?.checked).toBe(true);
  });
  test("the toolbar's grade field sets a grade by hand, and emptied follows the deductions again", async ({ page }, info) => {
    const { server, edits, errors } = await setup(page, info);
    await openDoc(page, server);
    const field = docView(page).locator('.doc-toolbar [data-k="bar-grade"]');
    const computed = Number(await field.getAttribute('placeholder'));
    await field.fill('77');
    await field.press('Enter');
    await expect.poll(() => edits()?.groups?.[SUB_ID]?.adjust).toBe(77 - computed);
    await expect(field).toHaveValue('77');
    await expect(field).toHaveClass(/manual/);
    await expect(docView(page).locator('.doc-side [data-k="grade"]')).toHaveValue('77');
    await field.fill('');
    await field.press('Enter');
    await expect.poll(() => edits()?.groups?.[SUB_ID]?.adjust).toBeUndefined();
    await expect(field).not.toHaveClass(/manual/);
    expect(errors).toEqual([]);
  });

  test("the toolbar's grade arrows step the grade by one point, and back on the computed grade follow the deductions", async ({ page }, info) => {
    const { server, edits, errors } = await setup(page, info);
    await openDoc(page, server);
    const field = docView(page).locator('.doc-toolbar [data-k="bar-grade"]');
    const up = docView(page).locator('.doc-toolbar [data-k="bar-grade-up"]');
    const down = docView(page).locator('.doc-toolbar [data-k="bar-grade-down"]');
    const computed = Number(await field.getAttribute('placeholder'));
    await down.click();
    await expect.poll(() => edits()?.groups?.[SUB_ID]?.adjust).toBe(-1);
    await expect(field).toHaveValue(String(computed - 1));
    await expect(field).toHaveClass(/manual/);
    await down.click();
    await expect.poll(() => edits()?.groups?.[SUB_ID]?.adjust).toBe(-2);
    await up.click();
    await up.click();
    await expect.poll(() => edits()?.groups?.[SUB_ID]?.adjust).toBeUndefined();
    await expect(field).not.toHaveClass(/manual/);
    await field.fill('100');
    await field.press('Enter');
    await expect.poll(() => edits()?.groups?.[SUB_ID]?.adjust).toBe(100 - computed);
    await up.click();
    await expect(field).toHaveValue('100');
    expect(errors).toEqual([]);
  });

  test("the toolbar's box marks the shown group as checked, and unmarks it", async ({ page }, info) => {
    const { server, edits, errors } = await setup(page, info);
    await openDoc(page, server);
    const check = docView(page).locator('.doc-toolbar [data-k="bar-check"]');
    await expect(check).toHaveAttribute('aria-pressed', 'false');
    await check.click();
    await expect.poll(() => edits()?.groups?.[SUB_ID]?.checked).toBe(true);
    await expect(check).toHaveAttribute('aria-pressed', 'true');
    await expect(docView(page).locator('.doc-side [data-k="check-next"]')).toHaveCount(0);
    // The shown group stays.
    await expect(page).toHaveURL(new RegExp(`#/ex/ex1/grades/${SUB_ID}/doc$`));
    await check.click();
    await expect.poll(() => edits()?.groups?.[SUB_ID]?.checked ?? false).toBe(false);
    await expect(check).toHaveAttribute('aria-pressed', 'false');
    expect(errors).toEqual([]);
  });

  test('pin from the table adds the comment and the location', async ({ page }, info) => {
    const { server, edits, marks } = await setup(page, info);
    await openDoc(page, server);
    await tool(page, 'pin');
    const p = await at(page, 1, 0.5, 0.6);
    await page.mouse.click(p.x, p.y);
    const picker = page.locator('.picker');
    await picker.locator('[data-k="pick-search"]').fill(String(no('MISSING_FK')));
    await picker.locator(`[data-k="pick-${no('MISSING_FK')}"]`).click();
    await expect(picker).toHaveCount(0);
    await expect(docView(page).locator(`.doc-side [data-k="pts-${no('MISSING_FK')}"]`)).toBeVisible();
    await expect(docView(page).locator(`.pin[data-no="${no('MISSING_FK')}"]`)).toHaveCount(1);
    await expect.poll(() => marks()?.marks.filter((m) => m.kind === 'pin' && m.no === no('MISSING_FK')).length).toBe(1);
    const pin = marks()!.marks[0] as { page: number; x: number; y: number };
    expect(pin.page).toBe(1);
    expect(pin.x).toBeCloseTo(0.5, 2);
    expect(pin.y).toBeCloseTo(0.6, 2);
    await expect.poll(() => edits()?.groups?.[SUB_ID]?.flags?.[no('MISSING_FK')]).toEqual({});
  });

  test('undo mark removes the pin and the flag it added', async ({ page }, info) => {
    const { server, edits, marks } = await setup(page, info);
    await openDoc(page, server);
    await tool(page, 'pin');
    const p = await at(page, 1, 0.4, 0.5);
    await page.mouse.click(p.x, p.y);
    await page.locator('[data-k="pick-search"]').fill(String(no('MISSING_FK')));
    await page.locator(`[data-k="pick-${no('MISSING_FK')}"]`).click();
    await expect.poll(() => marks()?.marks.length).toBe(1);
    await expect.poll(() => edits()?.groups?.[SUB_ID]?.flags?.[no('MISSING_FK')]).toEqual({});
    await page.locator('[data-k="mark-undo"]').click();
    await expect.poll(() => marks()?.marks.length).toBe(0);
    await expect.poll(() => edits()?.groups?.[SUB_ID]?.flags?.[no('MISSING_FK')]).toBeUndefined();
    await expect(docView(page).locator(`.pin[data-no="${no('MISSING_FK')}"]`)).toHaveCount(0);
    await expect(page.locator('[data-k="mark-undo"]')).toBeDisabled();
  });

  test('picking a pending suggestion only places it', async ({ page }, info) => {
    const { server, edits, marks } = await setup(page, info);
    await openDoc(page, server);
    await tool(page, 'pin');
    const p = await at(page, 2, 0.3, 0.3);
    await page.mouse.click(p.x, p.y);
    await page.locator(`.picker [data-k="pick-${no('ERD_ISA')}"]`).click();
    await expect.poll(() => marks()?.marks.find((m) => m.kind === 'pin' && m.no === no('ERD_ISA'))?.page).toBe(2);
    const pin = docView(page).locator(`.pin[data-no="${no('ERD_ISA')}"]`);
    await expect(pin).toHaveCount(1);
    await expect(pin).toHaveClass(/pending/);
    await page.waitForTimeout(300);
    expect(edits()?.groups?.[SUB_ID]?.suggestions?.[no('ERD_ISA')]).toBeUndefined();
    expect(edits()?.groups?.[SUB_ID]?.flags?.[no('ERD_ISA')]).toBeUndefined();
  });

  test('dragging an AI pin stores a location, does not accept', async ({ page }, info) => {
    const { server, edits, marks } = await setup(page, info);
    await openDoc(page, server);
    await tool(page, 'pin');
    const pin = docView(page).locator(`.pin[data-no="${no('ERD_ISA')}"]`);
    const to = await at(page, 1, 0.5, 0.25);
    const from = (await pin.boundingBox())!;
    await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
    await page.mouse.down();
    await page.mouse.move(to.x, to.y, { steps: 6 });
    await page.mouse.up();
    await expect.poll(() => marks()?.marks.find((m) => m.kind === 'pin' && m.no === no('ERD_ISA'))).toMatchObject({ page: 1 });
    const stored = marks()!.marks[0] as { x: number; y: number };
    expect(stored.x).toBeCloseTo(0.5, 2);
    expect(stored.y).toBeCloseTo(0.25, 2);
    await expect(pin).toHaveClass(/pending/);
    await expect(page.locator('.pin-card')).toHaveCount(0);
    await page.waitForTimeout(300);
    expect(edits()?.groups?.[SUB_ID]?.suggestions?.[no('ERD_ISA')]).toBeUndefined();
  });

  test('pen stroke is saved, undo removes it', async ({ page }, info) => {
    const { server, marks } = await setup(page, info);
    await openDoc(page, server);
    await tool(page, 'pen');
    await stroke(page, 'pen', await line(page, 1, [0.2, 0.3], [0.6, 0.35]));
    await expect.poll(() => marks()?.marks.length).toBe(1);
    const ink = marks()!.marks[0];
    expect(ink.kind).toBe('ink');
    if (ink.kind !== 'ink') return;
    expect(ink.points.length % 3).toBe(0);
    expect(ink.points.length).toBeGreaterThanOrEqual(6);
    expect(ink.color).toBe('#d9480f');
    expect(ink.width).toBe(0.003);
    await expect(docView(page).locator('.doc-page[data-page="1"] .doc-overlay g.ink')).toHaveCount(1);
    await page.locator('[data-k="mark-undo"]').click();
    await expect.poll(() => marks()?.marks.length).toBe(0);
    await expect(docView(page).locator('.doc-overlay g.ink')).toHaveCount(0);
  });

  test('touch does not draw with the pen tool', async ({ page }, info) => {
    const { server, marks } = await setup(page, info);
    await openDoc(page, server);
    await tool(page, 'pen');
    const pages = docView(page).locator('.doc-pages');
    // The whole scroll area, its margins too: a pinch there must not zoom the app.
    await expect(pages).toHaveCSS('touch-action', 'none');
    const before = await pages.evaluate((e) => e.scrollTop);
    const c = (await pages.boundingBox())!;
    const x = c.x + c.width / 2;
    const y = c.y + c.height / 2;
    await stroke(page, 'touch', Array.from({ length: 9 }, (_, i) => ({ x, y: y + 100 - i * 25 })));
    await expect.poll(() => pages.evaluate((e) => e.scrollTop)).toBeGreaterThan(before);
    await page.waitForTimeout(300);
    expect(marks()?.marks ?? []).toEqual([]);
    await expect(docView(page).locator('.doc-overlay g.ink')).toHaveCount(0);
  });

  test('eraser removes the stroke under it', async ({ page }, info) => {
    const { server, marks } = await setup(page, info);
    await openDoc(page, server);
    await tool(page, 'pen');
    await stroke(page, 'pen', await line(page, 1, [0.2, 0.5], [0.7, 0.5]));
    await expect.poll(() => marks()?.marks.length).toBe(1);
    await tool(page, 'eraser');
    await stroke(page, 'pen', await line(page, 1, [0.45, 0.45], [0.45, 0.55], 4));
    await expect.poll(() => marks()?.marks.length).toBe(0);
    await expect(docView(page).locator('.doc-overlay g.ink')).toHaveCount(0);
  });

  test('the S Pen side button erases with the pen tool', async ({ page }, info) => {
    const { server, marks } = await setup(page, info);
    await openDoc(page, server);
    await tool(page, 'pen');
    await stroke(page, 'pen', await line(page, 1, [0.2, 0.5], [0.7, 0.5]));
    await expect.poll(() => marks()?.marks.length).toBe(1);
    await stroke(page, 'pen', await line(page, 1, [0.45, 0.45], [0.45, 0.55], 4), { buttons: 1 | 2 });
    await expect.poll(() => marks()?.marks.length).toBe(0);
  });

  test('a click of the S Pen side button (a contextmenu without a mouse button) toggles the eraser', async ({ page }, info) => {
    const { server, marks } = await setup(page, info);
    await openDoc(page, server);
    /** Fires a contextmenu on the pages, as the tablet's Chrome does for a side-button click; true = it was prevented. */
    const menu = (init: { pointerType: string; button: number }) =>
      docView(page)
        .locator('.doc-pages')
        .evaluate((node, init) => !node.dispatchEvent(new PointerEvent('contextmenu', { bubbles: true, cancelable: true, ...init })), init);
    const click = () => menu({ pointerType: 'mouse', button: -1 });
    const pressed = (name: string) => expect(page.locator(`[data-k="tool-${name}"]`)).toHaveAttribute('aria-pressed', 'true');

    await tool(page, 'pen');
    await stroke(page, 'pen', await line(page, 1, [0.2, 0.5], [0.7, 0.5]));
    await expect.poll(() => marks()?.marks.length).toBe(1);
    expect(await click()).toBe(true);
    await pressed('eraser');
    await stroke(page, 'pen', await line(page, 1, [0.45, 0.45], [0.45, 0.55], 4));
    await expect.poll(() => marks()?.marks.length).toBe(0);
    await click();
    await pressed('pen');

    await tool(page, 'box');
    await click();
    await pressed('eraser');
    await click();
    await pressed('box');

    // A finger's long press and a real right-click keep their own behaviour.
    expect(await menu({ pointerType: 'touch', button: -1 })).toBe(false);
    expect(await menu({ pointerType: 'mouse', button: 2 })).toBe(false);
    await pressed('box');
  });

  test('box with "ללא הערה" saves a box without no', async ({ page }, info) => {
    const { server, marks, edits } = await setup(page, info);
    await openDoc(page, server);
    await tool(page, 'box');
    await stroke(page, 'mouse', await line(page, 1, [0.2, 0.2], [0.5, 0.3]));
    await page.locator('.picker [data-k="pick-none"]').click();
    await expect.poll(() => marks()?.marks.length).toBe(1);
    const box = marks()!.marks[0];
    expect(box.kind).toBe('box');
    if (box.kind !== 'box') return;
    expect(box.no).toBeUndefined();
    expect(box.x).toBeCloseTo(0.2, 2);
    expect(box.w).toBeCloseTo(0.3, 2);
    expect(box.h).toBeCloseTo(0.1, 2);
    await expect(docView(page).locator('.doc-overlay rect.box')).toHaveCount(1);
    expect(edits()).toBeUndefined();
  });

  test('a pin whose flag was removed is faded', async ({ page }, info) => {
    const { server, marks, edits } = await setup(page, info);
    await openDoc(page, server);
    await tool(page, 'pin');
    const p = await at(page, 1, 0.5, 0.5);
    await page.mouse.click(p.x, p.y);
    await page.locator('[data-k="pick-search"]').fill(String(no('MISSING_FK')));
    await page.locator(`[data-k="pick-${no('MISSING_FK')}"]`).click();
    const pin = docView(page).locator(`.pin[data-no="${no('MISSING_FK')}"]`);
    await expect(pin).not.toHaveClass(/faded/);
    await docView(page).locator(`.doc-side [data-k="toggle-${no('MISSING_FK')}"]`).click();
    await expect(pin).toHaveClass(/faded/);
    await page.waitForTimeout(300);
    expect(marks()?.marks.length).toBe(1);
    // Its card deletes the location only.
    const before = edits();
    await pin.click();
    await page.locator('.pin-card [data-k="pin-delete"]').click();
    await expect.poll(() => marks()?.marks.length).toBe(0);
    await page.waitForTimeout(300);
    expect(edits()).toEqual(before);
  });

  test("another device's mark appears; a stroke in progress survives", async ({ page }, info) => {
    const { server, marks } = await setup(page, info);
    await openDoc(page, server);
    await tool(page, 'pen');
    const points = await line(page, 1, [0.2, 0.7], [0.6, 0.75]);
    await stroke(page, 'pen', points, { up: false });
    const remote = { id: 'remote0001', kind: 'box', page: 2, x: 0.1, y: 0.1, w: 0.2, h: 0.1 };
    const res = await page.request.put(`${server.url}/api/exercises/ex1/submissions/${SUB_ID}/marks/${remote.id}`, { data: remote, headers: { 'X-Grader': '1' } });
    expect(res.ok()).toBe(true);
    await expect(docView(page).locator('.doc-page[data-page="2"] .doc-overlay rect.box')).toHaveCount(1);
    await page.evaluate((p) => {
      const target = document.elementFromPoint(p.x, p.y) ?? document.body;
      target.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, pointerId: 7, pointerType: 'pen', isPrimary: true, clientX: p.x, clientY: p.y }));
    }, points[points.length - 1]);
    await expect.poll(() => marks()?.marks.map((m) => m.kind).sort()).toEqual(['box', 'ink']);
    await expect(docView(page).locator('.doc-page[data-page="1"] .doc-overlay g.ink')).toHaveCount(1);
    await expect(docView(page).locator('.doc-page[data-page="2"] .doc-overlay rect.box')).toHaveCount(1);
  });
  test('export downloads the annotated PDF', async ({ page }, info) => {
    const { root, server } = await setup(page, info);
    await openDoc(page, server);
    const [download] = await Promise.all([page.waitForEvent('download'), page.locator('[data-k="export"]').click()]);
    expect(download.suggestedFilename()).toBe(`${SUB_ID}.pdf`);
    expect(fs.existsSync(path.join(root, 'results/ex1/annotated', `${SUB_ID}.pdf`))).toBe(true);
    await expect(page.locator('[data-k="export"]')).toBeEnabled();
  });
  test('a tap outside the picker or a pin card only closes it', async ({ page }, info) => {
    const { server } = await setup(page, info);
    await openDoc(page, server);
    await tool(page, 'pin');
    const [a, b] = await onPage(page, 1, [[0.4, 0.5], [0.6, 0.55]]);
    await page.mouse.click(a.x, a.y);
    await expect(page.locator('.picker')).toHaveCount(1);
    await page.mouse.click(b.x, b.y);
    await expect(page.locator('.picker')).toHaveCount(0);
    await page.waitForTimeout(200);
    await expect(page.locator('.picker')).toHaveCount(0);
    await docView(page).locator(`.pin[data-no="${no('ERD_ISA')}"]`).click();
    await expect(page.locator('.pin-card')).toHaveCount(1);
    await page.mouse.click(a.x, a.y);
    await expect(page.locator('.pin-card')).toHaveCount(0);
    await page.waitForTimeout(200);
    await expect(page.locator('.picker')).toHaveCount(0);
  });

  test('a palm on the screen while the pen draws neither scrolls nor breaks the stroke', async ({ page }, info) => {
    const { server, marks } = await setup(page, info);
    await openDoc(page, server);
    await tool(page, 'pen');
    const pen = await line(page, 1, [0.2, 0.5], [0.6, 0.55]);
    const pages = docView(page).locator('.doc-pages');
    const before = await pages.evaluate((e) => e.scrollTop);
    await page.evaluate(({ pen }) => {
      const fire = (type: string, p: { x: number; y: number }, pointerId: number, pointerType: string) => {
        const target = document.elementFromPoint(p.x, p.y) ?? document.body;
        target.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, pointerId, pointerType, isPrimary: pointerType === 'pen', clientX: p.x, clientY: p.y, pressure: 0.5, buttons: type === 'pointerup' ? 0 : 1 }));
      };
      fire('pointerdown', pen[0], 7, 'pen');
      const palm = { x: pen[0].x + 40, y: pen[0].y + 80 };
      fire('pointerdown', palm, 8, 'touch');
      pen.slice(1).forEach((p, i) => {
        fire('pointermove', p, 7, 'pen');
        fire('pointermove', { x: palm.x, y: palm.y - 30 * (i + 1) }, 8, 'touch');
      });
      fire('pointerup', pen[pen.length - 1], 7, 'pen');
      fire('pointerup', palm, 8, 'touch');
    }, { pen });
    await expect.poll(() => marks()?.marks.length).toBe(1);
    expect(await pages.evaluate((e) => e.scrollTop)).toBe(before);
  });

  test('a comment can be pinned in more than one place', async ({ page }, info) => {
    const { server, marks } = await setup(page, info);
    await openDoc(page, server);
    await tool(page, 'pin');
    for (const y of [0.4, 0.6]) {
      const p = await at(page, 1, 0.5, y);
      await page.mouse.click(p.x, p.y);
      const picker = page.locator('.picker');
      if (y === 0.4) {
        await picker.locator('[data-k="pick-search"]').fill(String(no('MISSING_FK')));
      }
      await picker.locator(`[data-k="pick-${no('MISSING_FK')}"]`).click();
      await expect(picker).toHaveCount(0);
    }
    await expect.poll(() => marks()?.marks.filter((m) => m.kind === 'pin' && m.no === no('MISSING_FK')).length).toBe(2);
    await expect(docView(page).locator(`.pin[data-no="${no('MISSING_FK')}"]`)).toHaveCount(2);
  });

  /** The sum of alpha over the ink canvas of page `n` (0 when it is blank or missing); `x0..x1` limits it to columns (fractions of the page). */
  const inkAlpha = (page: Page, n: number, x0 = 0, x1 = 1) =>
    page.evaluate(
      ({ n, x0, x1 }) => {
        const canvas = document.querySelector<HTMLCanvasElement>(`.doc-view .doc-page[data-page="${n}"] canvas.doc-ink`);
        if (!canvas || !canvas.width) return 0;
        const left = Math.floor(canvas.width * x0);
        const width = Math.max(1, Math.floor(canvas.width * (x1 - x0)));
        const data = canvas.getContext('2d')!.getImageData(left, 0, width, canvas.height).data;
        let sum = 0;
        for (let i = 3; i < data.length; i += 4) sum += data[i];
        return sum;
      },
      { n, x0, x1 },
    );

  // Not a desynchronized canvas: on the Galaxy Tab S6 Lite (Brave, Chromium 158) its transparent pixels show black,
  // so the page went black while drawing. That compositing can't be seen here; the option that caused it can.
  test('a pen stroke is drawn on a canvas over the page (not a desynchronized one) and saved as before', async ({ page }, info) => {
    await page.addInitScript(() => {
      const w = window as unknown as { __contextOptions: unknown[] };
      w.__contextOptions = [];
      const original = HTMLCanvasElement.prototype.getContext;
      HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement, type: string, options?: unknown) {
        w.__contextOptions.push(options);
        return (original as (t: string, o?: unknown) => RenderingContext | null).call(this, type, options);
      } as typeof original;
    });
    const { server, marks } = await setup(page, info);
    await openDoc(page, server);
    await tool(page, 'pen');
    const points = await line(page, 1, [0.2, 0.3], [0.6, 0.35]);
    await stroke(page, 'pen', points, { up: false });
    const options = await page.evaluate(() => (window as unknown as { __contextOptions: unknown[] }).__contextOptions);
    expect(options.length).toBeGreaterThan(0);
    expect(options).not.toContainEqual(expect.objectContaining({ desynchronized: true }));
    expect(await inkAlpha(page, 1)).toBeGreaterThan(0);
    await expect(docView(page).locator('.doc-live polyline')).toHaveCount(0);
    await page.evaluate((p) => {
      (document.elementFromPoint(p.x, p.y) ?? document.body).dispatchEvent(new PointerEvent('pointerup', { bubbles: true, pointerId: 7, pointerType: 'pen', isPrimary: true, clientX: p.x, clientY: p.y }));
    }, points[points.length - 1]);
    await expect.poll(() => marks()?.marks.filter((m) => m.kind === 'ink').length).toBe(1);
    expect(await inkAlpha(page, 1)).toBe(0);
    await expect(docView(page).locator('.doc-page[data-page="1"] .doc-overlay g.ink')).toHaveCount(1);
  });

  test('predicted points are drawn but not saved', async ({ page }, info) => {
    await page.addInitScript(() => {
      PointerEvent.prototype.getPredictedEvents = function (this: PointerEvent) {
        return [new PointerEvent('pointermove', { clientX: this.clientX + 200, clientY: this.clientY, pointerType: 'pen', pressure: 0.6 })];
      };
    });
    const { server, marks } = await setup(page, info);
    await openDoc(page, server);
    await tool(page, 'pen');
    const points = await line(page, 1, [0.2, 0.5], [0.4, 0.5]);
    await stroke(page, 'pen', points, { up: false });
    // The tail through the prediction (200 px past the last point) is painted beyond the real line's end.
    const box = (await docView(page).locator('.doc-page[data-page="1"]').boundingBox())!;
    const past = 0.4 + 100 / box.width;
    expect(await inkAlpha(page, 1, past - 0.01, past + 0.01)).toBeGreaterThan(0);
    await page.evaluate((p) => {
      (document.elementFromPoint(p.x, p.y) ?? document.body).dispatchEvent(new PointerEvent('pointerup', { bubbles: true, pointerId: 7, pointerType: 'pen', isPrimary: true, clientX: p.x, clientY: p.y }));
    }, points[points.length - 1]);
    await expect.poll(() => marks()?.marks.length).toBe(1);
    const ink = marks()!.marks[0];
    if (ink.kind !== 'ink') throw new Error('not ink');
    const xs = ink.points.filter((_, i) => i % 3 === 0);
    expect(Math.min(...xs)).toBeGreaterThanOrEqual(0.19);
    expect(Math.max(...xs)).toBeLessThanOrEqual(0.41);
  });

  // ---------- touch: panning, fling and pinch zoom

  type Touch = { type: 'pointerdown' | 'pointermove' | 'pointerup'; id: number; x: number; y: number };
  /** Fires finger (touch) pointer events in order, `gap` ms apart, on whatever is under each point. */
  async function fingers(page: Page, steps: Touch[], gap = 0): Promise<void> {
    await page.evaluate(
      async ({ steps, gap }) => {
        for (const s of steps) {
          const target = document.elementFromPoint(s.x, s.y) ?? document.body;
          target.dispatchEvent(new PointerEvent(s.type, { bubbles: true, cancelable: true, pointerId: s.id, pointerType: 'touch', isPrimary: s.id === 11, clientX: s.x, clientY: s.y, buttons: s.type === 'pointerup' ? 0 : 1 }));
          if (gap) await new Promise((r) => setTimeout(r, gap));
        }
      },
      { steps, gap },
    );
  }
  /** Two fingers on the pages' middle, `from` px apart, moving apart to `to` px in 6 steps, then lifted. */
  async function pinch(page: Page, from: number, to: number): Promise<void> {
    const c = (await docView(page).locator('.doc-pages').boundingBox())!;
    const x = c.x + c.width / 2;
    const y = c.y + c.height / 2;
    const steps: Touch[] = [
      { type: 'pointerdown', id: 11, x: x - from / 2, y },
      { type: 'pointerdown', id: 12, x: x + from / 2, y },
    ];
    for (let i = 1; i <= 6; i++) {
      const d = from + ((to - from) * i) / 6;
      steps.push({ type: 'pointermove', id: 11, x: x - d / 2, y }, { type: 'pointermove', id: 12, x: x + d / 2, y });
    }
    steps.push({ type: 'pointerup', id: 11, x: x - to / 2, y }, { type: 'pointerup', id: 12, x: x + to / 2, y });
    await fingers(page, steps);
  }
  const zoomLabel = (page: Page) => docView(page).locator('[data-k="zoom-fit"]');

  test('a finger drag scrolls the pages with the pin tool, and opens no picker', async ({ page }, info) => {
    const { server } = await setup(page, info);
    await openDoc(page, server);
    await tool(page, 'pin');
    await expect(docView(page).locator('.doc-pages')).toHaveCSS('touch-action', 'none');
    const pages = docView(page).locator('.doc-pages');
    const before = await pages.evaluate((e) => e.scrollTop);
    const c = (await pages.boundingBox())!;
    const x = c.x + c.width / 2;
    const y = c.y + c.height / 2;
    await stroke(page, 'touch', Array.from({ length: 9 }, (_, i) => ({ x, y: y + 100 - i * 25 })));
    await expect.poll(() => pages.evaluate((e) => e.scrollTop)).toBeGreaterThan(before);
    await expect(page.locator('.picker')).toHaveCount(0);
  });

  test('a finger tap with the pin tool opens the picker', async ({ page }, info) => {
    const { server } = await setup(page, info);
    await openDoc(page, server);
    await tool(page, 'pin');
    const p = await at(page, 1, 0.5, 0.6);
    await fingers(page, [
      { type: 'pointerdown', id: 11, x: p.x, y: p.y },
      { type: 'pointerup', id: 11, x: p.x + 2, y: p.y },
    ]);
    await expect(page.locator('.picker')).toHaveCount(1);
  });

  test('a flick keeps the pages gliding after the finger lifts', async ({ page }, info) => {
    const { server } = await setup(page, info);
    await openDoc(page, server);
    await tool(page, 'pen');
    const pages = docView(page).locator('.doc-pages');
    const c = (await pages.boundingBox())!;
    const x = c.x + c.width / 2;
    const y = c.y + c.height / 2 + 120;
    const steps: Touch[] = [{ type: 'pointerdown', id: 11, x, y }];
    for (let i = 1; i <= 6; i++) steps.push({ type: 'pointermove', id: 11, x, y: y - i * 30 });
    steps.push({ type: 'pointerup', id: 11, x, y: y - 180 });
    await fingers(page, steps, 16);
    const atRelease = await pages.evaluate((e) => e.scrollTop);
    await expect.poll(() => pages.evaluate((e) => e.scrollTop)).toBeGreaterThan(atRelease + 20);
  });

  test('two fingers spreading zoom the pages; past 200% the sharper images are used', async ({ page }, info) => {
    const { server, errors } = await setup(page, info);
    await openDoc(page, server);
    await tool(page, 'pen');
    await pinch(page, 100, 220);
    await expect(zoomLabel(page)).toHaveText('220%');
    const sheet = await docView(page).locator('.doc-sheet').evaluate((e) => e.getBoundingClientRect().width);
    const pages = await docView(page).locator('.doc-pages').evaluate((e) => e.clientWidth);
    expect(sheet).toBeGreaterThan(pages * 1.8);
    await expect.poll(() => docView(page).locator('.doc-page img').first().getAttribute('src')).toMatch(/1@2x\.png$/);
    await docView(page).locator('[data-k="zoom-fit"]').click();
    await expect(zoomLabel(page)).toHaveText('100%');
    await expect.poll(() => docView(page).locator('.doc-page img').first().getAttribute('src')).toMatch(/\/1\.png$/);
    expect(errors).toEqual([]);
  });

  test('after a pinch, + and − go to the next step', async ({ page }, info) => {
    const { server } = await setup(page, info);
    await openDoc(page, server);
    await pinch(page, 100, 180);
    await expect(zoomLabel(page)).toHaveText('180%');
    await docView(page).locator('[data-k="zoom-in"]').click();
    await expect(zoomLabel(page)).toHaveText('200%');
    await pinch(page, 100, 90);
    await expect(zoomLabel(page)).toHaveText('180%');
    await docView(page).locator('[data-k="zoom-out"]').click();
    await expect(zoomLabel(page)).toHaveText('150%');
  });

  // ---------- full screen and the side panel

  test('the full-screen button puts the document view in full screen; the picker and toasts show inside it', async ({ page }, info) => {
    const { server, errors } = await setup(page, info);
    await openDoc(page, server);
    const button = docView(page).locator('[data-k="doc-fullscreen"]');
    await button.click();
    await expect.poll(() => page.evaluate(() => document.fullscreenElement?.classList.contains('doc-view') ?? false)).toBe(true);
    await expect(button).toHaveAttribute('aria-pressed', 'true');
    await tool(page, 'pin');
    const p = await at(page, 1, 0.5, 0.6);
    await page.mouse.click(p.x, p.y);
    await expect(docView(page).locator('.picker')).toHaveCount(1);
    await docView(page).locator('[data-k="pick-cancel"]').click();
    await docView(page).locator('.doc-side [data-k="copy"]').click();
    await expect(docView(page).locator('#toast')).toContainText('הועתק');
    // Back to the list leaves full screen.
    await docView(page).locator('[data-k="doc-back"]').click();
    await expect.poll(() => page.evaluate(() => !!document.fullscreenElement)).toBe(false);
    expect(errors).toEqual([]);
  });

  test('"חלונית" collapses the side panel on a wide screen, and it stays collapsed after a reload', async ({ page }, info) => {
    const { server } = await setup(page, info);
    await page.setViewportSize({ width: 1280, height: 800 });
    await openDoc(page, server);
    const side = docView(page).locator('.doc-side');
    await expect(side.locator('[data-k="grade"]')).toBeVisible();
    await docView(page).locator('[data-k="doc-panel"]').click();
    await expect(side.locator('[data-k="grade"]')).toBeHidden();
    expect((await side.boundingBox())!.width).toBeLessThan(60);
    await page.reload();
    await expect(docView(page).locator('.doc-page')).toHaveCount(2);
    await expect(side.locator('[data-k="grade"]')).toBeHidden();
    await side.locator('[data-k="doc-expand"]').click();
    await expect(side.locator('[data-k="grade"]')).toBeVisible();
  });

  test("the strip's second button opens the panel on the groups", async ({ page }, info) => {
    const { server } = await setup(page, info);
    await page.setViewportSize({ width: 1280, height: 800 });
    await openDoc(page, server);
    const side = docView(page).locator('.doc-side');
    await docView(page).locator('[data-k="doc-panel"]').click();
    await side.locator('[data-k="doc-expand-groups"]').click();
    await expect(side.locator(`[data-k="groups-${OTHER}"]`)).toBeVisible();
    await expect(side.locator('[data-k="grade"]')).toBeHidden();
  });

  // ---------- the groups pane

  const groupsPane = (page: Page) => docView(page).locator('.doc-side .groups-pane');

  test('the groups pane opens another group without leaving the pages, and is remembered', async ({ page }, info) => {
    const { server, errors } = await setup(page, info);
    await page.setViewportSize({ width: 1280, height: 800 });
    await openDoc(page, server);
    await expect(groupsPane(page)).toBeHidden();
    await docView(page).locator('[data-k="side-groups"]').click();
    await expect(docView(page).locator('[data-k="side-groups"]')).toHaveAttribute('aria-selected', 'true');
    await expect(docView(page).locator('.doc-side [data-k="grade"]')).toBeHidden();
    await expect(groupsPane(page).locator('.groups-row')).toHaveCount(2);
    await expect(groupsPane(page).locator('[data-k="groups-count"]')).toHaveText('2 קבוצות');
    await expect(groupsPane(page).locator(`[data-k="groups-${SUB_ID}"]`)).toHaveAttribute('aria-current', 'true');
    await groupsPane(page).locator(`[data-k="groups-${OTHER}"] [data-k="groups-open"]`).click();
    await expect(page).toHaveURL(new RegExp(`#/ex/ex1/grades/${OTHER}/doc$`));
    await expect(docView(page).locator('.doc-title .name')).toHaveText(OTHER);
    await expect(groupsPane(page).locator(`[data-k="groups-${OTHER}"]`)).toHaveAttribute('aria-current', 'true');
    await expect(groupsPane(page).locator(`[data-k="groups-${SUB_ID}"]`)).not.toHaveAttribute('aria-current', 'true');
    // The pane stays the one shown after a reload.
    await page.reload();
    await expect(groupsPane(page)).toBeVisible();
    await docView(page).locator('[data-k="side-comments"]').click();
    await expect(docView(page).locator('.doc-side [data-k="grade"]')).toBeVisible();
    expect(errors).toEqual([]);
  });

  test('groups from two courses: a tab each, shared by the list and the groups pane, and prev/next stays in the course', async ({ page }, info) => {
    const THIRD = '345612';
    const { root, server, errors } = await setup(page, info, [...ex1Results(), { id: THIRD, graded: true, flags: [], review: [] }]);
    // The fixture's group is in course A; the other two in B.
    const manifestFile = path.join(root, '.work/ex1/manifest.json');
    const manifest = JSON.parse(fs.readFileSync(manifestFile, 'utf8')) as Submission[];
    for (const id of [OTHER, THIRD]) manifest.push({ id, source: id, dept: 'B' });
    fs.writeFileSync(manifestFile, JSON.stringify(manifest));

    // Opening a group of course B selects B's tab.
    await page.goto(`${server.url}/#/ex/ex1/grades/${OTHER}/doc`);
    await docView(page).locator('[data-k="side-groups"]').click();
    const paneTabs = groupsPane(page).locator('[data-k="course-tab"]');
    await expect(paneTabs).toHaveText(['A (קבוצה אחת)', 'B (2 קבוצות)']);
    await expect(paneTabs.nth(1)).toHaveAttribute('aria-selected', 'true');
    await expect(groupsPane(page).locator('.groups-row')).toHaveCount(2);
    await expect(groupsPane(page).locator('[data-k="groups-count"]')).toHaveText('2 קבוצות');
    // Prev/next go through course B only.
    await page.locator('[data-k="doc-next"]').click();
    await expect(docView(page).locator('.doc-title .name')).toHaveText(THIRD);
    await expect(page.locator('[data-k="doc-next"]')).toBeDisabled();

    // The list shows the same course, and its stats count that course.
    await page.locator('#view-toggle').click();
    const listTabs = page.locator('.list-area [data-k="course-tab"]');
    await expect(listTabs.nth(1)).toHaveAttribute('aria-selected', 'true');
    await expect(page.locator('.item')).toHaveCount(2);
    await expect(page.locator('#stats .stat').first().locator('b')).toHaveText('2');
    await listTabs.nth(0).click();
    await expect(page.locator('.item')).toHaveCount(1);
    await expect(page.locator('.item .name')).toContainText(SUB_ID);
    await expect(page.locator('#stats .stat').first().locator('b')).toHaveText('1');
    // The pane follows the list's tab.
    await page.locator('#view-toggle').click();
    await expect(groupsPane(page).locator('[data-k="course-tab"]').nth(0)).toHaveAttribute('aria-selected', 'true');
    await expect(groupsPane(page).locator('.groups-row')).toHaveCount(1);
    expect(errors).toEqual([]);
  });

  test("the groups pane's filter is the list's: it limits prev/next, and the list shows it", async ({ page }, info) => {
    const { server } = await setup(page, info);
    await openDoc(page, server);
    await docView(page).locator('[data-k="side-groups"]').click();
    await expect(page.locator('[data-k="doc-next"]')).toBeEnabled();
    await groupsPane(page).locator('[data-filter="ai"]').click();
    await expect(groupsPane(page).locator('.groups-row')).toHaveCount(1);
    await expect(groupsPane(page).locator('[data-k="groups-count"]')).toHaveText('מוצגות 1 מתוך 2 קבוצות');
    await expect(page.locator('[data-k="doc-next"]')).toBeDisabled();
    await page.locator('#view-toggle').click();
    await expect(page.locator('#filters [data-filter="ai"]')).toHaveAttribute('aria-pressed', 'true');
    await expect(page.locator('.item')).toHaveCount(1);
    // And back: the list's search shows in the pane.
    await page.locator('#search').fill(OTHER);
    await page.locator('#filters [data-filter="all"]').click();
    await page.locator('#view-toggle').click();
    await expect(groupsPane(page).locator('[data-k="filter-search"]')).toHaveValue(OTHER);
    await expect(groupsPane(page).locator('.groups-row')).toHaveCount(1);
  });

  test('the check box in the groups pane marks the group as checked', async ({ page }, info) => {
    const { server, edits } = await setup(page, info);
    await openDoc(page, server);
    await docView(page).locator('[data-k="side-groups"]').click();
    const check = groupsPane(page).locator(`[data-k="groups-${OTHER}"] [data-k="check"]`);
    await check.click();
    await expect.poll(() => edits()?.groups?.[OTHER]?.checked).toBe(true);
    await expect(check).toHaveAttribute('aria-pressed', 'true');
    // The shown group did not change.
    await expect(page).toHaveURL(new RegExp(`#/ex/ex1/grades/${SUB_ID}/doc$`));
  });

  test('on a narrow screen the bottom sheet has the same switch, and choosing a group closes it', async ({ page }, info) => {
    const { server } = await setup(page, info);
    await page.setViewportSize({ width: 800, height: 1200 });
    await openDoc(page, server);
    await docView(page).locator('[data-k="doc-panel"]').click();
    await docView(page).locator('[data-k="side-groups"]').click();
    await groupsPane(page).locator(`[data-k="groups-${OTHER}"] [data-k="groups-open"]`).click();
    await expect(page).toHaveURL(new RegExp(`#/ex/ex1/grades/${OTHER}/doc$`));
    await expect(docView(page).locator('.doc-side')).toBeHidden();
  });

  // ---------- the toolbar collapsed in full screen

  test('in full screen the toolbar collapses to one row of the editing tools, and stays so', async ({ page }, info) => {
    const { server, errors } = await setup(page, info);
    await page.setViewportSize({ width: 1280, height: 800 });
    await openDoc(page, server);
    const bar = docView(page).locator('[data-k="doc-bar"]');
    await expect(bar).toBeHidden();
    await docView(page).locator('[data-k="doc-fullscreen"]').click();
    await expect.poll(() => page.evaluate(() => !!document.fullscreenElement)).toBe(true);
    await expect(bar).toHaveAttribute('aria-expanded', 'true');
    await bar.click();
    await expect(bar).toHaveAttribute('aria-expanded', 'false');
    for (const k of ['doc-back', 'export', 'doc-fullscreen']) await expect(docView(page).locator(`[data-k="${k}"]`)).toBeHidden();
    for (const k of ['tool-pin', 'tool-pen', 'mark-undo', 'zoom-in', 'doc-prev', 'doc-next', 'doc-panel', 'bar-check', 'bar-grade', 'bar-grade-up', 'bar-grade-down']) await expect(docView(page).locator(`[data-k="${k}"]`)).toBeVisible();
    // One row: the toolbar is no taller than one button and its padding.
    expect((await docView(page).locator('.doc-toolbar').boundingBox())!.height).toBeLessThan(64);
    // Still a working tool.
    await tool(page, 'pen');
    await expect(docView(page).locator('[data-k="color-0"]')).toBeVisible();
    // Remembered.
    await page.reload();
    await expect(docView(page).locator('.doc-page')).toHaveCount(2);
    await expect(docView(page)).toHaveClass(/bar-collapsed/);
    // Out of full screen the whole toolbar shows.
    await expect(docView(page).locator('[data-k="doc-back"]')).toBeVisible();
    expect(errors).toEqual([]);
  });

  // ---------- the comment bank

  const bank = (page: Page) => docView(page).locator('.doc-side .bank');

  test('the bank lists the whole comments table, marking what the group has', async ({ page }, info) => {
    const { server, errors } = await setup(page, info);
    await openDoc(page, server);
    await expect(bank(page).locator('.bank-group-title')).toContainText(['הערות התרגיל', 'הערות נוהל']);
    await expect(bank(page).locator(`[data-k="bank-${no('DDL_ERRORS')}"] .bank-on`)).toHaveText('בקבוצה');
    await expect(bank(page).locator(`[data-k="bank-${no('ERD_ISA')}"] .bank-on`)).toHaveText('הצעת AI');
    await expect(bank(page).locator(`[data-k="bank-add-${no('DDL_ERRORS')}"]`)).toHaveCount(0);
    await expect(bank(page).locator(`[data-k="bank-add-${no('MISSING_FK')}"]`)).toBeVisible();
    // A note without points shows 0, not −0.
    const note = Object.values(C).find((c) => c.points === 0 && !c.perUnit)!;
    await expect(bank(page).locator(`[data-k="bank-${note.no}"] .bank-points`)).toHaveText('0');
    // The group's own panel comes first.
    const order = await docView(page).locator('.doc-side').evaluate((side) => [...side.querySelectorAll('[data-k="grade"], .bank')].map((e) => e.className || 'grade'));
    expect(order[order.length - 1]).toBe('bank');
    expect(errors).toEqual([]);
  });

  test('+ in the bank adds the comment to the group', async ({ page }, info) => {
    const { server, edits } = await setup(page, info);
    await openDoc(page, server);
    await bank(page).locator(`[data-k="bank-add-${no('MISSING_FK')}"]`).click();
    await expect(docView(page).locator(`.doc-side [data-k="pts-${no('MISSING_FK')}"]`)).toBeVisible();
    await expect(bank(page).locator(`[data-k="bank-${no('MISSING_FK')}"] .bank-on`)).toHaveText('בקבוצה');
    await expect.poll(() => edits()?.groups?.[SUB_ID]?.flags?.[no('MISSING_FK')]).toEqual({});
  });

  test('dragging a comment from the bank onto a page writes its text there in red and adds it', async ({ page }, info) => {
    const { server, edits, marks } = await setup(page, info);
    await openDoc(page, server);
    const target = await at(page, 1, 0.4, 0.3);
    const gripButton = bank(page).locator(`[data-k="bank-grip-${no('MISSING_FK')}"]`);
    await gripButton.scrollIntoViewIfNeeded();
    const grip = (await gripButton.boundingBox())!;
    const from = { x: grip.x + grip.width / 2, y: grip.y + grip.height / 2 };
    await page.evaluate(({ from, target }) => {
      const fire = (type: string, p: { x: number; y: number }, on?: Element) =>
        (on ?? document.elementFromPoint(p.x, p.y) ?? document.body).dispatchEvent(
          new PointerEvent(type, { bubbles: true, cancelable: true, pointerId: 21, pointerType: 'touch', isPrimary: true, clientX: p.x, clientY: p.y, buttons: type === 'pointerup' ? 0 : 1 }),
        );
      const grip = document.elementFromPoint(from.x, from.y)!;
      fire('pointerdown', from, grip);
      for (let i = 1; i <= 8; i++) fire('pointermove', { x: from.x + ((target.x - from.x) * i) / 8, y: from.y + ((target.y - from.y) * i) / 8 }, grip);
      fire('pointerup', target, grip);
    }, { from, target });
    const written = docView(page).locator(`.pin.written[data-no="${no('MISSING_FK')}"]`);
    await expect(written).toHaveText(C.MISSING_FK.text);
    await expect(written).toHaveCSS('color', 'rgb(224, 49, 49)');
    // Centred on the drop point (polled: the pins are redrawn once the flag is saved, and a replaced node has no box).
    let width = 0;
    const offCentre = async () => {
      const b = await written.boundingBox();
      width = b?.width ?? 0;
      return b ? Math.max(Math.abs(b.x + b.width / 2 - target.x), Math.abs(b.y + b.height / 2 - target.y)) : Infinity;
    };
    await expect.poll(offCentre).toBeLessThan(3);
    await expect(page.locator('.bank-ghost')).toHaveCount(0);
    await expect.poll(() => edits()?.groups?.[SUB_ID]?.flags?.[no('MISSING_FK')]).toEqual({});
    await expect.poll(() => marks()?.marks.length).toBe(1);
    const pin = marks()!.marks[0] as { page: number; x: number; y: number; written?: true };
    expect(pin.page).toBe(1);
    expect(pin.x).toBeCloseTo(0.4, 1);
    expect(pin.y).toBeCloseTo(0.3, 1);
    expect(pin.written).toBe(true);
    // Its text grows with the page, like ink.
    await docView(page).locator('[data-k="zoom-in"]').click();
    await expect.poll(async () => (await written.boundingBox())?.width ?? 0).toBeGreaterThan(width * 1.1);
  });

  test('a comment selected in the bank is written in red where the page is tapped next, once', async ({ page }, info) => {
    const { server, edits, marks } = await setup(page, info);
    await openDoc(page, server);
    await tool(page, 'pen');
    const pick = bank(page).locator(`[data-k="bank-pick-${no('MISSING_FK')}"]`);
    await pick.click();
    // Selecting it takes the comment tool.
    await expect(pick).toHaveAttribute('aria-pressed', 'true');
    await expect(bank(page).locator(`[data-k="bank-${no('MISSING_FK')}"]`)).toHaveClass(/selected/);
    await expect(docView(page).locator('[data-k="tool-pin"]')).toHaveAttribute('aria-pressed', 'true');
    const p = await at(page, 1, 0.4, 0.3);
    await page.mouse.click(p.x, p.y);
    const written = docView(page).locator(`.pin.written[data-no="${no('MISSING_FK')}"]`);
    await expect(written).toHaveText(C.MISSING_FK.text);
    await expect(page.locator('.picker')).toHaveCount(0);
    await expect.poll(() => edits()?.groups?.[SUB_ID]?.flags?.[no('MISSING_FK')]).toEqual({});
    await expect.poll(() => marks()?.marks.length).toBe(1);
    const pin = marks()!.marks[0] as { x: number; y: number; written?: true };
    expect([pin.written, Math.round(pin.x * 10), Math.round(pin.y * 10)]).toEqual([true, 4, 3]);
    // Placed once: the selection is cleared, and the next tap opens the picker.
    await expect(pick).toHaveAttribute('aria-pressed', 'false');
    const q = await at(page, 1, 0.6, 0.6);
    await page.mouse.click(q.x, q.y);
    await expect(page.locator('.picker')).toBeVisible();
  });

  test('a comment the group already has, written on a page again, is deducted again; undoing the mark gives the points back', async ({ page }, info) => {
    const { server, edits, marks } = await setup(page, info);
    await openDoc(page, server);
    const ddl = no('DDL_ERRORS');
    const points = docView(page).locator(`.doc-side [data-k="pts-${ddl}"]`);
    await expect(points).toHaveValue(String(C.DDL_ERRORS.points));
    for (const [y, times] of [[0.3, 2], [0.5, 3]] as const) {
      await bank(page).locator(`[data-k="bank-pick-${ddl}"]`).click();
      const p = await at(page, 1, 0.4, y);
      await page.mouse.click(p.x, p.y);
      await expect(points).toHaveValue(String(times * C.DDL_ERRORS.points));
    }
    await expect(docView(page).locator(`.pin.written[data-no="${ddl}"]`)).toHaveCount(2);
    await expect.poll(() => edits()?.groups?.[SUB_ID]?.flags?.[ddl]).toEqual({ points: 3 * C.DDL_ERRORS.points });
    await expect.poll(() => marks()?.marks.length).toBe(2);

    await docView(page).locator('[data-k="mark-undo"]').click();
    await expect(points).toHaveValue(String(2 * C.DDL_ERRORS.points));
    await expect.poll(() => marks()?.marks.length).toBe(1);
    await expect.poll(() => edits()?.groups?.[SUB_ID]?.flags?.[ddl]).toEqual({ points: 2 * C.DDL_ERRORS.points });

    // Deleting the red text gives its points back; undoing the delete takes them again.
    await docView(page).locator(`.pin.written[data-no="${ddl}"]`).click();
    await page.locator('.pin-card [data-k="pin-delete"]').click();
    await expect(points).toHaveValue(String(C.DDL_ERRORS.points));
    await expect.poll(() => marks()?.marks.length).toBe(0);
    await expect.poll(() => edits()?.groups?.[SUB_ID]).toBeUndefined();
    await docView(page).locator('[data-k="mark-undo"]').click();
    await expect(points).toHaveValue(String(2 * C.DDL_ERRORS.points));
    await expect.poll(() => marks()?.marks.length).toBe(1);
  });

  test('deleting the red text of a comment it added takes the comment off; red text that deducted nothing gives nothing back', async ({ page }, info) => {
    const { server, root, edits, marks } = await setup(page, info);
    const ddl = no('DDL_ERRORS');
    // Written before writing deducted: no `deducts`.
    const file = path.join(root, 'manual-submissions/ex1/annotations', `${SUB_ID}.json`);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify({ version: 1, marks: [{ id: 'aaaaaaaaaaaaaaaa', kind: 'pin', page: 1, x: 0.5, y: 0.6, no: ddl, written: true }] }));
    await openDoc(page, server);
    const fk = no('MISSING_FK');
    await bank(page).locator(`[data-k="bank-pick-${fk}"]`).click();
    const p = await at(page, 1, 0.4, 0.3);
    await page.mouse.click(p.x, p.y);
    await expect(docView(page).locator(`.doc-side [data-k="pts-${fk}"]`)).toBeVisible();
    await expect.poll(() => marks()?.marks.find((m) => m.kind === 'pin' && m.no === fk)).toMatchObject({ written: true, deducts: true });

    await docView(page).locator(`.pin.written[data-no="${fk}"]`).click();
    await page.locator('.pin-card [data-k="pin-delete"]').click();
    await expect(docView(page).locator(`.doc-side [data-k="pts-${fk}"]`)).toHaveCount(0);
    await expect.poll(() => edits()?.groups?.[SUB_ID]?.flags?.[fk]).toBeUndefined();

    await docView(page).locator(`.pin.written[data-no="${ddl}"]`).click();
    await page.locator('.pin-card [data-k="pin-delete"]').click();
    await expect.poll(() => marks()?.marks.length).toBe(0);
    await expect(docView(page).locator(`.doc-side [data-k="pts-${ddl}"]`)).toHaveValue(String(C.DDL_ERRORS.points));
  });

  test('one size for the red text: the buttons change it for every comment, and it is kept for the exercise', async ({ page }, info) => {
    const { server, root } = await setup(page, info);
    const settingsFile = path.join(root, 'manual-submissions/ex1/annotations/settings.json');
    await openDoc(page, server);
    // A comment from the bank and an approved AI pin, both written in red.
    await bank(page).locator(`[data-k="bank-pick-${no('MISSING_FK')}"]`).click();
    const p = await at(page, 1, 0.4, 0.3);
    await page.mouse.click(p.x, p.y);
    await docView(page).locator(`.pin[data-no="${no('ERD_ISA')}"]`).click();
    await page.locator('.pin-card [data-k="pin-accept"]').click();
    const written = docView(page).locator('.pin.written');
    await expect(written).toHaveCount(2);
    const sizes = () => written.evaluateAll((nodes) => nodes.map((n) => parseFloat(getComputedStyle(n).fontSize)));
    const [a, b] = await sizes();
    expect(a).toBeCloseTo(b, 1);

    await docView(page).locator('[data-k="text-larger"]').click();
    await expect.poll(async () => (await sizes())[0]).toBeGreaterThan(a * 1.1);
    const [c, d] = await sizes();
    expect(c).toBeCloseTo(d, 1);
    await expect.poll(() => readJson<{ textSize: number }>(settingsFile)?.textSize).toBe(0.019);
    // Kept for the exercise: a reload shows the same size.
    await openDoc(page, server);
    await expect.poll(async () => (await sizes())[0]).toBeCloseTo(c, 1);

    // The server refuses a size outside the steps' range.
    const refused = await page.request.put(`${server.url}/api/exercises/ex1/doc-settings`, { headers: { 'X-Grader': '1' }, data: { textSize: 1 } });
    expect(refused.status()).toBe(400);
  });

  test('a bank selection is cancelled by tapping it again, by Esc and by another tool', async ({ page }, info) => {
    const { server } = await setup(page, info);
    await openDoc(page, server);
    const pick = bank(page).locator(`[data-k="bank-pick-${no('MISSING_FK')}"]`);
    await pick.click();
    await pick.click();
    await expect(pick).toHaveAttribute('aria-pressed', 'false');
    await pick.click();
    await page.keyboard.press('Escape');
    await expect(pick).toHaveAttribute('aria-pressed', 'false');
    await pick.click();
    await tool(page, 'box');
    await expect(pick).toHaveAttribute('aria-pressed', 'false');
  });

  test('✎ and "עריכת הטבלה" open the comments table', async ({ page }, info) => {
    const { server } = await setup(page, info);
    await openDoc(page, server);
    await bank(page).locator(`[data-k="bank-edit-${no('MISSING_FK')}"]`).click();
    await expect(page.locator('#pool')).toBeVisible();
    await expect(page.locator(`#pool [data-k="ct-${no('MISSING_FK')}"]`)).toBeFocused();
    await page.locator('#pool-close').click();
    await bank(page).locator('[data-k="bank-table"]').click();
    await expect(page.locator('#pool')).toBeVisible();
  });

  test("the bank's search keeps its text and focus when the group changes on another device", async ({ page }, info) => {
    const { server, root } = await setup(page, info);
    await openDoc(page, server);
    const search = bank(page).locator('[data-k="bank-search"]');
    await search.fill(String(no('MISSING_FK')));
    await expect(bank(page).locator(`[data-k="bank-${no('MISSING_FK')}"]`)).toBeVisible();
    await expect(bank(page).locator(`[data-k="bank-${no('DDL_ERRORS')}"]`)).toHaveCount(0);
    const file = path.join(root, 'manual-submissions/ex1/grade-edits.json');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(`${file}.tmp`, JSON.stringify({ version: 1, groups: { [SUB_ID]: { suggestions: { [no('ERD_ISA')]: 'rejected' } } } }));
    fs.renameSync(`${file}.tmp`, file);
    await expect(bank(page).locator(`[data-k="bank-${no('ERD_ISA')}"]`)).toHaveCount(0);
    await expect.poll(() => docView(page).locator('.doc-side .suggestion[data-status="rejected"]').count()).toBe(1);
    await expect(search).toHaveValue(String(no('MISSING_FK')));
    await expect(search).toBeFocused();
  });

  // ---------- review fixes

  /** A grip drag that stops before the release: returns the pointer's last point. */
  async function dragStart(page: Page, n: number, to: { x: number; y: number }) {
    const grip = bank(page).locator(`[data-k="bank-grip-${n}"]`);
    await grip.scrollIntoViewIfNeeded();
    const g = (await grip.boundingBox())!;
    const from = { x: g.x + g.width / 2, y: g.y + g.height / 2 };
    await page.evaluate(({ from, to }) => {
      const grip = document.elementFromPoint(from.x, from.y)!;
      const fire = (type: string, p: { x: number; y: number }) =>
        grip.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, pointerId: 21, pointerType: 'touch', isPrimary: true, clientX: p.x, clientY: p.y, buttons: 1 }));
      fire('pointerdown', from);
      for (let i = 1; i <= 6; i++) fire('pointermove', { x: from.x + ((to.x - from.x) * i) / 6, y: from.y + ((to.y - from.y) * i) / 6 });
    }, { from, to });
  }
  const release = (page: Page, p: { x: number; y: number }) =>
    page.evaluate((p) => {
      (document.elementFromPoint(p.x, p.y) ?? document.body).dispatchEvent(new PointerEvent('pointerup', { bubbles: true, cancelable: true, pointerId: 21, pointerType: 'touch', isPrimary: true, clientX: p.x, clientY: p.y }));
    }, p);

  test("the dragged comment's copy follows the finger", async ({ page }, info) => {
    const { server } = await setup(page, info);
    await openDoc(page, server);
    const target = await at(page, 1, 0.4, 0.3);
    await dragStart(page, no('MISSING_FK'), target);
    const ghost = (await page.locator('.bank-ghost').boundingBox())!;
    expect(ghost.x).toBeLessThan(target.x);
    expect(ghost.x + ghost.width).toBeGreaterThan(target.x);
    expect(ghost.y + ghost.height).toBeLessThanOrEqual(target.y + 1);
    expect(ghost.y + ghost.height).toBeGreaterThan(target.y - 80);
    await release(page, target);
    await expect(page.locator('.bank-ghost')).toHaveCount(0);
  });

  test('a drag still ends, and pins, when the bank is redrawn under it', async ({ page }, info) => {
    const { server, marks } = await setup(page, info);
    await openDoc(page, server);
    const target = await at(page, 1, 0.4, 0.3);
    await dragStart(page, no('MISSING_FK'), target);
    await expect(page.locator('.bank-ghost')).toHaveCount(1);
    // A redraw replaces the rows, the dragged grip with them.
    await page.evaluate(() => {
      const search = document.querySelector<HTMLInputElement>('[data-k="bank-search"]')!;
      search.value = ' ';
      search.dispatchEvent(new Event('input'));
    });
    await release(page, target);
    await expect(page.locator('.bank-ghost')).toHaveCount(0);
    await expect.poll(() => marks()?.marks.length).toBe(1);
  });

  test('a collapsed side panel still scrolls as the bottom sheet of a portrait screen', async ({ page }, info) => {
    const { server } = await setup(page, info);
    await page.addInitScript(() => localStorage.setItem('doc-side-collapsed', '1'));
    await page.setViewportSize({ width: 700, height: 1100 });
    await openDoc(page, server);
    await docView(page).locator('[data-k="doc-panel"]').click();
    const side = docView(page).locator('.doc-side');
    await expect(side.locator('[data-k="grade"]')).toBeVisible();
    await expect(side).toHaveCSS('overflow-y', 'auto');
    await expect(side.locator('[data-k="doc-expand"]')).toBeHidden();
  });

  /** A flick upward on the pages' middle, with real gaps between the moves. */
  async function flick(page: Page): Promise<{ x: number; y: number }> {
    const c = (await docView(page).locator('.doc-pages').boundingBox())!;
    const x = c.x + c.width / 2;
    const y = c.y + c.height / 2 + 120;
    const steps: Touch[] = [{ type: 'pointerdown', id: 11, x, y }];
    for (let i = 1; i <= 6; i++) steps.push({ type: 'pointermove', id: 11, x, y: y - i * 30 });
    steps.push({ type: 'pointerup', id: 11, x, y: y - 180 });
    await fingers(page, steps, 16);
    return { x, y: y - 180 };
  }

  test('a tap that stops a fling does not place a pin', async ({ page }, info) => {
    const { server } = await setup(page, info);
    await openDoc(page, server);
    await tool(page, 'pin');
    const p = await flick(page);
    await fingers(page, [
      { type: 'pointerdown', id: 11, x: p.x, y: p.y },
      { type: 'pointerup', id: 11, x: p.x, y: p.y },
    ]);
    await page.waitForTimeout(200);
    await expect(page.locator('.picker')).toHaveCount(0);
  });

  test('showing another group stops a fling', async ({ page }, info) => {
    const { server } = await setup(page, info);
    await openDoc(page, server);
    await tool(page, 'pen');
    await flick(page);
    await docView(page).locator('[data-k="doc-next"]').click();
    await docView(page).locator('[data-k="doc-prev"]').click();
    await expect(docView(page).locator('.doc-page')).toHaveCount(2);
    await page.waitForTimeout(600);
    expect(await docView(page).locator('.doc-pages').evaluate((e) => e.scrollTop)).toBe(0);
  });
});
