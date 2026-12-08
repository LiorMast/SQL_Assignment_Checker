import { expect, test, type Page } from '@playwright/test';
import { makeDataRoot } from './test-fixtures';
import { startTestServer, type TestServer } from './test-server';

interface Manifest {
  start_url: string;
  scope: string;
  display: string;
  name: string;
  icons: { src: string; sizes: string; type: string; purpose?: string }[];
}

/** Records navigator.wakeLock.request calls in window.__wake. */
const stubWakeLock = (page: Page) =>
  page.addInitScript(() => {
    (window as unknown as { __wake: string[] }).__wake = [];
    Object.defineProperty(navigator, 'wakeLock', {
      configurable: true,
      value: {
        request: (type: string) => {
          (window as unknown as { __wake: string[] }).__wake.push(type);
          return Promise.resolve({ release: async () => {}, addEventListener() {} });
        },
      },
    });
  });

test.describe('the tablet app shell', () => {
  const servers: TestServer[] = [];
  test.afterEach(async () => {
    await Promise.all(servers.splice(0).map((s) => s.stop()));
  });
  const start = async (dir: string) => {
    const s = await startTestServer(makeDataRoot(dir));
    servers.push(s);
    return s;
  };

  test('the manifest describes an installable full-screen app', async ({}, info) => {
    const s = await start(info.outputPath('data'));
    const res = await fetch(`${s.url}/manifest.webmanifest`);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('application/manifest+json');
    const m = (await res.json()) as Manifest;
    expect(m.start_url).toBe('/?app=1#/tablet');
    expect(m.scope).toBe('/');
    expect(m.display).toBe('fullscreen');
    expect(m.icons.map((i) => i.sizes).sort()).toEqual(['192x192', '512x512', '512x512']);
    expect(m.icons.some((i) => i.purpose === 'maskable')).toBe(true);
    for (const icon of m.icons) {
      const png = await fetch(`${s.url}${icon.src}`);
      expect(png.status).toBe(200);
      expect(png.headers.get('content-type')).toBe('image/png');
      const bytes = Buffer.from(await png.arrayBuffer());
      expect(`${bytes.readUInt32BE(16)}x${bytes.readUInt32BE(20)}`).toBe(icon.sizes);
    }
  });

  test('index.html links the manifest', async ({ page }, info) => {
    const s = await start(info.outputPath('data'));
    await page.goto(`${s.url}/#/`);
    await expect(page.locator('link[rel=manifest]')).toHaveAttribute('href', '/manifest.webmanifest');
  });

  test('the service worker registers in app mode only', async ({ page, browser }, info) => {
    const s = await start(info.outputPath('data'));
    await page.goto(`${s.url}/?app=1#/`);
    expect(await page.evaluate(() => navigator.serviceWorker.ready.then((r) => r.scope))).toBe(`${s.url}/`);
    const other = await browser.newContext();
    try {
      const pc = await other.newPage();
      await pc.goto(`${s.url}/#/`);
      await pc.waitForTimeout(1000);
      expect(await pc.evaluate(() => navigator.serviceWorker.getRegistrations().then((r) => r.length))).toBe(0);
    } finally {
      await other.close();
    }
  });

  test('with the server stopped, the app shows the offline page', async ({ page }, info) => {
    const s = await start(info.outputPath('data'));
    await page.goto(`${s.url}/?app=1#/`);
    await page.evaluate(() => navigator.serviceWorker.ready);
    await page.waitForFunction(() => !!navigator.serviceWorker.controller);
    await s.stop();
    await page.reload();
    await expect(page.getByText('אין חיבור למחשב')).toBeVisible();
  });

  test('the service worker caches nothing', async ({ page }, info) => {
    const s = await start(info.outputPath('data'));
    await page.goto(`${s.url}/?app=1#/ex/ex1/grades`);
    await page.evaluate(() => navigator.serviceWorker.ready);
    await page.waitForFunction(() => !!navigator.serviceWorker.controller);
    await page.reload();
    await expect(page.locator('main')).not.toHaveAttribute('aria-busy', 'true');
    expect(await page.evaluate(() => caches.keys())).toEqual([]);
  });

  test('app mode keeps the screen on', async ({ page, browser }, info) => {
    const s = await start(info.outputPath('data'));
    await stubWakeLock(page);
    await page.goto(`${s.url}/?app=1#/`);
    await expect.poll(() => page.evaluate(() => (window as unknown as { __wake: string[] }).__wake)).toEqual(['screen']);
    const other = await browser.newContext();
    try {
      const pc = await other.newPage();
      await stubWakeLock(pc);
      await pc.goto(`${s.url}/#/`);
      await pc.waitForTimeout(500);
      expect(await pc.evaluate(() => (window as unknown as { __wake: string[] }).__wake)).toEqual([]);
    } finally {
      await other.close();
    }
  });
});
