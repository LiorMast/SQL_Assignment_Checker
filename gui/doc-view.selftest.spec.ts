import { expect, test, type Page, type TestInfo } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { C } from '../exercises/ex1/comments';
import type { GradeEdits } from '../grader/apply-edits';
import type { StudentResult } from '../grader/types';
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
  async function setup(page: Page, info: TestInfo) {
    const root = makeDataRoot(info.outputPath('data'));
    fs.writeFileSync(path.join(root, '.work/ex1', SUB_ID, 'main.pdf'), await textPdf(page, PAGES));
    const results: StudentResult[] = [...ex1Results(), { id: OTHER, graded: true, flags: [], review: [] }];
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
    // The panel shows it as a comment now.
    await expect(docView(page).locator(`.doc-side [data-k="pts-${no('ERD_ISA')}"]`)).toBeVisible();
  });

  test('reject hides the pin', async ({ page }, info) => {
    const { server, edits } = await setup(page, info);
    await page.goto(`${server.url}/#/ex/ex1/grades/${SUB_ID}/doc`);
    await docView(page).locator(`.pin[data-no="${no('ERD_MISSING_ENTITY')}"]`).click();
    await page.locator('.pin-card [data-k="pin-reject"]').click();
    await expect.poll(() => edits()?.groups?.[SUB_ID]?.suggestions?.[no('ERD_MISSING_ENTITY')]).toBe('rejected');
    await expect(docView(page).locator(`.pin[data-no="${no('ERD_MISSING_ENTITY')}"]`)).toHaveCount(0);
  });

  test('prev/next follow the list filter; the filter survives', async ({ page }, info) => {
    const { server } = await setup(page, info);
    await page.goto(`${server.url}/#/ex/ex1/grades`);
    await page.locator('[data-filter="ai"]').click();
    await expect(page.locator('.item')).toHaveCount(1);
    await page.locator('#view-toggle').click();
    await expect(page).toHaveURL(new RegExp(`#/ex/ex1/grades/${SUB_ID}/doc$`));
    await expect(page.locator('[data-k="doc-next"]')).toBeDisabled();
    await page.locator('[data-k="doc-back"]').click();
    await expect(page.locator('[data-filter="ai"]')).toHaveAttribute('aria-pressed', 'true');
    await expect(page.locator('.item')).toHaveCount(1);

    await page.locator('[data-filter="all"]').click();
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
});
